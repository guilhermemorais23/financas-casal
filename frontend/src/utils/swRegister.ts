// Registra o service worker e liga a checagem de versão nova a cada volta
// pro app (a lógica e o porquê estão em ./swUpdate.ts). Separado pra os
// testes não precisarem do módulo virtual do vite-plugin-pwa.
import { registerSW } from "virtual:pwa-register";
import { createUpdateWatcher, mainScriptOf, setUpdateAvailable } from "./swUpdate";

// O "?v=" faz o pedido passar reto pelos arquivos guardados.
async function onlineVersion(): Promise<string | null> {
  const response = await fetch(`/?v=${Date.now()}`, { cache: "no-store" });
  return response.ok ? mainScriptOf(await response.text()) : null;
}

export function initServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  let registration: ServiceWorkerRegistration | undefined;
  const watcher = createUpdateWatcher({
    current: document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src") ?? null,
    online: onlineVersion,
    update: async () => registration?.update(),
    onNewVersion: () => setUpdateAvailable(true),
  });
  const check = () => {
    if (document.visibilityState === "visible") watcher.check();
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  registerSW({
    immediate: true,
    // Passado aqui pra o plugin não recarregar a página sozinho.
    onNeedReload: () => watcher.workerChanged(),
    onRegisteredSW(_url, registered) {
      registration = registered;
    },
  });
}
