import { FieldValue } from "firebase-admin/firestore";
import { categoryIsVisibleTo } from "../categories/categories.repository";
import { findAccountForOwner, findMembersByGroupId, findUsableAccount } from "../groups/groups.repository";
import { buildLedger, isSettled, type MonthLedger, type StatementStatus } from "./cardLedger";
import { deletePurchaseMirrors, ensureCardModel, syncPurchaseMirrors } from "./cardMirror";
import { requireGroupId } from "../groups/groups.service";
import {
  deleteTransactionsBatch,
  findSecuredCardTransferIds,
  insertTransaction,
  prepareTransactionDelete,
  runLedgerTransaction,
  updateTransaction,
  writeNewTransaction,
  type NewTransactionInput,
} from "../transactions/transactions.repository";
import { addMonths, addMonthsToDate, dateForDayInMonth, todayInBrazil } from "../../utils/month";
import {
  deleteCard,
  deletePurchase,
  findAllPurchasesByCardId,
  findCardById,
  findCardsVisibleTo,
  findPurchaseById,
  findPurchasesByCardAndStatement,
  findStatement,
  findStatementsByCardId,
  cardRef,
  setCardOwner,
  setCardColor,
  type CardColor,
  setCardSecuredFromAccount,
  insertCard,
  insertPurchaseSeries,
  statementRef,
  toCardRow,
  updateCard,
  updatePurchases,
  type CardRow,
  type LimitType,
  type PurchaseRow,
  type StatementPayment,
} from "./cards.repository";
import { fromCents, toCents } from "../../utils/money";

export class CardNotFoundError extends Error {}
export class PurchaseNotFoundError extends Error {}
export class ForbiddenError extends Error {}
export class InvalidBuyerError extends Error {}
export class InvalidCategoryError extends Error {}
export class StatementAlreadyPaidError extends Error {}
export class InvalidLimitError extends Error {}
export class InvalidInstallmentsError extends Error {}
export class NotSecuredCardError extends Error {}
export class InsufficientAvailableLimitError extends Error {}
export class InvalidPaymentError extends Error {}
export class PaymentNotFoundError extends Error {}

export type CardScope = "personal" | "joint";

// O que o formulário de compra oferece -- de 1x a 12x, mas só os números
// "redondos" (do jeito que a própria fatura escreveria), não todo inteiro no
// meio. Conferido aqui também, não só no <select> do frontend, pra que a API
// diga de verdade o que é permitido.
export const ALLOWED_INSTALLMENT_COUNTS = [1, 2, 3, 4, 6, 12];

export interface CreateCardInput {
  name: string;
  closingDay: number;
  dueDay: number;
  scope: CardScope;
  limit: number | null;
  limitType: LimitType;
  // Cartão garantido: true = o dinheiro sai da conta hoje (lançado como
  // transferência); false = já estava guardado fora do app, então o limite é
  // espaço extra e a conta não é tocada. O padrão é true.
  securedFromAccount?: boolean;
  color?: CardColor | null;
}

export interface CardStatementSummary {
  month: string;
  dueDate: string;
  // Compras do mês + resto trazido da fatura anterior.
  total: string;
  // Paga inteira (ou o resto já foi levado pra próxima).
  isPaid: boolean;
  byPerson: { userId: string; total: string }[];
  // Pagamentos em partes (cardLedger.ts).
  status: StatementStatus;
  purchasesTotal: string;
  carryIn: string;
  paid: string;
  remaining: string;
  carriedOut: string;
  payments: { id: string; amount: string; paidAt: string }[];
}

export interface CardWithSummary extends CardRow {
  scope: CardScope;
  currentStatement: CardStatementSummary;
  // Só calculado quando o cartão tem limite -- num cartão sem limite, o
  // findAllPurchasesByCardId e as leituras de fatura por mês seriam à toa, e o
  // frontend nem tem barra pra desenhar.
  limitUsed: string | null;
  // Uma linha por fatura não paga (da mais antiga): quanto do limite volta
  // quando aquela fatura for paga e quanto fica livre logo depois -- a linha do
  // tempo "quando o limite volta". Vazio sem limite.
  limitReleases: LimitRelease[];
}

export interface LimitRelease {
  month: string;
  dueDate: string;
  amount: string;
  availableAfter: string;
}

// A conta de cada fatura do cartão (cardLedger.ts): compras, resto trazido,
// pagamentos e o que falta.
async function cardLedger(card: CardRow): Promise<Map<string, MonthLedger>> {
  const [purchases, statements] = await Promise.all([findAllPurchasesByCardId(card.id), findStatementsByCardId(card.id)]);
  return buildLedger(purchases, statements, (month) => dueDateFor(month, card.closingDay, card.dueDay), todayInBrazil());
}

// O que falta pagar em cada fatura (inclusive parcelas de meses futuros):
// uma parcelada prende o valor INTEIRO no limite assim que é feita, igual um
// cartão de verdade, e cada parcela solta quando a fatura dela é paga.
async function computeUnpaidByMonth(card: CardRow): Promise<Map<string, number>> {
  const byMonth = new Map<string, number>();
  for (const [month, entry] of await cardLedger(card)) {
    if (entry.openCents > 0) byMonth.set(month, entry.openCents);
  }
  return byMonth;
}

// Quanto do limite as compras em aberto prendem (todas as faturas não pagas).
export async function limitUsedCents(cardId: string): Promise<number> {
  const card = await findCardById(cardId);
  return card ? sumCents(await computeUnpaidByMonth(card)) : 0;
}

function sumCents(byMonth: Map<string, number>): number {
  let total = 0;
  for (const cents of byMonth.values()) total += cents;
  return total;
}

function limitReleasesFor(card: CardRow, byMonth: Map<string, number>): LimitRelease[] {
  let availableCents = toCents(Number(card.limit)) - sumCents(byMonth);
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, cents]) => {
      availableCents += cents;
      return {
        month,
        dueDate: dueDateFor(month, card.closingDay, card.dueDay),
        amount: fromCents(cents),
        availableAfter: fromCents(availableCents),
      };
    });
}

// Compras do dia 1 até o closingDay entram na fatura daquele mesmo mês;
// compras depois do closingDay vão pra fatura do mês seguinte -- igual o
// ciclo de um cartão de verdade, não importa em que dia a pessoa cadastra a
// compra.
function statementMonthFor(purchaseDate: string, closingDay: number): string {
  const [year, month, day] = purchaseDate.split("-").map(Number);
  const monthParam = `${year}-${String(month).padStart(2, "0")}`;
  return day <= closingDay ? monthParam : addMonths(monthParam, 1);
}

// Exportado pelo mesmo motivo do dueDateFor logo abaixo.
export function currentStatementMonth(closingDay: number): string {
  return statementMonthFor(todayInBrazil(), closingDay);
}

// O dueDay normalmente vem antes do closingDay no calendário (fecha dia 28,
// vence dia 5 do mês seguinte), mas também pode ser no mesmo mês (fecha dia
// 5, vence dia 12) -- comparar os dois dias diz em que mês o vencimento cai.
// Exportado: o job de lembretes (fora do pedido de qualquer usuário) precisa
// da mesma conta pra saber quando a fatura atual de um cartão vai vencer.
// O dueDay é limitado ao último dia real do mês -- um cartão que vence dia 31
// (permitido no cadastro: qualquer dia de 1 a 31) geraria uma data
// impossível como "2026-04-31" em abril/junho/setembro/novembro/fevereiro, o
// que quebrava sem aviso o "vence em X dias" do Painel (o Date do JS joga um
// dia inválido pro mês seguinte em vez de dar erro, então a contagem e a cor
// de urgência eram calculadas contra a data errada). Mesma regra que o
// dateForDayInMonth já usa nas dívidas.
export function dueDateFor(statementMonth: string, closingDay: number, dueDay: number): string {
  const targetMonth = dueDay > closingDay ? statementMonth : addMonths(statementMonth, 1);
  return dateForDayInMonth(targetMonth, dueDay);
}

function summarizePurchases(card: CardRow, month: string, purchases: PurchaseRow[], entry: MonthLedger | undefined): CardStatementSummary {
  const byPersonMap = new Map<string, number>();
  for (const purchase of purchases) {
    const cents = toCents(Number(purchase.amount));
    byPersonMap.set(purchase.buyerId, (byPersonMap.get(purchase.buyerId) ?? 0) + cents);
  }
  const purchasesCents = purchases.reduce((sum, purchase) => sum + toCents(Number(purchase.amount)), 0);
  return {
    month,
    dueDate: dueDateFor(month, card.closingDay, card.dueDay),
    total: fromCents(entry?.totalCents ?? purchasesCents),
    isPaid: isSettled(entry),
    byPerson: Array.from(byPersonMap.entries()).map(([userId, cents]) => ({
      userId,
      total: fromCents(cents),
    })),
    status: entry?.status ?? (purchasesCents > 0 ? "open" : "empty"),
    purchasesTotal: fromCents(purchasesCents),
    carryIn: fromCents(entry?.carryInCents ?? 0),
    paid: fromCents(entry?.paidCents ?? 0),
    remaining: fromCents(entry ? entry.openCents : purchasesCents),
    carriedOut: fromCents(entry?.carriedOutCents ?? 0),
    payments: (entry?.payments ?? []).map((payment) => ({ id: payment.id, amount: fromCents(payment.amountCents), paidAt: payment.paidAt })),
  };
}

export async function createCard(userId: string, input: CreateCardInput) {
  const groupId = await requireGroupId(userId);
  const ownerUserId = input.scope === "joint" ? null : userId;

  if (input.limit !== null && input.limit <= 0) {
    throw new InvalidLimitError();
  }
  // O limite de um cartão garantido é o dinheiro colocado nele, então ele
  // começa com o primeiro depósito -- sem isso não há o que acompanhar.
  if (input.limitType === "secured" && input.limit === null) {
    throw new InvalidLimitError();
  }

  const card = await insertCard({
    groupId,
    ownerUserId,
    createdBy: userId,
    name: input.name,
    closingDay: input.closingDay,
    dueDay: input.dueDay,
    limit: input.limit,
    limitType: input.limitType,
    securedFromAccount: input.securedFromAccount !== false,
    color: input.color ?? null,
  });
  if (card.limitType === "secured" && card.securedFromAccount && input.limit !== null) {
    await recordSecuredTransfer(userId, groupId, card, "deposit", input.limit);
  }
  return card;
}

// A conta por onde passa o dinheiro do cartão -- a conta pessoal do dono num
// cartão pessoal, a "Nossa Conta" num conjunto. Mesma regra do pagamento da
// fatura.
async function accountForCard(groupId: string, card: CardRow) {
  const account = await findAccountForOwner(groupId, card.ownerUserId);
  if (!account) {
    throw new CardNotFoundError();
  }
  return account;
}

// Guardar no cartão = o dinheiro sai da conta (e aparece no extrato no dia em
// que aconteceu); resgatar = ele volta. Lançado como transferência
// (securedCardId), então mexe no saldo sem contar como gasto ou receita em
// lugar nenhum.
async function securedTransferInput(
  userId: string,
  groupId: string,
  card: CardRow,
  direction: "deposit" | "withdraw",
  amount: number
): Promise<NewTransactionInput> {
  const account = await accountForCard(groupId, card);
  return {
    groupId,
    accountId: account.id,
    accountType: account.type,
    accountOwnerId: account.ownerUserId,
    categoryId: null,
    payerId: userId,
    createdBy: userId,
    description: direction === "deposit" ? `Guardado no cartão ${card.name}` : `Resgatado do cartão ${card.name}`,
    amount,
    transactionType: direction === "deposit" ? "expense" : "income",
    occurredAt: todayInBrazil(),
    isPrivate: false,
    splitType: "none",
    securedCardId: card.id,
  };
}

async function recordSecuredTransfer(
  userId: string,
  groupId: string,
  card: CardRow,
  direction: "deposit" | "withdraw",
  amount: number
) {
  await insertTransaction(await securedTransferInput(userId, groupId, card, direction, amount));
}

// Dinheiro parado em cartões com limite garantido -- saiu das contas
// (guardar é uma transferência) mas continua sendo da pessoa.
export function savedInSecuredCardsCents(cards: CardWithSummary[]): number {
  return cards
    .filter((card) => card.limitType === "secured")
    .reduce((sum, card) => sum + toCents(Number(card.limit ?? 0)), 0);
}

// O que ainda vai sair das contas pra pagar os cartões: tudo que está em
// aberto quando o cartão tem limite (inclusive parcelas de meses futuros),
// senão só a fatura atual se ainda não foi paga.
export function owedOnCardsCents(cards: CardWithSummary[]): number {
  return cards.reduce((sum, card) => {
    if (card.limitUsed !== null) return sum + toCents(Number(card.limitUsed));
    const statement = card.currentStatement;
    return statement.isPaid ? sum : sum + toCents(Number(statement.total));
  }, 0);
}

export async function listCards(userId: string): Promise<CardWithSummary[]> {
  const groupId = await requireGroupId(userId);
  await ensureCardModel(groupId);
  const cards = await findCardsVisibleTo(groupId, userId);

  return Promise.all(
    cards.map(async (card) => {
      const month = currentStatementMonth(card.closingDay);
      const [purchases, ledger] = await Promise.all([findPurchasesByCardAndStatement(card.id, month), cardLedger(card)]);
      const unpaidByMonth = new Map([...ledger].filter(([, entry]) => entry.openCents > 0).map(([m, entry]) => [m, entry.openCents]));
      return {
        ...card,
        scope: card.ownerUserId ? "personal" : ("joint" as CardScope),
        currentStatement: summarizePurchases(card, month, purchases, ledger.get(month)),
        limitUsed: card.limit !== null ? fromCents(sumCents(unpaidByMonth)) : null,
        limitReleases: card.limit !== null ? limitReleasesFor(card, unpaidByMonth) : [],
      };
    })
  );
}

async function requireManageableCard(userId: string, cardId: string) {
  const groupId = await requireGroupId(userId);
  const card = await findCardById(cardId);
  if (!card || card.groupId !== groupId) {
    throw new CardNotFoundError();
  }
  if (card.ownerUserId && card.ownerUserId !== userId) {
    throw new ForbiddenError();
  }
  return { groupId, card };
}

export interface AddPurchaseInput {
  description: string;
  amount: number;
  categoryId: string | null;
  buyerId: string;
  purchaseDate: string;
  // 1 = à vista (o padrão, e a única opção antes do parcelamento existir) --
  // qualquer outro número gera essa quantidade de parcelas, uma por mês de
  // fatura seguido, a partir do mês da própria compra.
  installments: number;
  // Recorrente no crédito (assinatura): o valor INTEIRO repete em N faturas
  // seguidas, uma compra por mês. Não combina com parcelas.
  repeatMonths?: number;
}

export async function addPurchase(userId: string, cardId: string, input: AddPurchaseInput) {
  const { groupId, card } = await requireManageableCard(userId, cardId);

  if (!ALLOWED_INSTALLMENT_COUNTS.includes(input.installments)) {
    throw new InvalidInstallmentsError();
  }
  const repeat = input.repeatMonths ?? 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 36 || (repeat > 1 && input.installments > 1)) {
    throw new InvalidInstallmentsError();
  }

  const members = await findMembersByGroupId(groupId);
  if (!members.some((member) => member.id === input.buyerId)) {
    throw new InvalidBuyerError();
  }
  if (input.categoryId && !(await categoryIsVisibleTo(input.categoryId, groupId))) {
    throw new InvalidCategoryError();
  }

  const firstStatementMonth = statementMonthFor(input.purchaseDate, card.closingDay);
  const statementMonths = Array.from({ length: Math.max(input.installments, repeat) }, (_, index) =>
    addMonths(firstStatementMonth, index)
  );
  // Nenhuma parcela pode cair numa fatura já paga -- numa compra retroativa,
  // não só a primeira (o total da fatura paga deixaria de bater com o
  // pagamento lançado).
  const ledger = await cardLedger(card);
  if (statementMonths.some((month) => ledger.get(month)?.status === "paid")) {
    throw new StatementAlreadyPaidError();
  }

  const purchases =
    repeat > 1
      ? (
          await Promise.all(
            statementMonths.map((month, index) =>
              insertPurchaseSeries(
                cardId,
                {
                  description: input.description,
                  amount: input.amount,
                  categoryId: input.categoryId,
                  buyerId: input.buyerId,
                  purchaseDate: addMonthsToDate(input.purchaseDate, index),
                  count: 1,
                },
                [month]
              )
            )
          )
        ).flat()
      : await insertPurchaseSeries(
          cardId,
          {
            description: input.description,
            amount: input.amount,
            categoryId: input.categoryId,
            buyerId: input.buyerId,
            purchaseDate: input.purchaseDate,
            count: input.installments,
          },
          statementMonths
        );
  // A compra já conta como gasto (sem tirar dinheiro da conta).
  await syncPurchaseMirrors(groupId, card, purchases);
  // Compra que passou dos 80% do limite: avisa na hora. Falha no aviso não
  // atrapalha a compra.
  if (card.limit !== null && purchaseListener) {
    void purchaseListener(groupId, cardId).catch(() => {});
  }
  return purchases;
}

// O módulo de lembretes (que já depende deste) se registra aqui pra avisar do
// limite logo depois de cada compra, sem import circular.
type PurchaseListener = (groupId: string, cardId: string) => Promise<void>;
let purchaseListener: PurchaseListener | null = null;
export function onCardPurchase(listener: PurchaseListener): void {
  purchaseListener = listener;
}

export async function removePurchase(userId: string, cardId: string, purchaseId: string) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  const purchase = await findPurchaseById(cardId, purchaseId);
  if (!purchase) {
    throw new PurchaseNotFoundError();
  }
  const entry = (await cardLedger(card)).get(purchase.statementMonth);
  if (entry && (entry.status === "paid" || entry.status === "carried")) {
    throw new StatementAlreadyPaidError();
  }
  await deletePurchase(cardId, purchaseId);
  await deletePurchaseMirrors(groupId, [purchaseId]);
}

export interface UpdatePurchaseInput {
  description: string;
  amount: number;
  categoryId: string | null;
  buyerId: string;
  purchaseDate: string;
}

// Editar uma compra do cartão. Nome, categoria e quem comprou valem pra
// compra toda (todas as parcelas em faturas ainda abertas); o valor é só o
// desta parcela. A data só muda na compra à vista -- mudar a data de uma
// parcelada embaralharia em que fatura cada parcela cai. Mudar a data pode
// levar a compra pra outra fatura, que também precisa estar aberta.
export async function updatePurchase(userId: string, cardId: string, purchaseId: string, input: UpdatePurchaseInput) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  const purchase = await findPurchaseById(cardId, purchaseId);
  if (!purchase) {
    throw new PurchaseNotFoundError();
  }

  const members = await findMembersByGroupId(groupId);
  if (!members.some((member) => member.id === input.buyerId)) {
    throw new InvalidBuyerError();
  }
  if (input.categoryId && input.categoryId !== purchase.categoryId && !(await categoryIsVisibleTo(input.categoryId, groupId))) {
    throw new InvalidCategoryError();
  }

  const statements = await findStatementsByCardId(cardId);
  const isPaidMonth = (month: string) => statements.get(month)?.isPaid ?? false;
  if (isPaidMonth(purchase.statementMonth)) {
    throw new StatementAlreadyPaidError();
  }

  const isInstallment = purchase.installmentsCount > 1;
  const purchaseDate = isInstallment ? purchase.purchaseDate : input.purchaseDate;
  const statementMonth = isInstallment ? purchase.statementMonth : statementMonthFor(purchaseDate, card.closingDay);
  if (isPaidMonth(statementMonth)) {
    throw new StatementAlreadyPaidError();
  }

  const siblings = isInstallment
    ? (await findAllPurchasesByCardId(cardId)).filter(
        (other) =>
          other.purchaseGroupId === purchase.purchaseGroupId && other.id !== purchase.id && !isPaidMonth(other.statementMonth)
      )
    : [];

  await updatePurchases(cardId, [
    {
      id: purchase.id,
      description: input.description,
      amountCents: toCents(input.amount),
      categoryId: input.categoryId,
      buyerId: input.buyerId,
      purchaseDate,
      statementMonth,
    },
    ...siblings.map((other) => ({
      id: other.id,
      description: input.description,
      categoryId: input.categoryId,
      buyerId: input.buyerId,
    })),
  ]);
  const touched = (await findAllPurchasesByCardId(cardId)).filter(
    (other) => other.id === purchase.id || siblings.some((sibling) => sibling.id === other.id)
  );
  await syncPurchaseMirrors(groupId, card, touched);
  return (await findPurchaseById(cardId, purchaseId))!;
}

// Categoria de uma compra pelo "Sem categoria" e pelo sininho. Não mexe em
// dinheiro, então vale também com a fatura já paga. As outras parcelas que
// ainda não têm categoria ganham a mesma, pra pergunta não voltar todo mês.
// Quem chama já conferiu se a pessoa pode mexer no lançamento.
export async function setPurchaseCategory(groupId: string, cardId: string, purchaseId: string, categoryId: string): Promise<void> {
  const found = await findCardById(cardId);
  const card = found?.groupId === groupId ? found : null;
  const purchases = card ? await findAllPurchasesByCardId(cardId) : [];
  const purchase = purchases.find((row) => row.id === purchaseId);
  if (!card || !purchase) throw new PurchaseNotFoundError();
  const touched = purchases.filter(
    (row) => row.id === purchase.id || (row.purchaseGroupId === purchase.purchaseGroupId && !row.categoryId)
  );
  await updatePurchases(cardId, touched.map((row) => ({ id: row.id, categoryId })));
  await syncPurchaseMirrors(groupId, card, touched.map((row) => ({ ...row, categoryId })));
}

// Todas as faturas do cartão que têm compra, mês a mês (da mais nova pra mais
// antiga): total, vencimento e se já foi paga. A fatura atual entra mesmo
// vazia, pra lista nunca ficar sem o mês de agora.
export async function listStatements(userId: string, cardId: string) {
  const { card } = await requireManageableCard(userId, cardId);
  const ledger = await cardLedger(card);
  const current = currentStatementMonth(card.closingDay);
  const months = new Set([...ledger.keys(), current]);
  return [...months]
    .sort((a, b) => b.localeCompare(a))
    .map((month) => {
      const entry = ledger.get(month);
      return {
        month,
        dueDate: dueDateFor(month, card.closingDay, card.dueDay),
        total: fromCents(entry?.totalCents ?? 0),
        isPaid: isSettled(entry),
        status: entry?.status ?? "empty",
        paid: fromCents(entry?.paidCents ?? 0),
        remaining: fromCents(entry?.openCents ?? 0),
      };
    });
}

export async function getStatement(userId: string, cardId: string, month?: string) {
  const { card } = await requireManageableCard(userId, cardId);
  const statementMonth = month ?? currentStatementMonth(card.closingDay);
  const [purchases, ledger] = await Promise.all([findPurchasesByCardAndStatement(cardId, statementMonth), cardLedger(card)]);
  return {
    ...summarizePurchases(card, statementMonth, purchases, ledger.get(statementMonth)),
    purchases,
  };
}

// Mesma ideia das parcelas de dívida: pagar a fatura lança um gasto de
// verdade na conta do cartão, dividido por pessoa pelo que cada uma comprou
// de fato (não dividido igual) -- quem marca como paga é quem pagou, e as
// partes alimentam o "quem deve quem" do resto do grupo.
export interface StatementPaymentInput {
  amount: number;
  // Padrão: hoje.
  paidAt?: string;
  // De qual conta saiu (padrão: a conta do cartão).
  accountId?: string | null;
}

// Paga a fatura (inteira ou uma parte). O dinheiro sai da conta na hora --
// mesmo que a conta fique negativa: pagou, saiu. Não é gasto (cada compra já
// contou como gasto no dia dela).
export async function addStatementPayment(userId: string, cardId: string, month: string, input: StatementPaymentInput) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  const entry = (await cardLedger(card)).get(month);
  const amountCents = toCents(input.amount);
  const openCents = entry?.openCents ?? 0;
  if (!(amountCents > 0) || openCents === 0 || amountCents > openCents) {
    throw new InvalidPaymentError();
  }
  const account = input.accountId ? await findUsableAccount(groupId, userId, input.accountId) : await accountForCard(groupId, card);
  if (!account) throw new InvalidPaymentError();
  const paidAt = input.paidAt ?? todayInBrazil();
  const ref = statementRef(cardId, month);

  await runLedgerTransaction(groupId, async (t) => {
    const current = await t.get(ref);
    const payments = ((current.data()?.payments ?? []) as StatementPayment[]).slice();
    // Relido dentro da transação: dois "Pagar" ao mesmo tempo não pagam a
    // fatura duas vezes (o segundo vê que já não falta nada).
    const alreadyPaid = payments.reduce((sum, p) => sum + p.amountCents, 0);
    const stillOpen = Math.min(openCents, (entry?.totalCents ?? 0) - alreadyPaid);
    if (amountCents > stillOpen) throw new InvalidPaymentError();
    const transactionId = writeNewTransaction(t, {
      groupId,
      accountId: account.id,
      accountType: account.type,
      accountOwnerId: account.ownerUserId,
      categoryId: null,
      payerId: userId,
      createdBy: userId,
      description: `Pagamento da fatura ${card.name}`,
      amount: amountCents / 100,
      transactionType: "expense",
      occurredAt: paidAt,
      isPrivate: false,
      splitType: "none",
      transferKind: "card",
      linkKind: "card_payment",
      cardId: card.id,
    });
    payments.push({ id: transactionId, amountCents, paidAt, transactionId });
    const settled = amountCents >= stillOpen;
    // transactionId = o último pagamento (quem lia o pagamento antigo, de um
    // lançamento só, continua achando).
    t.set(ref, { payments, isPaid: settled, paidAt: settled ? FieldValue.serverTimestamp() : null, transactionId }, { merge: true });
  });
  return getStatement(userId, cardId, month);
}

// Tira um pagamento (o lançamento dele some e o dinheiro volta pra conta).
export async function removeStatementPayment(userId: string, cardId: string, month: string, paymentId: string) {
  const { groupId } = await requireManageableCard(userId, cardId);
  const ref = statementRef(cardId, month);
  await runLedgerTransaction(groupId, async (t) => {
    const current = await t.get(ref);
    const data = current.data() ?? {};
    const payments = (data.payments ?? []) as StatementPayment[];
    const payment = payments.find((p) => p.id === paymentId);
    if (!payment) throw new PaymentNotFoundError();
    const removal = payment.transactionId ? await prepareTransactionDelete(t, payment.transactionId) : null;
    removal?.apply();
    const rest = payments.filter((p) => p.id !== paymentId);
    t.set(ref, { payments: rest, isPaid: false, paidAt: null, transactionId: rest.at(-1)?.transactionId ?? null }, { merge: true });
  });
  return getStatement(userId, cardId, month);
}

// O "Pagar" de um toque (Contas, lembretes): paga o que falta. Desmarcar tira
// todos os pagamentos da fatura.
export async function setStatementPaidForUser(userId: string, cardId: string, month: string, isPaid: boolean) {
  const { card } = await requireManageableCard(userId, cardId);
  const entry = (await cardLedger(card)).get(month);
  if (isPaid) {
    if (!entry || entry.openCents === 0) {
      if (!entry || entry.totalCents === 0) throw new PurchaseNotFoundError();
    } else {
      try {
        await addStatementPayment(userId, cardId, month, { amount: entry.openCents / 100 });
      } catch (err) {
        // Outro "Pagar" chegou antes e já quitou: tudo certo.
        if (!(err instanceof InvalidPaymentError)) throw err;
      }
    }
  } else {
    for (const payment of entry?.payments ?? []) {
      await removeStatementPayment(userId, cardId, month, payment.id);
    }
  }
  const statement = await findStatement(cardId, month);
  return statement ?? { isPaid: false, paidAt: null, transactionId: null, payments: [] };
}

export async function updateCardForUser(
  userId: string,
  cardId: string,
  input: { name: string; closingDay: number; dueDay: number; limit?: number | null }
) {
  const { card } = await requireManageableCard(userId, cardId);
  if (input.limit !== undefined && input.limit !== null && input.limit <= 0) {
    throw new InvalidLimitError();
  }
  // O limite de um cartão garantido só muda por depósito/retirada, então o
  // histórico sempre bate com o dinheiro que está guardado nele.
  if (card.limitType === "secured" && input.limit !== undefined) {
    throw new NotSecuredCardError();
  }
  const updated = await updateCard(cardId, input);
  if (input.closingDay !== card.closingDay) {
    await reassignOpenPurchases(cardId, input.closingDay);
  }
  return updated;
}

// Mudou o dia de fechamento: cada compra em fatura aberta volta pra fatura
// que a regra nova dá (parcela k = mês da 1ª parcela + k-1). Faturas já pagas
// não mudam, nem pra receber nem pra perder compra.
async function reassignOpenPurchases(cardId: string, closingDay: number) {
  const [purchases, statements] = await Promise.all([findAllPurchasesByCardId(cardId), findStatementsByCardId(cardId)]);
  const isPaidMonth = (month: string) => statements.get(month)?.isPaid ?? false;
  const updates = purchases.flatMap((purchase) => {
    if (isPaidMonth(purchase.statementMonth)) return [];
    const target = addMonths(statementMonthFor(purchase.purchaseDate, closingDay), purchase.installmentNumber - 1);
    if (target === purchase.statementMonth || isPaidMonth(target)) return [];
    return [{ id: purchase.id, statementMonth: target }];
  });
  await updatePurchases(cardId, updates);
}

// Cartão com limite garantido: "Guardar mais" aumenta o limite exatamente no
// valor depositado; "Resgatar" diminui, mas só até o que as compras não estão
// segurando -- o resto fica preso até essas faturas serem pagas, igual o
// banco faria.
export async function adjustSecuredLimit(
  userId: string,
  cardId: string,
  input: { direction: "deposit" | "withdraw"; amount: number }
) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  if (card.limitType !== "secured") {
    throw new NotSecuredCardError();
  }
  if (!(input.amount > 0)) {
    throw new InvalidLimitError();
  }

  const amountCents = toCents(input.amount);
  const deltaCents = input.direction === "deposit" ? amountCents : -amountCents;
  // O quanto as compras em aberto prendem do limite (lido fora da transação:
  // compras novas não mudam o que já estava preso).
  const heldCents = input.direction === "withdraw" ? sumCents(await computeUnpaidByMonth(card)) : 0;
  const transfer = card.securedFromAccount
    ? await securedTransferInput(userId, groupId, card, input.direction, amountCents / 100)
    : null;

  // O limite é relido dentro da transação: dois resgates ao mesmo tempo não
  // tiram mais do que está livre.
  await runLedgerTransaction(groupId, async (t) => {
    const current = toCardRow(await t.get(cardRef(cardId)));
    if (input.direction === "withdraw") {
      const availableCents = toCents(Number(current.limit ?? 0)) - heldCents;
      if (amountCents > availableCents) {
        throw new InsufficientAvailableLimitError();
      }
    }
    t.update(cardRef(cardId), { limitCents: FieldValue.increment(deltaCents), updatedAt: FieldValue.serverTimestamp() });
    if (transfer) writeNewTransaction(t, transfer);
  });
  return (await findCardById(cardId))!;
}

// "Esse dinheiro saiu da minha conta?" -- dá pra corrigir depois. Desligar
// tira do extrato todos os lançamentos de guardar/resgatar (a conta volta a
// ser o que era, o limite continua); ligar lança o dinheiro guardado hoje no
// cartão como um guardar só, com data de hoje.
export async function setSecuredSourceForUser(userId: string, cardId: string, fromAccount: boolean) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  if (card.limitType !== "secured") {
    throw new NotSecuredCardError();
  }
  if (card.securedFromAccount === fromAccount) return card;

  if (fromAccount) {
    const parked = Number(card.limit ?? 0);
    if (parked > 0) {
      await recordSecuredTransfer(userId, groupId, card, "deposit", parked);
    }
  } else {
    await deleteTransactionsBatch(await findSecuredCardTransferIds(cardId));
  }
  return setCardSecuredFromAccount(cardId, fromAccount);
}

// "Esse cartão é só meu" / "é do grupo" -- dá pra corrigir depois de criado
// (o formulário começa em "Do grupo" e é fácil passar batido). O dinheiro
// guardado num cartão garantido muda junto: os lançamentos de guardar/resgatar
// passam pra conta nova (a pessoal de quem mudou, ou a Nossa Conta). Faturas
// já pagas ficam onde foram pagas -- aquele dinheiro saiu mesmo daquela conta.
export async function setCardScopeForUser(userId: string, cardId: string, scope: CardScope) {
  const { groupId, card } = await requireManageableCard(userId, cardId);
  const ownerUserId = scope === "personal" ? userId : null;
  if (card.ownerUserId === ownerUserId) return card;

  const account = await findAccountForOwner(groupId, ownerUserId);
  if (!account) {
    throw new CardNotFoundError();
  }
  const transferIds = await findSecuredCardTransferIds(cardId);
  await Promise.all(
    transferIds.map((id) =>
      updateTransaction(id, { accountId: account.id, accountType: account.type, accountOwnerId: account.ownerUserId })
    )
  );
  const updated = await setCardOwner(cardId, ownerUserId);
  await syncPurchaseMirrors(groupId, updated, await findAllPurchasesByCardId(cardId));
  return updated;
}

// Cor do cartãozinho (prata, rosa, azul, preto, platinado; null = automática).
export async function setCardColorForUser(userId: string, cardId: string, color: CardColor | null) {
  await requireManageableCard(userId, cardId);
  return setCardColor(cardId, color);
}

export async function removeCard(userId: string, cardId: string) {
  const { groupId } = await requireManageableCard(userId, cardId);
  await deletePurchaseMirrors(groupId, (await findAllPurchasesByCardId(cardId)).map((purchase) => purchase.id));
  // O que ainda estava guardado no cartão volta pra conta: os lançamentos de
  // guardar/resgatar somem junto com o cartão.
  const transferIds = await findSecuredCardTransferIds(cardId);
  const linkedTransactionIds = await deleteCard(cardId);
  await deleteTransactionsBatch([...linkedTransactionIds, ...transferIds]);
}
