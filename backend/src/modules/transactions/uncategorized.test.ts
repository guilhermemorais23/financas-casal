import { describe, expect, it } from "vitest";
import { createTestGroup, todayISO } from "../../test-helpers";
import { addPurchase, createCard, getStatement, setStatementPaidForUser } from "../cards/cards.service";
import { addToInbox, getInbox } from "../notifications/notifications.service";
import { insertCategory } from "../categories/categories.repository";
import { findRulesByGroup } from "../statements/importRules.repository";
import { createTransaction, updateTransactionForUser } from "./transactions.service";
import { InvalidCategorizeError, categorizeTransactions, listUncategorized } from "./uncategorized";

describe("sem categoria", () => {
  it("agrupa os gastos do mês sem categoria pelo nome e categoriza todos de uma vez", async () => {
    const { groupId, userAId, userBId, personalAccountId } = await createTestGroup();
    const today = todayISO();
    const month = today.slice(0, 7);
    const base = { accountId: personalAccountId, payerId: userAId, occurredAt: today, isPrivate: false, splitType: "none" as const };
    await createTransaction(userAId, { ...base, categoryId: null, description: "PADARIA SOL", amount: 10, transactionType: "expense" });
    await createTransaction(userAId, { ...base, categoryId: null, description: "Padaria Sol", amount: 15, transactionType: "expense" });
    await createTransaction(userAId, { ...base, categoryId: null, description: "Salário", amount: 3000, transactionType: "income" });
    const food = await insertCategory({ groupId, name: "Mercado", emoji: null });
    await createTransaction(userAId, { ...base, categoryId: food.id, description: "Feira", amount: 30, transactionType: "expense" });

    const list = await listUncategorized(userAId, month);
    expect(list.count).toBe(2);
    expect(list.groups).toHaveLength(1);
    expect(list.groups[0]).toMatchObject({ count: 2, total: "25.00" });
    // Da conta pessoal de A: B não vê pra categorizar.
    expect((await listUncategorized(userBId, month)).count).toBe(0);

    await expect(categorizeTransactions(userAId, { transactionIds: list.groups[0].transactionIds })).rejects.toBeInstanceOf(InvalidCategorizeError);
    const result = await categorizeTransactions(userAId, {
      transactionIds: list.groups[0].transactionIds,
      categoryId: food.id,
      remember: true,
      label: list.groups[0].label,
    });
    expect(result.updated).toBe(2);
    expect((await listUncategorized(userAId, month)).count).toBe(0);
    expect((await findRulesByGroup(groupId)).some((r) => r.categoryId === food.id)).toBe(true);
  });

  it("compra no crédito: a categoria fica na compra e nas outras parcelas, e não volta pra lista", async () => {
    const { groupId, userAId } = await createTestGroup();
    const today = todayISO();
    const month = today.slice(0, 7);
    const card = await createCard(userAId, { name: "Cartão", closingDay: 31, dueDay: 5, scope: "personal", limit: null, limitType: "normal" });
    const [first] = await addPurchase(userAId, card.id, { description: "Tênis", amount: 300, categoryId: null, buyerId: userAId, purchaseDate: today, installments: 3 });
    const clothes = await insertCategory({ groupId, name: "Roupas", emoji: null });
    // Fatura já paga também aceita: categoria não mexe em dinheiro.
    await setStatementPaidForUser(userAId, card.id, first.statementMonth, true);

    const list = await listUncategorized(userAId, month);
    expect(list.count).toBe(1);
    const result = await categorizeTransactions(userAId, { transactionIds: list.groups[0].transactionIds, categoryId: clothes.id });
    expect(result.updated).toBe(1);
    expect((await listUncategorized(userAId, month)).count).toBe(0);
    const statement = await getStatement(userAId, card.id, first.statementMonth);
    expect(statement.purchases[0].categoryId).toBe(clothes.id);
    const [year, monthNumber] = month.split("-").map(Number);
    const next = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 7);
    expect((await listUncategorized(userAId, next)).count).toBe(0);
  });

  it("de fora do grupo não muda a categoria da compra", async () => {
    const owner = await createTestGroup();
    const other = await createTestGroup();
    const card = await createCard(owner.userAId, { name: "Cartão", closingDay: 31, dueDay: 5, scope: "personal", limit: null, limitType: "normal" });
    await addPurchase(owner.userAId, card.id, { description: "Livro", amount: 50, categoryId: null, buyerId: owner.userAId, purchaseDate: todayISO(), installments: 1 });
    const month = todayISO().slice(0, 7);
    const ids = (await listUncategorized(owner.userAId, month)).groups[0].transactionIds;
    const theirs = await insertCategory({ groupId: other.groupId, name: "Outra", emoji: null });
    expect((await categorizeTransactions(other.userAId, { transactionIds: ids, categoryId: theirs.id })).updated).toBe(0);
    expect((await listUncategorized(owner.userAId, month)).count).toBe(1);
  });

  it("pôs a categoria em outra tela: a pergunta some do sininho", async () => {
    const { groupId, userAId, personalAccountId } = await createTestGroup();
    const today = todayISO();
    const tx = await createTransaction(userAId, { accountId: personalAccountId, payerId: userAId, occurredAt: today, isPrivate: false, splitType: "none", categoryId: null, description: "Feira", amount: 20, transactionType: "expense" });
    await addToInbox(userAId, { title: "Qual a categoria?", body: "" }, { lines: [{ in: false, amountCents: 2000, name: "Feira", date: today, transactionId: tx.id, ask: true }] });
    expect((await getInbox(userAId)).items[0].lines![0].ask).toBe(true);
    const food = await insertCategory({ groupId, name: "Mercado", emoji: null });
    await updateTransactionForUser(userAId, tx.id, { categoryId: food.id });
    const inbox = await getInbox(userAId);
    expect(inbox.items[0].lines![0]).toMatchObject({ ask: false, categoryId: food.id });
    expect(inbox.unread).toBe(0);
  });
});
