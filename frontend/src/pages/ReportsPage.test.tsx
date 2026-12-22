// Análises: só gráficos e comparação com o mês anterior, sem lista de
// lançamentos (ela fica em Transações), e um desenho próprio no PC.
import { beforeEach, describe, expect, it } from "vitest";
import { onApi } from "../test/fakeApi";
import { ME, members, PARTNER } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { ReportsPage } from "./ReportsPage";

const row = (id: string, categoryName: string, total: string) => ({ categoryId: id, categoryName, categoryEmoji: null, total });
const tx = (over: Record<string, unknown>) => ({
  id: "tx",
  description: "Lançamento",
  amount: "10.00",
  transactionType: "expense",
  occurredAt: "2026-11-01",
  categoryName: null,
  payerId: ME,
  ...over,
});

beforeEach(() => {
  onApi("GET", /^\/transactions\/summary\?month=2026-11/, {
    total: "800.00",
    byCategory: [row("c1", "Mercado", "600.00"), row("c2", "Lazer", "120.00"), ...["A", "B", "C", "D", "E"].map((n, i) => row(`x${i}`, `Outro ${n}`, "16.00"))],
  });
  onApi("GET", /^\/transactions\/summary\?month=2026-10/, { total: "1000.00", byCategory: [row("c1", "Mercado", "500.00")] });
  onApi("GET", /^\/transactions\?limit=500&month=/, [
    tx({ id: "a", amount: "600.00" }),
    tx({ id: "b", amount: "200.00", payerId: PARTNER }),
    tx({ id: "c", amount: "2000.00", transactionType: "income" }),
  ]);
  onApi("GET", /^\/transactions\/summary\/year\?/, {
    year: 2026,
    months: [
      { month: "2026-10", income: "1500.00", expense: "1000.00" },
      { month: "2026-11", income: "2000.00", expense: "800.00" },
    ],
    totalIncome: "3500.00",
    totalExpense: "1800.00",
  });
  onApi("GET", "/groups/me", { members });
});

const route = "/reports?month=2026-11";

describe("análises", () => {
  it("compara o mês e cada categoria com o mês anterior", async () => {
    const screen = await renderPage(<ReportsPage />, { route });
    await expect.element(screen.getByText("20% a menos")).toBeVisible();
    await expect.element(screen.getByText("40% do que entrou")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Mercado.*75% do total, R\$\s?100,00 a mais que em out/ })).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /Lazer.*não teve em out/ })).toBeInTheDocument();
  });

  it("mostra 6 categorias e abre o resto em Ver todas", async () => {
    const screen = await renderPage(<ReportsPage />, { route });
    await expect.element(screen.getByRole("button", { name: /Mercado/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Outro E/ }).query()).toBeNull();
    await screen.getByRole("button", { name: "Ver todas (7)" }).click();
    await expect.element(screen.getByRole("button", { name: /Outro E/ })).toBeInTheDocument();
  });

  it("mostra quem pagou e quanto sobrou no ano", async () => {
    const screen = await renderPage(<ReportsPage />, { route });
    await expect.element(screen.getByRole("region", { name: "Quem pagou" }).getByText("75% do que foi pago")).toBeInTheDocument();
    await expect.element(screen.getByRole("region", { name: "Mês a mês" }).getByText(/R\$\s?1\.700,00/)).toBeInTheDocument();
  });

  for (const width of [320, 390, 1024, 1440]) {
    it(`nada vaza de lado (${width}px)`, async () => {
      const screen = await renderPage(<ReportsPage />, { route, width });
      await expect.element(screen.getByRole("button", { name: /Mercado/ })).toBeInTheDocument();
      // Um a um: o corpo da página corta o que passa e esconderia o vazamento.
      const wide = [...document.querySelectorAll(".app-main *")].filter((el) => el.getBoundingClientRect().right > width + 1);
      expect(wide.map((el) => el.className)).toEqual([]);
    });
  }
});
