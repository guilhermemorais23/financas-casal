// Orçamento: uma lista só, e tocar na categoria muda o limite dela.
import { beforeEach, describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { renderPage } from "../test/render";
import { BudgetPage } from "./BudgetPage";

const row = (categoryId: string, categoryName: string, capAmount: string | null, spent: number) => ({
  categoryId,
  categoryName,
  categoryEmoji: null,
  capAmount,
  spent,
});

beforeEach(() => {
  onApi("GET", /^\/budgets\/current/, { budget: { capAmount: "2000.00" }, spent: 1500 });
  onApi("GET", /^\/budgets\/categories/, [
    row("c1", "Mercado", "800.00", 400),
    row("c2", "Lazer", "200.00", 250),
    row("c3", "Transporte", null, 90),
    row("c4", "Viagem", null, 0),
  ]);
  onApi("PUT", /^\/budgets\//, {});
});

describe("orçamento", () => {
  it("mostra o que resta, a categoria mais apertada primeiro e esconde as sem gasto", async () => {
    const screen = await renderPage(<BudgetPage />);
    await expect.element(screen.getByText(/75% de R\$\s?2\.000,00/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Lazer.*125%.*Passou R\$\s?50,00 do limite/ })).toBeInTheDocument();
    const names = [...document.querySelectorAll(".orcamento-lista strong")].map((el) => el.textContent);
    expect(names).toEqual(["Lazer", "Mercado", "Transporte"]);
    await screen.getByRole("button", { name: "Mostrar outras (1)" }).click();
    await expect.element(screen.getByRole("button", { name: /Viagem/ })).toBeInTheDocument();
  });

  it("salva e tira o limite de uma categoria", async () => {
    const screen = await renderPage(<BudgetPage />);
    await screen.getByRole("button", { name: /Transporte/ }).click();
    await screen.getByLabelText("Limite por mês (R$)").fill("0");
    await screen.getByRole("button", { name: "Salvar limite" }).click();
    await expect.element(screen.getByText("Informe um valor maior que zero.")).toBeVisible();
    await screen.getByLabelText("Limite por mês (R$)").fill("150,50");
    await screen.getByRole("button", { name: "Salvar limite" }).click();
    await expect.poll(() => callsTo("PUT", /categories\/c3/).length).toBe(1);
    expect(callsTo("PUT", /categories\/c3/)[0].body).toEqual({ capAmount: 150.5 });

    await screen.getByRole("button", { name: /Mercado/ }).click();
    await screen.getByRole("button", { name: "Tirar o limite" }).click();
    await expect.poll(() => callsTo("PUT", /categories\/c1/).length).toBe(1);
    expect(callsTo("PUT", /categories\/c1/)[0].body).toEqual({ capAmount: null });
  });
});
