// O app da tela de início procura versão nova ao voltar pra tela e mostra um
// aviso; só recarrega quando a pessoa toca.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import viteConfig from "../../vite.config.ts?raw";
import { UpdateToast } from "../components/UpdateToast";
import { render } from "vitest-browser-react";
import { createUpdateWatcher, mainScriptOf, setUpdateAvailable } from "./swUpdate";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function setup(online: () => Promise<string | null> = () => Promise.resolve("/assets/b.js")) {
  let agora = 1_000_000;
  const ask = vi.fn(online);
  const onNewVersion = vi.fn();
  const watcher = createUpdateWatcher({
    current: "/assets/a.js",
    online: ask,
    update: () => Promise.resolve(),
    onNewVersion,
    now: () => agora,
    retryMs: 5,
  });
  return { watcher, ask, onNewVersion, avancar: (ms: number) => (agora += ms) };
}

beforeEach(() => setUpdateAvailable(false));
afterEach(() => setUpdateAvailable(false));

describe("aviso de versão nova", () => {
  it("aparece quando sai versão nova, e tocar atualiza", async () => {
    const reload = vi.fn();
    const screen = await render(<UpdateToast reload={reload} />);
    expect(screen.getByText("Versão nova do PAR.").query()).toBeNull();
    setUpdateAvailable(true);
    const button = screen.getByRole("button", { name: /Atualizar/ });
    await expect.element(button).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
    await button.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("fechar some com o aviso sem recarregar; a próxima checagem avisa de novo", async () => {
    const reload = vi.fn();
    const screen = await render(<UpdateToast reload={reload} />);
    setUpdateAvailable(true);
    await screen.getByRole("button", { name: "Agora não" }).click();
    await expect.poll(() => screen.getByText("Versão nova do PAR.").query()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    setUpdateAvailable(true);
    await expect.element(screen.getByText("Versão nova do PAR.")).toBeVisible();
  });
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

  it("versão nova no ar: avisa", async () => {
    const { watcher, onNewVersion } = setup();
    watcher.check();
    await settle();
    expect(onNewVersion).toHaveBeenCalledTimes(1);
  });

  it("já está na versão do ar: não avisa, nem quando o service worker troca", async () => {
    const { watcher, onNewVersion } = setup(() => Promise.resolve("/assets/a.js"));
    watcher.check();
    watcher.workerChanged();
    await settle();
    expect(onNewVersion).not.toHaveBeenCalled();
  });

  it("internet ainda acordando: tenta de novo em seguida", async () => {
    let calls = 0;
    const { watcher, onNewVersion } = setup(() => (++calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve("/assets/b.js")));
    watcher.check();
    await settle();
    expect(calls).toBe(2);
    expect(onNewVersion).toHaveBeenCalledTimes(1);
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
