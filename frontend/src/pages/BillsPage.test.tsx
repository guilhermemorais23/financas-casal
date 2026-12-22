// Contas no desenho do Painel: quanto falta pagar em cima, uma lista só pelo
// que vence primeiro, e o pagar na folha que abre ao tocar na conta.
import { describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { fakeAuth } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { MODULE_KEYS, type Preferences } from "../utils/preferences";
import { BillsPage } from "./BillsPage";

const debt = (id: string, title: string, amount: number, daysUntil: number, extra: Record<string, unknown> = {}) => ({
  id, kind: "debt", title, amount, dueDate: "2026-12-26", daysUntil, isPaid: false, link: "/a-pagar?aba=dividas",
  pay: { type: "debt", debtId: id, installmentId: "1" },
  debt: { installmentNumber: 1, installmentsCount: 6, paidCount: 0, remainingAmount: amount * 6 },
  ...extra,
});

function setup(items: unknown[], loans: unknown[] = []) {
  onApi("GET", "/bills", { today: "2026-12-21", items, loans, summary: { toPay: 0, overdueCount: 0, dueSoonCount: 0 } });
}

// O valor vem com espaço que não quebra linha: vira espaço comum pra comparar.
const text = (locator: { query: () => Element | null }) => locator.query()?.textContent?.replace(/\s/g, " ") ?? "";

describe("Contas", () => {
  it("soma o que falta, separa o que é pra já e põe a que vence primeiro no topo", async () => {
    setup([debt("d2", "Sofá", 300, 20), debt("d1", "Celular", 100, 3)]);
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    const top = screen.getByRole("region", { name: "Falta pagar em 30 dias" });
    await expect.poll(() => text(top)).toContain("R$ 400,00");
    await expect.poll(() => text(top)).toContain("25% vence em 7 dias");
    const rows = [...document.querySelectorAll(".ui-rows li")].map((li) => li.textContent);
    expect(rows[0]).toContain("Celular");
    expect(rows[1]).toContain("Sofá");
  });

  it("vencida aparece separada no topo", async () => {
    setup([debt("d1", "Celular", 100, -2), debt("d2", "Sofá", 300, 20)]);
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    const top = screen.getByRole("region", { name: "Falta pagar em 30 dias" });
    await expect.element(top.getByText("Vencido")).toBeVisible();
    await expect.poll(() => text(top)).toContain("25% venceu ou vence em 7 dias");
  });

  it("tocar na conta abre os detalhes, e dali marca como paga", async () => {
    setup([debt("d1", "Celular", 100, 3)]);
    onApi("PATCH", "/debts/d1/installments/1", {});
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    await screen.getByRole("region", { name: "Próximas contas" }).getByRole("button", { name: /Celular/ }).click();
    const sheet = screen.getByRole("dialog", { name: "Celular" });
    await expect.element(sheet.getByText(/Parcela 1 de 6/)).toBeVisible();
    await sheet.getByRole("button", { name: "Marcar como paga" }).click();
    await expect.poll(() => callsTo("PATCH", "/debts/d1/installments/1").map((c) => c.body)).toEqual([{ isPaid: true }]);
  });

  it("lista longa mostra 5 e o resto no Ver mais", async () => {
    setup(Array.from({ length: 7 }, (_, i) => debt(`d${i}`, `Conta ${i}`, 10, i + 1)));
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    await expect.element(screen.getByRole("button", { name: "Ver mais 2" })).toBeVisible();
    expect(document.querySelectorAll(".ui-rows li").length).toBe(5);
    await screen.getByRole("button", { name: "Ver mais 2" }).click();
    await expect.poll(() => document.querySelectorAll(".ui-rows li").length).toBe(7);
  });

  it("por tipo: leva pra cada tela, avisa empréstimo atrasado e esconde função desligada", async () => {
    fakeAuth.user.preferences = {
      usage: "couple",
      goals: [],
      modules: Object.fromEntries(MODULE_KEYS.map((key) => [key, key !== "cards"])) as Preferences["modules"],
    };
    setup([], [{ id: "l1", direction: "lent", personName: "João", remaining: 300, dueDate: "2026-12-01", isOverdue: true }]);
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    const types = screen.getByRole("region", { name: "Por tipo" });
    const loans = types.getByRole("link", { name: /Empréstimos/ });
    await expect.poll(() => text(loans)).toContain("Te devem R$ 300,00");
    await expect.poll(() => text(loans)).toContain("Prazo passou");
    await expect.element(types.getByRole("link", { name: /Cartões/ })).not.toBeInTheDocument();
  });

  it("sem nada: convida a adicionar", async () => {
    setup([]);
    const screen = await renderPage(<BillsPage />, { route: "/contas", width: 390 });
    await screen.getByRole("button", { name: "Adicionar uma conta" }).click();
    await expect.element(screen.getByRole("dialog").getByRole("link", { name: /Cartão de crédito/ })).toHaveAttribute("href", "/cards");
  });
});
