// Cartão de crédito no modelo novo:
//   - a compra no crédito conta como gasto (no mês e na categoria) na hora,
//     sem tirar dinheiro da conta;
//   - parcelada: uma parcela por mês;
//   - pagar a fatura tira o dinheiro da conta (mesmo que fique negativa) e
//     não conta como gasto de novo;
//   - dá pra pagar em partes; o resto de uma fatura vencida vai pra próxima;
//   - recorrente no crédito: o valor inteiro em N faturas seguidas;
//   - grupos antigos são convertidos uma vez.
import { describe, expect, it } from "vitest";
import { db } from "../../db/firestore";
import { createTestGroup } from "../../test-helpers";
import { addMonths, addMonthsToDate, todayInBrazil } from "../../utils/month";
import { getAccountBalances } from "../transactions/transactions.repository";
import { getMonthlySummaryForUser, getMonthlyTrendForUser } from "../transactions/transactions.service";
import { deleteTransactionUndoingLinked } from "../transactions/linkedUndo";
import { getDashboardForUser } from "../dashboard/dashboard.service";
import { ensureCardModel, forgetMigratedGroups, mirrorId } from "./cardMirror";
import { insertPurchaseSeries, statementRef } from "./cards.repository";
import {
  addPurchase,
  addStatementPayment,
  createCard,
  getStatement,
  InvalidPaymentError,
  listStatements,
  removeStatementPayment,
  setStatementPaidForUser,
} from "./cards.service";

async function setup() {
  const group = await createTestGroup();
  await ensureCardModel(group.groupId);
  const card = await createCard(group.userAId, { name: "Nubank", closingDay: 31, dueDay: 5, scope: "personal", limit: null, limitType: "normal" });
  const balance = async () =>
    ((await getAccountBalances(group.groupId)).find((row) => row.accountId === group.personalAccountId)?.balanceCents ?? 0) / 100;
  const expenseIn = async (month: string) => (await getMonthlyTrendForUser(group.userAId, month, 1)).at(-1)!.expense;
  return { ...group, card, balance, expenseIn };
}

const thisMonth = () => todayInBrazil().slice(0, 7);

describe("compra no crédito", () => {
  it("conta como gasto do mês e da categoria na hora, sem tirar dinheiro da conta", async () => {
    const { userAId, card, balance, expenseIn } = await setup();
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Tênis",
      amount: 300,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: todayInBrazil(),
      installments: 1,
    });
    expect(await expenseIn(thisMonth())).toBe(300);
    expect(await balance()).toBe(0);
    const summary = await getMonthlySummaryForUser(userAId, thisMonth(), "visible");
    expect(summary.total).toBe("300.00");
    const mirror = await db.collection("transactions").doc(mirrorId(purchase.id)).get();
    expect(mirror.data()).toMatchObject({ linkKind: "card_purchase", paymentMethod: "credit", cardId: card.id, amountCents: 30000 });
  });

  it("parcelada: cada parcela conta no seu mês", async () => {
    const { userAId, card, expenseIn } = await setup();
    await addPurchase(userAId, card.id, {
      description: "Geladeira",
      amount: 600,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: `${thisMonth()}-10`,
      installments: 6,
    });
    expect(await expenseIn(thisMonth())).toBe(100);
    expect(await expenseIn(addMonths(thisMonth(), 1))).toBe(100);
    expect(await expenseIn(addMonths(thisMonth(), 5))).toBe(100);
  });

  it("recorrente no crédito: o valor inteiro em N faturas seguidas", async () => {
    const { userAId, card, expenseIn } = await setup();
    const purchases = await addPurchase(userAId, card.id, {
      description: "Streaming",
      amount: 55.9,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: `${thisMonth()}-03`,
      installments: 1,
      repeatMonths: 3,
    });
    expect(purchases.map((p) => p.statementMonth)).toEqual([thisMonth(), addMonths(thisMonth(), 1), addMonths(thisMonth(), 2)]);
    expect(purchases.map((p) => p.amount)).toEqual(["55.90", "55.90", "55.90"]);
    expect(await expenseIn(addMonths(thisMonth(), 2))).toBe(55.9);
  });

  it("apagar a compra pelo extrato apaga a compra do cartão", async () => {
    const { userAId, card } = await setup();
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Livro",
      amount: 40,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: todayInBrazil(),
      installments: 1,
    });
    await deleteTransactionUndoingLinked(userAId, mirrorId(purchase.id));
    expect((await getStatement(userAId, card.id, purchase.statementMonth)).purchases).toHaveLength(0);
    expect((await db.collection("transactions").doc(mirrorId(purchase.id)).get()).exists).toBe(false);
  });
});

describe("saldo do mês no Painel", () => {
  // A mesma conta do número grande da DashboardPage (monthLeft), feita com o
  // que o Painel recebe de verdade.
  const saldoDoMes = async (userId: string) => {
    const dashboard = await getDashboardForUser(userId);
    const t = dashboard!.personalMonthTotals as Record<string, number | undefined>;
    return (t.income ?? 0) - (t.expense ?? 0) + (t.onCard ?? 0) - (t.cardPaid ?? 0) - (t.savedInCards ?? 0) - (t.lentOut ?? 0);
  };

  it("compra no crédito não tira do saldo; pagar a fatura tira", async () => {
    const { userAId, card } = await setup();
    const before = await saldoDoMes(userAId);
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Lanche",
      amount: 20,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: todayInBrazil(),
      installments: 1,
    });
    const dashboard = await getDashboardForUser(userAId);
    expect(dashboard!.personalMonthTotals).toMatchObject({ onCard: 20, expense: 20 });
    expect(await saldoDoMes(userAId)).toBe(before);

    await addStatementPayment(userAId, card.id, purchase.statementMonth, { amount: 20 });
    expect(await saldoDoMes(userAId)).toBe(before - 20);
  });
});

describe("pagar a fatura", () => {
  it("tira da conta (mesmo negativa) e não conta como gasto de novo", async () => {
    const { userAId, card, balance, expenseIn } = await setup();
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Tênis",
      amount: 300,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: todayInBrazil(),
      installments: 1,
    });
    await setStatementPaidForUser(userAId, card.id, purchase.statementMonth, true);
    expect(await balance()).toBe(-300);
    expect(await expenseIn(thisMonth())).toBe(300);
    const statement = await getStatement(userAId, card.id, purchase.statementMonth);
    expect(statement).toMatchObject({ isPaid: true, status: "paid", paid: "300.00", remaining: "0.00" });
  });

  it("em partes: paga em parte, depois quita; não deixa pagar mais que falta", async () => {
    const { userAId, card, balance } = await setup();
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Mercado",
      amount: 500,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: todayInBrazil(),
      installments: 1,
    });
    const month = purchase.statementMonth;
    const partial = await addStatementPayment(userAId, card.id, month, { amount: 200 });
    expect(partial).toMatchObject({ status: "partial", paid: "200.00", remaining: "300.00", isPaid: false });
    await expect(addStatementPayment(userAId, card.id, month, { amount: 301 })).rejects.toBeInstanceOf(InvalidPaymentError);
    const done = await addStatementPayment(userAId, card.id, month, { amount: 300 });
    expect(done).toMatchObject({ status: "paid", remaining: "0.00" });
    expect(done.payments).toHaveLength(2);
    expect(await balance()).toBe(-500);

    // Tirar um pagamento devolve o dinheiro e reabre a fatura.
    const reopened = await removeStatementPayment(userAId, card.id, month, done.payments[0].id);
    expect(reopened).toMatchObject({ status: "partial", remaining: "200.00" });
    expect(await balance()).toBe(-300);
  });

  it("pagou só uma parte e venceu: o resto vai pra próxima fatura", async () => {
    const { userAId, card } = await setup();
    const past = addMonthsToDate(todayInBrazil(), -3).slice(0, 7);
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Viagem",
      amount: 1000,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: `${past}-10`,
      installments: 1,
    });
    await addStatementPayment(userAId, card.id, purchase.statementMonth, { amount: 400 });
    const old = await getStatement(userAId, card.id, purchase.statementMonth);
    expect(old).toMatchObject({ status: "carried", carriedOut: "600.00", isPaid: true });
    const next = await getStatement(userAId, card.id, addMonths(purchase.statementMonth, 1));
    expect(next).toMatchObject({ carryIn: "600.00", total: "600.00" });
    const list = await listStatements(userAId, card.id);
    expect(list.find((s) => s.month === addMonths(purchase.statementMonth, 1))?.total).toBe("600.00");
  });

  it("fatura vencida sem nenhum pagamento continua vencida (não leva nada sozinha)", async () => {
    const { userAId, card } = await setup();
    const past = addMonthsToDate(todayInBrazil(), -3).slice(0, 7);
    const [purchase] = await addPurchase(userAId, card.id, {
      description: "Sapato",
      amount: 200,
      categoryId: null,
      buyerId: userAId,
      purchaseDate: `${past}-10`,
      installments: 1,
    });
    expect(await getStatement(userAId, card.id, purchase.statementMonth)).toMatchObject({ status: "open", remaining: "200.00" });
    expect(await getStatement(userAId, card.id, addMonths(purchase.statementMonth, 1))).toMatchObject({ carryIn: "0.00" });
  });
});

describe("grupo antigo", () => {
  it("cria os gastos das compras e transforma a fatura paga antiga em pagamento", async () => {
    const group = await createTestGroup();
    await db.collection("groups").doc(group.groupId).set({ cardModelVersion: 1 }, { merge: true });
    forgetMigratedGroups();
    // Cartão criado com o grupo ainda "antigo": cria direto no banco.
    const cardRef = db.collection("cards").doc();
    await cardRef.set({ groupId: group.groupId, ownerUserId: group.userAId, createdBy: group.userAId, name: "Velho", closingDay: 31, dueDay: 5, limitCents: null, limitType: "normal" });
    const month = thisMonth();
    const [purchase] = await insertPurchaseSeries(
      cardRef.id,
      { description: "Compra antiga", amount: 120, categoryId: null, buyerId: group.userAId, purchaseDate: `${month}-02`, count: 1 },
      [month]
    );
    const oldTx = db.collection("transactions").doc();
    await oldTx.set({
      groupId: group.groupId,
      accountId: group.personalAccountId,
      accountType: "personal",
      accountOwnerId: group.userAId,
      categoryId: null,
      payerId: group.userAId,
      createdBy: group.userAId,
      description: `Fatura Velho — ${month}`,
      amountCents: 12000,
      transactionType: "expense",
      occurredAt: `${month}-05`,
      isPrivate: false,
      splitType: "custom",
      linkKind: "card_statement",
    });
    await statementRef(cardRef.id, month).set({ isPaid: true, transactionId: oldTx.id });

    await ensureCardModel(group.groupId);

    expect((await db.collection("transactions").doc(mirrorId(purchase.id)).get()).data()).toMatchObject({ linkKind: "card_purchase" });
    expect((await oldTx.get()).data()).toMatchObject({ transferKind: "card", linkKind: "card_payment", cardId: cardRef.id });
    const statement = await getStatement(group.userAId, cardRef.id, month);
    expect(statement).toMatchObject({ status: "paid", paid: "120.00" });
    // O gasto do mês é a compra (120), não a fatura em dobro.
    expect((await getMonthlyTrendForUser(group.userAId, month, 1)).at(-1)!.expense).toBe(120);
  });
});
