// Lançar no crédito: o cartão aparece logo que toca em Crédito, a compra vai
// pra fatura (à vista, parcelada ou recorrente) e já conta como gasto.
import { describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { members } from "../test/fakeAuth";
import { openDetails, renderPage } from "../test/render";
import { NewTransactionPage } from "./NewTransactionPage";

function setup(cards = [{ id: "card-nu", name: "Nubank" }, { id: "card-itau", name: "Itaú" }]) {
  onApi("GET", "/groups/me", {
    accounts: [{ id: "acc-me", type: "personal", name: "Eu", emoji: null, ownerUserId: "user-me" }],
    members: members.slice(0, 1),
  });
  onApi("GET", "/categories", [{ id: "cat-lazer", name: "Lazer", emoji: null, type: "expense" }]);
  onApi("GET", "/cards", cards);
  onApi("GET", /^\/categories\/suggest\?/, { categoryId: null, source: null });
  onApi("POST", /^\/cards\/[^/]+\/purchases$/, (call) => [{ id: "p1", ...(call.body as object) }]);
  onApi("POST", "/transactions", (call) => ({ id: "tx-new", ...(call.body as object) }));
}

async function fill(screen: Awaited<ReturnType<typeof renderPage>>) {
  await screen.getByLabelText("Valor (R$)").fill("600");
  await screen.getByLabelText("Com o quê").fill("Geladeira");
}

describe("crédito no Lançar", () => {
  it("tocar em Crédito mostra o cartão; parcelado vai pra fatura do cartão escolhido", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await fill(screen);
    await openDetails(screen);
    await screen.getByRole("button", { name: "Crédito" }).click();
    await expect.element(screen.getByRole("button", { name: "Nubank" })).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Itaú" }).click();
    await screen.getByLabelText("Parcelas").selectOptions("6");
    await expect.element(screen.getByText(/já conta como gasto \(uma parcela por mês\)/)).toBeVisible();
    await screen.getByRole("button", { name: "Lançar no cartão" }).click();
    await expect.poll(() => callsTo("POST", "/cards/card-itau/purchases").length).toBe(1);
    expect(callsTo("POST", "/cards/card-itau/purchases")[0].body).toMatchObject({ amount: 600, installments: 6 });
    expect(callsTo("POST", "/transactions")).toHaveLength(0);
  });

  it("recorrente no crédito: manda repeatMonths e esconde as parcelas", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await screen.getByLabelText("Valor (R$)").fill("55,90");
    await screen.getByLabelText("Com o quê").fill("Streaming");
    await openDetails(screen);
    await screen.getByRole("button", { name: "Crédito" }).click();
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByRole("button", { name: "Recorrente" }).click();
    await expect.element(screen.getByLabelText("Parcelas")).not.toBeInTheDocument();
    await screen.getByLabelText("Repetir por quantos meses").fill("6");
    await screen.getByRole("button", { name: "Lançar no cartão" }).click();
    await expect.poll(() => callsTo("POST", "/cards/card-nu/purchases").length).toBe(1);
    expect(callsTo("POST", "/cards/card-nu/purchases")[0].body).toMatchObject({ amount: 55.9, installments: 1, repeatMonths: 6 });
  });

  it("sem cartão cadastrado: explica e lança como gasto normal no crédito", async () => {
    setup([]);
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await fill(screen);
    await openDetails(screen);
    await screen.getByRole("button", { name: "Crédito" }).click();
    await expect.element(screen.getByText(/Cadastre o cartão em/)).toBeVisible();
    await screen.getByRole("button", { name: "Salvar despesa" }).click();
    await expect.poll(() => callsTo("POST", "/transactions").length).toBe(1);
    expect(callsTo("POST", "/transactions")[0].body).toMatchObject({ paymentMethod: "credit" });
  });
});
