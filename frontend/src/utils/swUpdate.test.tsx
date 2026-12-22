// O app da tela de início procura versão nova ao voltar pra tela e só
// recarrega quando mudou de verdade e ninguém está digitando.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import viteConfig from "../../vite.config.ts?raw";
import { createUpdateWatcher, mainScriptOf } from "./swUpdate";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function setup(online: () => Promise<string | null> = () => Promise.resolve("/assets/b.js")) {
  let agora = 1_000_000;
  const ask = vi.fn(online);
  const reload = vi.fn();
  const watcher = createUpdateWatcher({
    current: "/assets/a.js",
    online: ask,
    update: () => Promise.resolve(),
    reload,
    now: () => agora,
    retryMs: 5,
  });
  return { watcher, ask, reload, avancar: (ms: number) => (agora += ms) };
}

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  document.body.innerHTML = "";
});

describe("checagem de versão nova", () => {
  it("procura ao voltar pro app, no máximo uma vez por minuto", async () => {
    const { watcher, ask, avancar } = setup(() => Promise.resolve("/assets/a.js"));
    watcher.check();
    watcher.check();
    expect(ask).toHaveBeenCalledTimes(1);
    avancar(61_000);
    watcher.check();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("versão nova no ar: recarrega uma vez só, sem entrar em loop", async () => {
    const { watcher, reload, avancar } = setup();
    watcher.check();
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    avancar(61_000);
    watcher.check();
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("já está na versão do ar: não recarrega, nem quando o service worker troca", async () => {
    const { watcher, reload } = setup(() => Promise.resolve("/assets/a.js"));
    watcher.check();
    watcher.needReload();
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it("internet ainda acordando: tenta de novo em seguida", async () => {
    let calls = 0;
    const { watcher, reload } = setup(() => (++calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve("/assets/b.js")));
    watcher.check();
    await settle();
    expect(calls).toBe(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("com alguém digitando: espera sair do campo", async () => {
    const { watcher, reload } = setup();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    watcher.needReload();
    await settle();
    expect(reload).not.toHaveBeenCalled();
    input.blur();
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("acha o arquivo principal no index.html", () => {
    expect(mainScriptOf('<script type="module" crossorigin src="/assets/index-x1.js"></script>')).toBe("/assets/index-x1.js");
    expect(mainScriptOf("<p>fora do ar</p>")).toBeNull();
  });
});

// Sem estes dois a versão nova só entra quando o app é fechado de vez, e o
// ícone do iPhone ficava dias na antiga.
it("o service worker novo assume na hora", () => {
  expect(viteConfig).toMatch(/skipWaiting: true/);
  expect(viteConfig).toMatch(/clientsClaim: true/);
});
