// "Quanto você tem", dia a dia: o último ponto é o saldo de hoje, e a compra
// no crédito não mexe no saldo antes de a fatura ser paga.
import { describe, expect, it } from "vitest";
import { createTestGroup } from "../../test-helpers";
import { addMonths, todayInBrazil } from "../../utils/month";
import { addPurchase, createCard } from "../cards/cards.service";
import { insertTransaction, type NewTransactionInput } from "../transactions/transactions.repository";
import { getDashboardForUser } from "./dashboard.service";

const today = todayInBrazil();
const month = today.slice(0, 7);

function entry(group: Awaited<ReturnType<typeof createTestGroup>>, over: Partial<NewTransactionInput>): NewTransactionInput {
  return {
    groupId: group.groupId,
    accountId: group.personalAccountId,
    accountType: "personal",
    accountOwnerId: group.userAId,
    categoryId: null,
    payerId: group.userAId,
    createdBy: group.userAId,
    description: "Teste",
    amount: 100,
    transactionType: "expense",
    occurredAt: today,
    isPrivate: false,
    splitType: "none",
    ...over,
  };
}

describe("saldo das contas dia a dia", () => {
  it("um ponto por dia até hoje, terminando no saldo que o Painel mostra", async () => {
    const group = await createTestGroup();
    await insertTransaction(entry(group, { amount: 1000, transactionType: "income", occurredAt: `${addMonths(month, -1)}-10` }));
    await insertTransaction(entry(group, { amount: 200, occurredAt: today }));
    await insertTransaction(
      entry(group, { amount: 50, occurredAt: today, accountId: group.jointAccountId, accountType: "joint", accountOwnerId: null })
    );
    const card = await createCard(group.userAId, { name: "Nubank", closingDay: 1, dueDay: 10, scope: "personal", limit: 5000, limitType: "normal" });
    await addPurchase(group.userAId, card.id, { description: "Mercado", amount: 300, categoryId: null, buyerId: group.userAId, purchaseDate: today, installments: 1 });

    const dashboard = (await getDashboardForUser(group.userAId, month))!;
    const points = dashboard.accountsDaily;
    expect(points).toHaveLength(Number(today.slice(8, 10)));
    expect(points[0].day).toBe(`${month}-01`);
    const total = dashboard.group.accounts.reduce((sum, account) => sum + account.balance, 0);
    expect(points[points.length - 1]).toEqual({ day: today, balance: total });
    expect(total).toBe(750);
    if (points.length > 1) expect(points[points.length - 2].balance).toBe(1000);
  });

  it("mês passado: sem os pontos", async () => {
    const group = await createTestGroup();
    const dashboard = await getDashboardForUser(group.userAId, addMonths(month, -1));
    expect(dashboard!.accountsDaily).toEqual([]);
  });
});
