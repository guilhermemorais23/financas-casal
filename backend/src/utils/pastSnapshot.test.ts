// Resumos guardados de meses passados (utils/pastSnapshot): depois de
// guardados, qualquer mudança num lançamento daquele mês -- valor, categoria,
// tipo, data, "acertado", apagar, criar -- tem que aparecer na próxima
// leitura. E o Painel não pode voltar a ler o histórico inteiro.
import { describe, expect, it } from "vitest";
import { Query } from "@google-cloud/firestore";
import { createTestGroup } from "../test-helpers";
import { addMonths, todayInBrazil } from "./month";
import { invalidateAllReads, runWithReadScope } from "./readCache";
import {
  createTransaction,
  deleteTransactionForUser,
  getBalance,
  getMonthlySummaryForUser,
  getMonthlyTrendForUser,
  setSplitSettledForUser,
  updateTransactionForUser,
} from "../modules/transactions/transactions.service";
import { getAccountBalances, loadAccountBalances } from "../modules/transactions/transactions.repository";
import { insertCategory, updateCategory } from "../modules/categories/categories.repository";
import { getDashboardForUser } from "../modules/dashboard/dashboard.service";
import { db } from "../db/firestore";

const lastMonth = () => addMonths(todayInBrazil().slice(0, 7), -1);
const dayOfLastMonth = (day: number) => `${lastMonth()}-${String(day).padStart(2, "0")}`;

// Como um servidor recém-ligado: sem nada em memória, só o que está guardado.
async function cold<T>(fn: () => Promise<T>): Promise<T> {
  invalidateAllReads();
  return fn();
}

async function expense(userId: string, accountId: string, amount: number, occurredAt: string, extra: Record<string, unknown> = {}) {
  return createTransaction(userId, {
    accountId,
    categoryId: null,
    payerId: userId,
    description: "Gasto",
    amount,
    transactionType: "expense",
    occurredAt,
    isPrivate: false,
    splitType: "none",
    ...extra,
  } as Parameters<typeof createTransaction>[1]);
}

describe("resumo guardado de mês passado", () => {
  it("percebe valor trocado, lançamento novo, apagado e mudança de tipo", async () => {
    const { groupId, userAId, personalAccountId } = await createTestGroup();
    const tx = await expense(userAId, personalAccountId, 100, dayOfLastMonth(10));
    const total = async () => (await cold(() => getMonthlySummaryForUser(userAId, lastMonth(), "visible"))).total;
    const trendExpense = async () => (await cold(() => getMonthlyTrendForUser(userAId, undefined, 2)))[0].expense;

    expect(await total()).toBe("100.00");
    expect(await trendExpense()).toBe(100);
    // Guardou de verdade.
    const saved = await db.collection("readSnapshots").where("groupId", "==", groupId).get();
    expect(saved.size).toBeGreaterThanOrEqual(2);

    await updateTransactionForUser(userAId, tx.id, { amount: 150 });
    expect(await total()).toBe("150.00");
    expect(await trendExpense()).toBe(150);

    const other = await expense(userAId, personalAccountId, 50, dayOfLastMonth(12));
    expect(await total()).toBe("200.00");

    await deleteTransactionForUser(userAId, other.id);
    expect(await total()).toBe("150.00");

    // Mesmo valor, mesmo número de lançamentos: só o tipo muda.
    await updateTransactionForUser(userAId, tx.id, { transactionType: "income" });
    expect(await total()).toBe("0.00");
    expect(await trendExpense()).toBe(0);
  });

  it("percebe lançamento que mudou de mês e categoria renomeada", async () => {
    const { groupId, userAId, personalAccountId } = await createTestGroup();
    const category = await insertCategory({ groupId, name: "Mercado", emoji: null });
    const tx = await expense(userAId, personalAccountId, 80, dayOfLastMonth(5), { categoryId: category.id });
    const summary = () => cold(() => getMonthlySummaryForUser(userAId, lastMonth(), "visible"));

    expect((await summary()).byCategory[0]).toMatchObject({ categoryName: "Mercado", total: "80.00" });

    await updateCategory(category.id, { name: "Supermercado" });
    expect((await summary()).byCategory[0]).toMatchObject({ categoryName: "Supermercado" });

    await updateTransactionForUser(userAId, tx.id, { occurredAt: todayInBrazil() });
    expect((await summary()).total).toBe("0.00");
  });

  it("quem deve quem: gasto dividido do mês passado e depois acertado", async () => {
    const { userAId, userBId, jointAccountId } = await createTestGroup();
    const tx = await expense(userAId, jointAccountId, 100, dayOfLastMonth(3), { splitType: "equal" });
    const owed = async () => (await cold(() => getBalance(userAId))).balances.find((b) => b.fromUserId === userBId)?.amount ?? 0;

    expect(await owed()).toBe(50);
    // Mais um neste mês: soma o guardado com o de agora.
    await expense(userAId, jointAccountId, 40, todayInBrazil(), { splitType: "equal" });
    expect(await owed()).toBe(70);

    await setSplitSettledForUser(userAId, tx.id, true, 50);
    expect(await owed()).toBe(20);
  });
});

describe("saldo das contas somado pelo Firestore", () => {
  it("bate com a soma lançamento por lançamento", async () => {
    const { groupId, userAId, personalAccountId, jointAccountId } = await createTestGroup();
    await expense(userAId, personalAccountId, 30, dayOfLastMonth(2));
    await expense(userAId, jointAccountId, 12.5, todayInBrazil());
    await createTransaction(userAId, {
      accountId: personalAccountId,
      categoryId: null,
      payerId: userAId,
      description: "Salário",
      amount: 1000,
      transactionType: "income",
      occurredAt: todayInBrazil(),
      isPrivate: false,
      splitType: "none",
    });
    // Compra no crédito (espelho): não sai da conta.
    await db.collection("transactions").add({
      groupId,
      accountId: personalAccountId,
      accountType: "personal",
      accountOwnerId: userAId,
      amountCents: 9900,
      transactionType: "expense",
      linkKind: "card_purchase",
      occurredAt: todayInBrazil(),
    });

    const fast = await cold(() => getAccountBalances(groupId));
    const slow = await loadAccountBalances(groupId);
    const byId = (rows: { accountId: string; balanceCents: number }[]) =>
      Object.fromEntries(rows.filter((r) => r.balanceCents !== 0).map((r) => [r.accountId, r.balanceCents]));
    expect(byId(fast)).toEqual(byId(slow));
    expect(byId(fast)[personalAccountId]).toBe(97000);
  });
});

describe("leituras do Painel", () => {
  it("não cresce com o histórico: 200 lançamentos antigos não pesam", async () => {
    const { userAId, personalAccountId } = await createTestGroup();
    const batch = db.batch();
    const accountRef = await db.collection("accounts").doc(personalAccountId).get();
    for (let i = 0; i < 200; i++) {
      const month = addMonths(todayInBrazil().slice(0, 7), -1 - (i % 5));
      batch.set(db.collection("transactions").doc(), {
        groupId: accountRef.get("groupId"),
        accountId: personalAccountId,
        accountType: "personal",
        accountOwnerId: userAId,
        payerId: userAId,
        createdBy: userAId,
        amountCents: 1000 + i,
        transactionType: "expense",
        splitType: "none",
        isPrivate: false,
        occurredAt: `${month}-${String((i % 27) + 1).padStart(2, "0")}`,
        categoryId: null,
      });
    }
    await batch.commit();

    let reads = 0;
    const original = Query.prototype.get;
    Query.prototype.get = async function (this: Query, ...args: []) {
      const snap = await original.apply(this, args);
      reads += Math.max(1, snap.size);
      return snap;
    } as typeof original;
    try {
      // Primeira vez monta os resumos guardados; a segunda (servidor "frio")
      // só confere.
      await cold(() => runWithReadScope(true, () => getDashboardForUser(userAId)));
      reads = 0;
      await cold(() => runWithReadScope(true, () => getDashboardForUser(userAId)));
    } finally {
      Query.prototype.get = original;
    }
    // Antes: mais de 600 (lia os 200 várias vezes). Agora só coisa fixa.
    expect(reads).toBeLessThan(100);
  });
});
