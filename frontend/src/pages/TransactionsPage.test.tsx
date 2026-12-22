// Transações: lista sem cor de fundo, tocar na linha abre as opções, e no PC
// a tela tem o seu próprio desenho (colunas e filtros à vista).
import { describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { members, PARTNER } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { todayISO } from "../utils/format";
import { TransactionsPage } from "./TransactionsPage";

const base = {
  accountId: "acc-me",
  accountType: "personal",
  payerId: "user-me",
  transactionType: "expense",
  occurredAt: todayISO(),
  categoryId: "cat-1",
  categoryName: "Mercado",
  categoryEmoji: "🛒",
  splitType: "none",
  paymentMethod: "pix",
  loanId: null,
  securedCardId: null,
  transferKind: null,
  linkKind: null,
  tags: [],
  hasReceipt: false,
};

function setup() {
  onApi("GET", /^\/transactions\?month=/, [
    { ...base, id: "t1", description: "Feira", amount: "50.00" },
    { ...base, id: "t2", description: "Farmácia", amount: "30.00", payerId: PARTNER },
    { ...base, id: "t3", description: "Salário", amount: "1000.00", transactionType: "income" },
    { ...base, id: "t4", description: "Tênis", amount: "160.00", linkKind: "card_purchase", cardId: "card-1", paymentMethod: "credit" },
  ]);
  onApi("GET", "/groups/me", { accounts: [{ id: "acc-me", name: "Eu", type: "personal" }], members });
  onApi("DELETE", "/transactions/t1", {});
}

describe("transações", () => {
  it("tocar na linha abre os detalhes e as opções", async () => {
    setup();
    const screen = await renderPage(<TransactionsPage />, { route: "/transacoes" });
    await screen.getByRole("button", { name: /Feira/ }).click();
    const sheet = screen.getByRole("dialog");
    await expect.element(sheet.getByText("Eu, Pix")).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Editar" })).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Repetir hoje" })).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Excluir" })).toBeVisible();
  });

  it("compra no cartão só leva pra fatura", async () => {
    setup();
    const screen = await renderPage(<TransactionsPage />, { route: "/transacoes" });
    await screen.getByRole("button", { name: /Tênis/ }).click();
    const sheet = screen.getByRole("dialog");
    await expect.element(sheet.getByRole("button", { name: "Ver na fatura" })).toBeVisible();
    expect(sheet.getByRole("button", { name: "Editar" }).query()).toBeNull();
    expect(sheet.getByRole("button", { name: "Excluir" }).query()).toBeNull();
  });

  it("excluir tira da lista e Desfazer traz de volta sem apagar nada", async () => {
    setup();
    const screen = await renderPage(<TransactionsPage />, { route: "/transacoes" });
    await screen.getByRole("button", { name: /Feira/ }).click();
    await screen.getByRole("button", { name: "Excluir" }).click();
    await screen.getByRole("button", { name: "Excluir" }).click();
    await expect.element(screen.getByRole("button", { name: /^Feira|🛒 Feira/ })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Desfazer" }).click();
    await expect.element(screen.getByRole("button", { name: /Feira/ })).toBeVisible();
    expect(callsTo("DELETE", "/transactions/t1").length).toBe(0);
  });

  it("no celular os filtros abrem no botão; no PC já estão à vista", async () => {
    setup();
    const phone = await renderPage(<TransactionsPage />, { route: "/transacoes" });
    await expect.element(phone.getByText("Mercado, aisha")).toBeVisible();
    expect(phone.getByLabelText("Quem").query()).toBeNull();
    await phone.getByRole("button", { name: "Filtros" }).click();
    await phone.getByLabelText("Quem").selectOptions(PARTNER);
    await expect.element(phone.getByRole("button", { name: /Feira/ })).not.toBeInTheDocument();
    await expect.element(phone.getByRole("button", { name: "Filtros (1)" })).toBeVisible();
    await phone.unmount();

    const pc = await renderPage(<TransactionsPage />, { route: "/transacoes", width: 1280 });
    await expect.element(pc.getByLabelText("Quem")).toBeVisible();
    expect(pc.getByRole("button", { name: "Filtros" }).query()).toBeNull();
  });
});
