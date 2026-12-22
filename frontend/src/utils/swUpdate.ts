// Mantém o app instalado no celular (tela de início) na versão mais nova.
//
// No iPhone o ícone da tela de início guarda a própria cópia do app, separada
// da do Safari, e quase nunca recarrega: volta do segundo plano de onde parou.
// Sem ajuda, o navegador já tem a versão nova e o ícone continua na antiga.
//
// Aqui: toda vez que o app volta pra tela ele compara a versão que está
// rodando com a que está no ar. Se mudou, recarrega na hora (a página vem da
// internet, ver public/abre-novo-sw.js), mas nunca com a pessoa digitando: aí
// espera ela sair do campo ou do app. No máximo uma consulta por minuto; se a
// internet do celular ainda não acordou, tenta de novo em seguida.
const MIN_INTERVAL_MS = 60_000;
const RETRY_MS = 3_000;
const TRIED_KEY = "par:versao-tentada";

export type Watcher = {
  // Chamar quando o app volta a ficar visível/focado.
  check: () => void;
  // O service worker novo assumiu: recarrega se a tela ainda for a antiga.
  needReload: () => void;
};

function isTyping(doc: Document): boolean {
  const el = doc.activeElement as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

// O arquivo principal muda de nome a cada versão: é ele que diz qual é qual.
export function mainScriptOf(html: string): string | null {
  return /<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
}

export function createUpdateWatcher(deps: {
  // Versão que está rodando e a que está no ar (null = não deu pra saber).
  current: string | null;
  online: () => Promise<string | null>;
  update: () => Promise<unknown>;
  reload: () => void;
  doc?: Document;
  now?: () => number;
  retryMs?: number;
}): Watcher {
  const doc = deps.doc ?? document;
  const now = deps.now ?? Date.now;
  let lastCheck = -Infinity;
  let pendingReload = false;

  const reloadIfSafe = () => {
    if (pendingReload && !isTyping(doc)) {
      pendingReload = false;
      deps.reload();
    }
  };

  const askReload = () => {
    pendingReload = true;
    reloadIfSafe();
  };

  // Só um recarregamento por versão: com a rede ruim a página guardada pode
  // voltar, e sem isto o app ficaria recarregando sem parar.
  function firstTry(version: string): boolean {
    try {
      if (sessionStorage.getItem(TRIED_KEY) === version) return false;
      sessionStorage.setItem(TRIED_KEY, version);
      return true;
    } catch {
      return false;
    }
  }

  async function compare() {
    const online = await deps.online();
    if (online && deps.current && online !== deps.current && firstTry(online)) askReload();
  }

  // Saiu do campo ou do app: se a versão nova estava esperando, é a hora.
  doc.addEventListener("focusout", () => setTimeout(reloadIfSafe, 0));
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") reloadIfSafe();
  });

  return {
    check() {
      if (now() - lastCheck < MIN_INTERVAL_MS) return;
      lastCheck = now();
      deps.update().catch(() => undefined);
      compare().catch(() => {
        setTimeout(() => {
          compare().catch(() => {
            // Sem rede mesmo: a próxima volta pro app tenta de novo.
            lastCheck = -Infinity;
          });
        }, deps.retryMs ?? RETRY_MS);
      });
      reloadIfSafe();
    },
    needReload() {
      deps
        .online()
        .then((online) => {
          if (!online || online !== deps.current) askReload();
        })
        .catch(askReload);
    },
  };
}
