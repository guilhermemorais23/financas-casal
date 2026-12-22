// Mantém o app instalado no celular (tela de início) na versão mais nova.
//
// No iPhone o ícone da tela de início guarda a própria cópia do app, separada
// da do Safari, e quase nunca recarrega: volta do segundo plano de onde parou.
// Sem ajuda, o navegador já tem a versão nova e o ícone continua na antiga.
//
// Aqui: toda vez que o app volta pra tela ele compara a versão que está
// rodando com a que está no ar. Se mudou, avisa (components/UpdateToast.tsx) e
// a pessoa toca pra atualizar; nada recarrega sozinho no meio de um
// lançamento. Quem abre o app do zero já pega a nova (public/abre-novo-sw.js).
// No máximo uma consulta por minuto; se a internet do celular ainda não
// acordou, tenta de novo em seguida.
const MIN_INTERVAL_MS = 60_000;
const RETRY_MS = 3_000;

// Tem versão nova esperando? Guardado aqui porque a checagem começa antes de
// a tela existir.
let available = false;
const listeners = new Set<() => void>();

export function setUpdateAvailable(next: boolean): void {
  available = next;
  listeners.forEach((listener) => listener());
}

export function isUpdateAvailable(): boolean {
  return available;
}

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type Watcher = {
  // Chamar quando o app volta a ficar visível/focado.
  check: () => void;
  // O service worker novo assumiu: avisa se a tela ainda for a antiga.
  workerChanged: () => void;
};

// O arquivo principal muda de nome a cada versão: é ele que diz qual é qual.
export function mainScriptOf(html: string): string | null {
  return /<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
}

export function createUpdateWatcher(deps: {
  // Versão que está rodando e a que está no ar (null = não deu pra saber).
  current: string | null;
  online: () => Promise<string | null>;
  update: () => Promise<unknown>;
  onNewVersion: () => void;
  now?: () => number;
  retryMs?: number;
}): Watcher {
  const now = deps.now ?? Date.now;
  let lastCheck = -Infinity;

  async function compare() {
    const online = await deps.online();
    if (online && deps.current && online !== deps.current) deps.onNewVersion();
  }

  function compareWithRetry() {
    compare().catch(() => {
      setTimeout(() => {
        compare().catch(() => {
          // Sem rede mesmo: a próxima volta pro app tenta de novo.
          lastCheck = -Infinity;
        });
      }, deps.retryMs ?? RETRY_MS);
    });
  }

  return {
    check() {
      if (now() - lastCheck < MIN_INTERVAL_MS) return;
      lastCheck = now();
      deps.update().catch(() => undefined);
      compareWithRetry();
    },
    workerChanged: compareWithRetry,
  };
}
