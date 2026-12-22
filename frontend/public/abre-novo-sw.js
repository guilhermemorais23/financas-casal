// Abrir o app sempre na versão mais nova. Carregado pelo service worker
// (vite.config.ts > workbox.importScripts), antes das rotas do workbox.
//
// O workbox entrega o index.html guardado no aparelho: quem abria o app pela
// tela de início via a versão velha primeiro, e só depois de baixar a nova
// inteira por trás é que ela trocava. Aqui a página vem da internet; a
// guardada só entra sem rede ou com a rede lenta demais.
const ESPERA_MS = 3000;

async function paginaGuardada() {
  // O workbox guarda como /index.html?__WB_REVISION__=...
  for (const nome of await caches.keys()) {
    if (!nome.includes("precache")) continue;
    const resposta = await (await caches.open(nome)).match("/index.html", { ignoreSearch: true });
    if (resposta) return resposta;
  }
  return null;
}

async function paginaNova(pedido) {
  const rede = fetch(pedido);
  const resposta = await Promise.race([rede.catch(() => null), new Promise((pronto) => setTimeout(() => pronto(null), ESPERA_MS))]);
  if (resposta && resposta.status < 500) return resposta;
  return (await paginaGuardada()) ?? rede;
}

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || new URL(event.request.url).origin !== self.location.origin) return;
  // Senão o workbox responde ao mesmo pedido.
  event.stopImmediatePropagation();
  event.respondWith(paginaNova(event.request));
});
