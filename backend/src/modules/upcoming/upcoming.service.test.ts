import { describe, expect, it } from "vitest";
import { leftToPayByKind, paymentsUntil } from "./upcoming.service";

type Input = Parameters<typeof paymentsUntil>[0];

describe("paymentsUntil", () => {
  const cards = [
    // Com limite: cada mês em aberto é um pagamento.
    { limitReleases: [{ dueDate: "2026-10-05", amount: "300.00" }, { dueDate: "2026-11-05", amount: "150.00" }], currentStatement: { isPaid: false, total: "300.00", remaining: "300.00", dueDate: "2026-10-05" } },
    // Sem limite: só a fatura atual, e só se não foi paga.
    { limitReleases: [], currentStatement: { isPaid: false, total: "80.00", remaining: "80.00", dueDate: "2026-10-10" } },
    { limitReleases: [], currentStatement: { isPaid: true, total: "999.00", remaining: "0.00", dueDate: "2026-10-10" } },
  ] as unknown as Input["cards"];
  const debts = [
    { installments: [{ isPaid: true, dueDate: "2026-09-15", amount: "100.00" }, { isPaid: false, dueDate: "2026-10-15", amount: "100.00" }, { isPaid: false, dueDate: null, amount: "100.00" }] },
  ] as unknown as Input["debts"];
  // Como vem de listRecurringBillsForUser: com amountMode e expectedAmount.
  const fixed = (amount: number) => ({ amountMode: "fixed", amount: amount.toFixed(2), expectedAmount: amount, lastPaidAmount: null });
  const bills = [
    { isActive: true, transactionType: "expense", dayOfMonth: 28, lastGeneratedMonth: null, ...fixed(50) },
    { isActive: true, transactionType: "expense", dayOfMonth: 1, lastGeneratedMonth: "2026-09", ...fixed(20) },
    { isActive: false, transactionType: "expense", dayOfMonth: 26, lastGeneratedMonth: null, ...fixed(999) },
    { isActive: true, transactionType: "income", dayOfMonth: 26, lastGeneratedMonth: null, ...fixed(999) },
  ] as unknown as Input["bills"];

  it("lists everything due up to the date, in order", () => {
    const items = paymentsUntil({ cards, debts, bills, today: "2026-09-25", until: "2026-10-31" });
    expect(items).toEqual([
      { dueDate: "2026-09-28", amount: 50 },
      { dueDate: "2026-10-01", amount: 20 },
      { dueDate: "2026-10-05", amount: 300 },
      { dueDate: "2026-10-10", amount: 80 },
      { dueDate: "2026-10-15", amount: 100 },
      { dueDate: "2026-10-28", amount: 50 },
    ]);
  });

  it("doesn't count a fixed bill whose day already passed this month", () => {
    const items = paymentsUntil({ cards: [], debts: [], bills, today: "2026-09-29", until: "2026-09-30" });
    expect(items).toEqual([]);
  });

  it("conta estimada atrasada ainda vai sair; sem valor nenhum fica de fora", () => {
    const variable = [
      // Luz ≈ R$ 100, venceu dia 20 e ninguém confirmou: ainda sai.
      { isActive: true, transactionType: "expense", dayOfMonth: 20, lastGeneratedMonth: "2026-08", startMonth: "2026-08", amountMode: "estimate", amount: "100.00", expectedAmount: 100, lastPaidAmount: 90 },
      // Celular sem valor e nunca pago: não dá pra prever.
      { isActive: true, transactionType: "expense", dayOfMonth: 27, lastGeneratedMonth: null, startMonth: "2026-09", amountMode: "unknown", amount: null, expectedAmount: null, lastPaidAmount: null },
    ] as unknown as Input["bills"];
    const items = paymentsUntil({ cards: [], debts: [], bills: variable, today: "2026-09-25", until: "2026-10-31" });
    expect(items).toEqual([
      { dueDate: "2026-09-20", amount: 100 },
      { dueDate: "2026-10-20", amount: 100 },
    ]);
  });
});

describe("leftToPayByKind", () => {
  type KindInput = Parameters<typeof leftToPayByKind>[0];
  const statement = (remaining: string, dueDate: string) => ({ isPaid: false, total: remaining, remaining, dueDate });
  const bill = (amount: number, dayOfMonth: number, accountType: string) => ({
    isActive: true, transactionType: "expense", dayOfMonth, accountType, lastGeneratedMonth: null, amountMode: "fixed", expectedAmount: amount, lastPaidAmount: null,
  });
  const month = { today: "2026-12-23", until: "2026-12-31" };
  const empty = { cards: [], debts: [], bills: [], loans: [], jointAccountIds: new Set(["nossa"]), ...month };

  it("soma por tipo só o que vence até a data", () => {
    const input = {
      ...empty,
      cards: [
        { scope: "personal", limitReleases: [], currentStatement: statement("689.40", "2026-12-28") },
        { scope: "personal", limitReleases: [], currentStatement: statement("50.00", "2027-01-05") },
      ],
      debts: [{ scope: "personal", installments: [{ isPaid: false, dueDate: "2026-12-30", amount: "210.00" }, { isPaid: false, dueDate: "2027-01-30", amount: "210.00" }] }],
      bills: [bill(109.9, 24, "personal"), bill(0.2, 25, "personal")],
      loans: [{ direction: "borrowed", status: "open", dueDate: "2026-12-29", remaining: "80.00", accountId: null }],
    } as unknown as KindInput;
    expect(leftToPayByKind(input)).toEqual({ card: 689.4, debt: 210, recurring: 110.1, loan: 80 });
  });

  it("o que a Nossa Conta paga não sai do dinheiro da pessoa", () => {
    const input = {
      ...empty,
      cards: [{ scope: "joint", limitReleases: [], currentStatement: statement("300.00", "2026-12-28") }],
      debts: [{ scope: "joint", installments: [{ isPaid: false, dueDate: "2026-12-30", amount: "210.00" }] }],
      bills: [bill(1150, 28, "joint")],
      loans: [{ direction: "borrowed", status: "open", dueDate: "2026-12-29", remaining: "80.00", accountId: "nossa" }],
    } as unknown as KindInput;
    expect(leftToPayByKind(input)).toEqual({ card: 0, debt: 0, recurring: 0, loan: 0 });
  });

  it("empréstimo: só o que a pessoa deve e ainda está aberto", () => {
    const loans = [
      { direction: "lent", status: "open", dueDate: "2026-12-29", remaining: "80.00" },
      { direction: "borrowed", status: "settled", dueDate: "2026-12-29", remaining: "0.00" },
      { direction: "borrowed", status: "open", dueDate: null, remaining: "70.00" },
      { direction: "borrowed", status: "open", dueDate: "2027-01-02", remaining: "60.00" },
    ] as unknown as KindInput["loans"];
    expect(leftToPayByKind({ ...empty, loans }).loan).toBe(0);
  });
});
