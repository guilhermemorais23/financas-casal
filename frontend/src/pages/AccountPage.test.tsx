// Conta e grupo: uma lista de assuntos no celular, lista e assunto lado a lado
// no PC, e os endereços antigos continuam abrindo no lugar certo.
import { beforeEach, describe, expect, it } from "vitest";
import { onApi } from "../test/fakeApi";
import { members } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { AccountPage } from "./AccountPage";

beforeEach(() => {
  onApi("GET", "/groups/me", { group: { id: "g1", nickname: "Casa", emoji: null }, accounts: [], members, pendingInviteToken: null });
  onApi("GET", "/categories", [{ id: "c1", groupId: null, name: "Mercado", emoji: null, isDefault: true, type: "expense" }]);
  onApi("GET", "/open-finance/status", { configured: false, allowed: false });
});

describe("conta e grupo", () => {
  it("no celular abre um assunto por vez e volta pra lista", async () => {
    const screen = await renderPage(<AccountPage />, { route: "/account" });
    await screen.getByRole("link", { name: /Categorias/ }).click();
    await expect.element(screen.getByRole("heading", { name: "Categorias" })).toBeVisible();
    await expect.element(screen.getByText("Mercado")).toBeVisible();
    expect(screen.getByRole("link", { name: /Aparência/ }).query()).toBeNull();
    await screen.getByRole("link", { name: "Conta e grupo", exact: true }).first().click();
    await expect.element(screen.getByRole("link", { name: /Aparência/ })).toBeVisible();
  });

  it("#convite cai direto no convite", async () => {
    const screen = await renderPage(<AccountPage />, { route: "/account#convite" });
    await expect.element(screen.getByRole("button", { name: "Gerar link de convite" })).toBeVisible();
  });

  it("excluir a conta só libera depois de digitar EXCLUIR", async () => {
    const screen = await renderPage(<AccountPage />, { route: "/account#seguranca" });
    const remove = screen.getByRole("button", { name: "Excluir minha conta" });
    await expect.element(remove).toBeDisabled();
    await screen.getByLabelText("Digite EXCLUIR para confirmar").fill("excluir");
    await expect.element(remove).toBeEnabled();
  });

  it("no PC a lista e o assunto aparecem juntos", async () => {
    const screen = await renderPage(<AccountPage />, { route: "/account", width: 1280 });
    await expect.element(screen.getByRole("heading", { name: "Grupo e convite" })).toBeVisible();
    await screen.getByRole("link", { name: /Aparência/ }).click();
    await expect.element(screen.getByRole("button", { name: "Escuro" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: /Categorias/ })).toBeVisible();
  });
});
