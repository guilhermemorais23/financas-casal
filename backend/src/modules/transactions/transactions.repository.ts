import { AggregateField, FieldValue } from "firebase-admin/firestore";
import { db } from "../../db/firestore";
import { findVisibleCategories, replacementCategoryId } from "../categories/categories.repository";
import { fromCents, toCents } from "../../utils/money";
import { invalidateTransactionReads, memoizeReads } from "../../utils/readCache";
import { pastSnapshot } from "../../utils/pastSnapshot";
import { todayInBrazil } from "../../utils/month";

export type SplitType = "none" | "equal" | "proportional" | "by_category" | "custom";
export type TransactionType = "expense" | "income";
// Como foi pago de fato -- não depende de em qual conta do PAR. o lançamento
// está, nem de parcelamento (compra no cartão em 1x continua "crédito").
// Opcional: lançamentos antigos e os gerados por dívidas, faturas etc. ficam
// com null.
export const PAYMENT_METHODS = ["credit", "debit", "pix", "cash"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface TransactionRow {
  id: string;
  groupId: string;
  accountId: string;
  accountType: "personal" | "joint";
  accountOwnerId: string | null;
  categoryId: string | null;
  payerId: string;
  createdBy: string;
  description: string;
  amount: string;
  transactionType: TransactionType;
  occurredAt: string;
  isPrivate: boolean;
  splitType: SplitType;
  paymentMethod: PaymentMethod | null;
  // Só preenchido em lançamentos gerados como parte de uma série recorrente
  // (assinatura, aluguel, salário...). recurringGroupId é o id da primeira
  // ocorrência da série (igual em todas, inclusive na primeira);
  // recurringIndex/recurringTotal dizem a posição dela na série (ex.: 3 de 12).
  // Lançamentos avulsos deixam os três null.
  recurringGroupId: string | null;
  recurringIndex: number | null;
  recurringTotal: number | null;
  // Só faz sentido quando splitType !== "none" -- se a parte do(s) outro(s)
  // membro(s) já foi acertada fora do app (um Pix, dinheiro...). É só uma marca
  // manual, ligada e desligada pelo extrato; não mexe no amountCents nem no
  // efeito real do lançamento no saldo da conta.
  isSettled: boolean;
  // Id do lançamento de receita de verdade criado quando isto foi marcado como
  // acertado (ver setSplitSettledForUser em transactions.service.ts) -- o mesmo
  // padrão de lançamento ligado das dívidas e dos cartões: "pago"
  // não é só uma marca, tem um lançamento real no extrato por trás, apagado de
  // novo se a divisão for reaberta. Null enquanto isSettled for false.
  settlementTransactionId: string | null;
  // Só preenchido em dinheiro que entrou ou saiu de um cartão com limite
  // garantido ("Guardar mais"/"Resgatar") -- é transferência, não gasto: muda o
  // saldo da conta (o dinheiro saiu mesmo), mas fica fora de todo total de
  // entrada e saída, pra relatórios e orçamento não contarem como gasto o
  // dinheiro guardado no cartão. Pertence ao cartão: apagar o cartão apaga
  // estes também, e eles não podem ser editados nem apagados sozinhos.
  securedCardId: string | null;
  // Preenchido só em dinheiro emprestado / recebido de volta pelos
  // Empréstimos -- uma transferência como o securedCardId acima: mexe no
  // saldo, nunca conta como gasto/receita. Pertence ao empréstimo
  // (editado/excluído só por ele).
  loanId: string | null;
  // Outras transferências (mexem no saldo, nunca contam como gasto/receita):
  // "goal" = dinheiro guardado numa meta ou retirado dela (goalId; só a tela
  // Metas desfaz); "accounts" = entre as suas contas (cada extrato traz o seu
  // lado, então o saldo de cada conta bate com o banco).
  transferKind: TransferKind | null;
  goalId: string | null;
  // Lançamento criado por outra tela (fatura paga, parcela de dívida,
  // reembolso de despesa dividida). Quem é dono
  // dele é essa tela: apagar ou mudar o valor por aqui deixaria a fatura
  // "paga" sem o dinheiro ter saído. Null nos lançamentos normais (e nos
  // antigos, de antes desse campo -- ver isLinkedTransaction no service).
  linkKind: LinkKind | null;
  // Marcações livres (função Planilha): "remédio", "família". Atravessam as
  // categorias. Vazio nos lançamentos de quem não usa.
  tags: string[];
  // Veio da importação de uma planilha (dá pra desfazer a importação inteira).
  sheetImportId: string | null;
  // Tem foto ou PDF do comprovante (o arquivo fica em receipts/<id>).
  hasReceipt: boolean;
  // Compra no crédito ou pagamento de fatura: de qual cartão.
  cardId: string | null;
}

// "card" = pagamento de fatura: o dinheiro sai da conta pro cartão. Não é
// gasto (o gasto já contou em cada compra no crédito, ver card_purchase).
export type TransferKind = "goal" | "accounts" | "card";

// card_purchase = a compra no crédito como gasto (espelho da compra do
// cartão; conta no mês e na categoria, mas não tira dinheiro da conta).
// card_payment = um pagamento da fatura (transferência conta -> cartão).
export const LINK_KINDS = ["card_statement", "debt_installment", "settlement", "card_purchase", "card_payment"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

// Os gastos lançados pela antiga Lista de compras têm "shopping" gravado. A
// tela saiu do app, então viraram lançamentos comuns: editar e excluir valem
// pelo extrato, senão ficariam presos a uma tela que não existe.
function storedLinkKind(value: unknown): LinkKind | null {
  return (LINK_KINDS as readonly unknown[]).includes(value) ? (value as LinkKind) : null;
}

// Transferências movem dinheiro entre a conta e outro lugar (um cartão
// garantido, alguém que te deve) sem ser receita nem gasto.
export function isTransferData(data: FirebaseFirestore.DocumentData): boolean {
  return Boolean(data.securedCardId || data.loanId || data.transferKind);
}

export interface TransactionListRow extends TransactionRow {
  categoryName: string | null;
  categoryEmoji: string | null;
}

const transactionsCol = db.collection("transactions");

function toTransactionRow(doc: FirebaseFirestore.DocumentSnapshot): TransactionRow {
  const data = doc.data()!;
  return {
    id: doc.id,
    groupId: data.groupId,
    accountId: data.accountId,
    accountType: data.accountType,
    accountOwnerId: data.accountOwnerId ?? null,
    categoryId: data.categoryId ?? null,
    payerId: data.payerId,
    createdBy: data.createdBy,
    description: data.description,
    amount: fromCents(data.amountCents),
    transactionType: data.transactionType,
    occurredAt: data.occurredAt,
    isPrivate: data.isPrivate,
    splitType: data.splitType,
    paymentMethod: data.paymentMethod ?? null,
    recurringGroupId: data.recurringGroupId ?? null,
    recurringIndex: data.recurringIndex ?? null,
    recurringTotal: data.recurringTotal ?? null,
    isSettled: data.isSettled ?? false,
    settlementTransactionId: data.settlementTransactionId ?? null,
    securedCardId: data.securedCardId ?? null,
    loanId: data.loanId ?? null,
    transferKind: data.transferKind ?? null,
    goalId: data.goalId ?? null,
    linkKind: storedLinkKind(data.linkKind),
    tags: Array.isArray(data.tags) ? data.tags : [],
    sheetImportId: data.sheetImportId ?? null,
    hasReceipt: data.hasReceipt === true,
    cardId: data.cardId ?? null,
  };
}

async function loadCategoriesMap(
  groupId: string
): Promise<Map<string, { name: string; emoji: string | null; parentId: string | null }>> {
  const categories = await findVisibleCategories(groupId);
  return new Map(categories.map((c) => [c.id, { name: c.name, emoji: c.emoji, parentId: c.parentId }]));
}

// Impressão digital das categorias (nome, emoji, categoria de cima): entra
// na conferência dos resumos guardados de meses passados -- renomear ou mudar
// de grupo uma categoria faz o resumo ser recalculado.
export async function categoriesFingerprint(groupId: string): Promise<string> {
  const map = await loadCategoriesMap(groupId);
  let hash = 0;
  const text = [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, c]) => `${id}|${c.name}|${c.emoji ?? ""}|${c.parentId ?? ""}`)
    .join(";");
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return `${map.size}.${(hash >>> 0).toString(36)}`;
}

// Primeiro dia do mês de hoje ("YYYY-MM-01"): tudo antes disso é "passado"
// e pode ser guardado pronto (utils/pastSnapshot).
export function currentMonthStart(): string {
  return `${todayInBrazil().slice(0, 7)}-01`;
}

// O MÊS DE AGORA do grupo inteiro, lido uma vez só e repartido em memória.
// O Painel pedia o mesmo mês 5 vezes, cada uma com um recorte (só gastos, só
// conta conjunta, só a pessoal...), e cada recorte era uma leitura nova dos
// mesmos documentos. Só pro mês atual (é ele que o Painel mostra e que muda
// toda hora); pra outras faixas, as consultas de sempre. null = use a
// consulta de sempre (faixa diferente ou índice groupId + occurredAt ainda não
// publicado).
function sharedMonthDocs(
  groupId: string,
  from: string,
  to: string
): Promise<FirebaseFirestore.QueryDocumentSnapshot[] | null> | null {
  const monthStart = currentMonthStart();
  const next = nextMonthStart(monthStart);
  // Qualquer pedaço de dentro do mês de agora (o mês inteiro, os "últimos 7
  // dias" deste mês...) sai da mesma leitura.
  if (from < monthStart || to > next || from >= to) return null;
  const whole = memoizeReads(
    `groupMonth:${groupId}:${monthStart}`,
    async () => {
      try {
        const snap = await transactionsCol
          .where("groupId", "==", groupId)
          .where("occurredAt", ">=", monthStart)
          .where("occurredAt", "<", next)
          .get();
        return snap.docs;
      } catch (err) {
        console.warn("[mês do grupo] consulta falhou, usando as de sempre:", (err as Error).message);
        return null;
      }
    },
    groupId
  );
  if (from === monthStart && to === next) return whole;
  return whole.then((docs) => docs?.filter((doc) => {
    const date = doc.get("occurredAt") as string;
    return date >= from && date < to;
  }) ?? null);
}

function nextMonthStart(monthStart: string): string {
  const [year, month] = monthStart.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

// Faixa que começa antes do mês de agora e termina dentro dele (os "últimos
// 7 dias" no começo do mês): divide em [antes, mês) e [mês, fim), pra a parte
// deste mês sair da leitura compartilhada. null = não precisa dividir.
function splitAtCurrentMonth(from: string, to: string): [string, string, string] | null {
  const monthStart = currentMonthStart();
  return from < monthStart && to > monthStart && to <= nextMonthStart(monthStart) ? [from, monthStart, to] : null;
}

const isJointDoc = (doc: FirebaseFirestore.QueryDocumentSnapshot) => doc.get("accountType") === "joint";
const isOwnDoc = (userId: string) => (doc: FirebaseFirestore.QueryDocumentSnapshot) => doc.get("accountOwnerId") === userId;
// Mesmo recorte das consultas "conjunta" / "própria" / as duas.
function inScope(docs: FirebaseFirestore.QueryDocumentSnapshot[], userId: string, scope: SummaryScope) {
  const own = isOwnDoc(userId);
  if (scope === "joint") return docs.filter(isJointDoc);
  if (scope === "own") return docs.filter(own);
  return docs.filter((doc) => isJointDoc(doc) || own(doc));
}

// Lançamento que aponta pra uma categoria que o grupo não tem mais (apagada
// antes de a exclusão passar a mover tudo pra "Outros") é lido como "Outros"
// (ou "Receita", se for entrada). Não grava nada: só muda o que a leitura
// devolve, então Relatórios, Painel e Orçamento somam no lugar certo.
// Sem categoria (null) continua null -- é o que o aviso de classificar pega.
function resolveCategoryId(
  categoryId: string | null,
  transactionType: TransactionType,
  categoriesById: Map<string, unknown>
): string | null {
  if (!categoryId || categoriesById.has(categoryId)) return categoryId;
  return replacementCategoryId(transactionType === "income" ? "income" : "expense");
}

export interface NewTransactionInput {
  groupId: string;
  accountId: string;
  accountType: "personal" | "joint";
  accountOwnerId: string | null;
  categoryId: string | null;
  payerId: string;
  createdBy: string;
  description: string;
  amount: number;
  transactionType: TransactionType;
  occurredAt: string;
  isPrivate: boolean;
  splitType: SplitType;
  paymentMethod?: PaymentMethod | null;
  securedCardId?: string | null;
  loanId?: string | null;
  transferKind?: TransferKind | null;
  goalId?: string | null;
  linkKind?: LinkKind | null;
  tags?: string[];
  sheetImportId?: string | null;
  cardId?: string | null;
}

export interface SplitInput {
  userId: string;
  shareAmountCents: number;
}

// O que o lote (batch) e a transação do Firestore têm em comum pra gravar.
interface Writer {
  set(ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData): unknown;
  delete(ref: FirebaseFirestore.DocumentReference): unknown;
}

function transactionData(
  base: Omit<NewTransactionInput, "occurredAt">,
  occurredAt: string,
  recurring: { groupId: string; index: number; total: number } | null
): FirebaseFirestore.DocumentData {
  return {
    groupId: base.groupId,
    accountId: base.accountId,
    accountType: base.accountType,
    accountOwnerId: base.accountOwnerId,
    categoryId: base.categoryId,
    payerId: base.payerId,
    createdBy: base.createdBy,
    description: base.description,
    amountCents: toCents(base.amount),
    transactionType: base.transactionType,
    occurredAt,
    isPrivate: base.isPrivate,
    splitType: base.splitType,
    paymentMethod: base.paymentMethod ?? null,
    recurringGroupId: recurring?.groupId ?? null,
    recurringIndex: recurring?.index ?? null,
    recurringTotal: recurring?.total ?? null,
    isSettled: false,
    settlementTransactionId: null,
    securedCardId: base.securedCardId ?? null,
    loanId: base.loanId ?? null,
    transferKind: base.transferKind ?? null,
    goalId: base.goalId ?? null,
    linkKind: base.linkKind ?? null,
    tags: base.tags ?? [],
    sheetImportId: base.sheetImportId ?? null,
    cardId: base.cardId ?? null,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

// ID do documento = userId dentro da subcoleção -- equivale ao
// UNIQUE(transaction_id, user_id) do SQL. groupId e transactionId são
// copiados em cada divisão pra conta de saldos poder consultá-las juntas
// (collection group).
function writeSplits(writer: Writer, groupId: string, ref: FirebaseFirestore.DocumentReference, splits: SplitInput[]) {
  for (const split of splits) {
    writer.set(ref.collection("splits").doc(split.userId), {
      groupId,
      transactionId: ref.id,
      userId: split.userId,
      shareAmountCents: split.shareAmountCents,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
}

// Lote do Firestore aceita até 500 gravações; acima disso divide em vários.
const BATCH_LIMIT = 450;
async function commitInChunks(ops: ((writer: Writer) => void)[]): Promise<void> {
  for (let start = 0; start < ops.length; start += BATCH_LIMIT) {
    const batch = db.batch();
    ops.slice(start, start + BATCH_LIMIT).forEach((op) => op(batch));
    await batch.commit();
  }
}

export async function insertTransaction(input: NewTransactionInput, splits: SplitInput[] = []): Promise<TransactionRow> {
  const [row] = await insertTransactionSeries(input, [input.occurredAt], splits);
  return row;
}

// Grava todas as ocorrências de uma série recorrente (ou, com
// `occurredAtDates` de um item só, um lançamento simples -- o insertTransaction
// acima é exatamente esse caso) num lote só, cada uma com sua cópia de
// `splits`. As referências dos documentos são criadas antes, então o id da
// primeira ocorrência já é conhecido antes de gravar -- e é ele que toda
// ocorrência (inclusive a primeira) guarda como recurringGroupId, a alça
// usada depois pra achar/cancelar "esta e todas as futuras". Lançamento e
// divisões vão no mesmo lote: nunca fica uma despesa dividida sem as
// divisões.
export async function insertTransactionSeries(
  base: Omit<NewTransactionInput, "occurredAt">,
  occurredAtDates: string[],
  splits: SplitInput[] = []
): Promise<TransactionRow[]> {
  const refs = occurredAtDates.map(() => transactionsCol.doc());
  const isRecurring = occurredAtDates.length > 1;
  const recurringGroupId = isRecurring ? refs[0].id : null;

  await commitInChunks(
    refs.map((ref, index) => (writer: Writer) => {
      const recurring = recurringGroupId ? { groupId: recurringGroupId, index: index + 1, total: occurredAtDates.length } : null;
      writer.set(ref, transactionData(base, occurredAtDates[index], recurring));
      writeSplits(writer, base.groupId, ref, splits);
    })
  );
  invalidateTransactionReads(base.groupId);

  const docs = await db.getAll(...refs);
  return docs.map(toTransactionRow);
}

// Vários lançamentos soltos (não é uma série) de uma vez, em lotes -- a
// importação de extrato chega a 500 de uma vez.
// Grava (ou regrava) um lançamento com id escolhido -- usado pelo espelho
// das compras no crédito (id fixo por compra, então regravar não duplica).
export function setTransactionDoc(writer: { set(ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData): unknown }, id: string, input: NewTransactionInput): void {
  writer.set(transactionsCol.doc(id), transactionData(input, input.occurredAt, null));
}

export async function insertTransactionsBatch(inputs: NewTransactionInput[]): Promise<number> {
  return (await insertTransactionsWithIds(inputs)).length;
}

// O mesmo, devolvendo os ids (na ordem de entrada).
export async function insertTransactionsWithIds(inputs: NewTransactionInput[]): Promise<string[]> {
  if (inputs.length === 0) return [];
  const refs = inputs.map(() => transactionsCol.doc());
  await commitInChunks(inputs.map((input, index) => (writer: Writer) => writer.set(refs[index], transactionData(input, input.occurredAt, null))));
  new Set(inputs.map((input) => input.groupId)).forEach((groupId) => invalidateTransactionReads(groupId));
  return refs.map((ref) => ref.id);
}

// Lançamento automático do banco: o que o grupo já tem nesses dias (pra não
// lançar de novo o que a pessoa já lançou na mão). Poucos dias = poucas leituras.
export async function findGroupTransactionsBetween(
  groupId: string,
  from: string,
  to: string
): Promise<{ occurredAt: string; amountCents: number; transactionType: TransactionType }[]> {
  const snap = await transactionsCol
    .where("groupId", "==", groupId)
    .where("occurredAt", ">=", from)
    .where("occurredAt", "<=", `${to}`)
    .get();
  return snap.docs.map((doc) => ({
    occurredAt: String(doc.get("occurredAt")),
    amountCents: Number(doc.get("amountCents")),
    transactionType: doc.get("transactionType") as TransactionType,
  }));
}

// A categoria usada da última vez num lançamento com esse mesmo nome (só
// igualdades: não precisa de índice novo). Poucas leituras por nome novo.
export async function findCategoryForDescription(groupId: string, description: string): Promise<string | null> {
  const snap = await transactionsCol.where("groupId", "==", groupId).where("description", "==", description).limit(5).get();
  const withCategory = snap.docs
    .filter((doc) => doc.get("categoryId"))
    .sort((a, b) => String(b.get("occurredAt")).localeCompare(String(a.get("occurredAt"))));
  return withCategory.length ? String(withCategory[0].get("categoryId")) : null;
}

// O mesmo envio de importação duas vezes (clique duplo, rede repetindo) em
// poucos minutos: só o primeiro grava.
const importCommitsCol = db.collection("importCommits");
const IMPORT_DEDUPE_MS = 10 * 60 * 1000;
export async function claimImportCommit(fingerprint: string): Promise<boolean> {
  const ref = importCommitsCol.doc(fingerprint);
  return db.runTransaction(async (t) => {
    const doc = await t.get(ref);
    if (doc.exists && (doc.data()!.at as number) > Date.now() - IMPORT_DEDUPE_MS) return false;
    t.set(ref, { at: Date.now() });
    return true;
  });
}

export async function releaseImportCommit(fingerprint: string): Promise<void> {
  await importCommitsCol.doc(fingerprint).delete();
}

// Pra usar dentro de db.runTransaction: grava um lançamento novo (e as
// divisões) junto com o que mais a transação gravar -- a fatura marcada como
// paga, a parcela, o empréstimo... Ou vai tudo, ou nada. Quem chama invalida
// o cache (invalidateTransactionReads) depois do commit.
export function writeNewTransaction(t: FirebaseFirestore.Transaction, input: NewTransactionInput, splits: SplitInput[] = []): string {
  const ref = transactionsCol.doc();
  t.set(ref, transactionData(input, input.occurredAt, null));
  writeSplits(t, input.groupId, ref, splits);
  return ref.id;
}

// Também dentro de db.runTransaction: lê o lançamento e as divisões (a
// transação do Firestore exige ler tudo antes de gravar) e devolve a função
// que apaga os dois. Lançamento que já não existe: não apaga nada.
export async function prepareTransactionDelete(
  t: FirebaseFirestore.Transaction,
  transactionId: string
): Promise<{ groupId: string | null; apply: () => void }> {
  const ref = transactionsCol.doc(transactionId);
  const [doc, splits] = await Promise.all([t.get(ref), t.get(ref.collection("splits"))]);
  // O comprovante (se tiver) vai junto, com os pedaços do arquivo.
  const receiptRef = db.collection("receipts").doc(transactionId);
  const receiptParts = doc.exists && doc.data()!.hasReceipt ? await t.get(receiptRef.collection("parts")) : null;
  return {
    groupId: doc.exists ? (doc.data()!.groupId as string) : null,
    apply: () => {
      splits.docs.forEach((split) => t.delete(split.ref));
      if (doc.exists) t.delete(ref);
      receiptParts?.docs.forEach((part) => t.delete(part.ref));
      t.delete(receiptRef);
    },
  };
}

// db.runTransaction + limpar o cache de leituras do grupo depois do commit.
export async function runLedgerTransaction<T>(groupId: string, fn: (t: FirebaseFirestore.Transaction) => Promise<T>): Promise<T> {
  const result = await db.runTransaction(fn);
  invalidateTransactionReads(groupId);
  return result;
}

export function transactionDocRef(transactionId: string): FirebaseFirestore.DocumentReference {
  return transactionsCol.doc(transactionId);
}

export { toTransactionRow };

// Todas as ocorrências com o mesmo recurringGroupId -- um filtro de
// igualdade só, sem índice composto. Quem chama (cancelRecurringForUser)
// filtra "esta e as futuras" em memória; uma série tem no máximo
// MAX_RECURRENCE_MONTHS (36) linhas, barato de qualquer jeito.
export async function findRecurringSeries(recurringGroupId: string): Promise<TransactionRow[]> {
  const snapshot = await transactionsCol.where("recurringGroupId", "==", recurringGroupId).get();
  return snapshot.docs.map(toTransactionRow);
}

export async function findGoalTransferIds(goalId: string): Promise<string[]> {
  const snapshot = await transactionsCol.where("goalId", "==", goalId).select().get();
  return snapshot.docs.map((doc) => doc.id);
}

export async function findSecuredCardTransferIds(cardId: string): Promise<string[]> {
  const snapshot = await transactionsCol.where("securedCardId", "==", cardId).select().get();
  return snapshot.docs.map((doc) => doc.id);
}

// Lançamentos de antes do linkKind: é o reembolso de alguma despesa dividida?
export async function isSettlementTransaction(transactionId: string): Promise<boolean> {
  const snapshot = await transactionsCol.where("settlementTransactionId", "==", transactionId).limit(1).select().get();
  return !snapshot.empty;
}

// Apaga lançamentos junto com as divisões deles, em lote.
export async function deleteTransactionsBatch(transactionIds: string[]): Promise<void> {
  if (transactionIds.length === 0) return;
  const refs = transactionIds.map((id) => transactionsCol.doc(id));
  const [docs, splitSnaps] = await Promise.all([
    db.getAll(...refs),
    Promise.all(refs.map((ref) => ref.collection("splits").get())),
  ]);
  const ops: ((writer: Writer) => void)[] = [];
  splitSnaps.forEach((snap) => snap.docs.forEach((split) => ops.push((writer) => writer.delete(split.ref))));
  refs.forEach((ref) => ops.push((writer) => writer.delete(ref)));
  // O comprovante (se tiver) vai junto, com os pedaços do arquivo. Só lê os
  // pedaços de quem tem comprovante; apagar um documento que não existe não dá erro.
  const withReceipt = docs.filter((doc) => doc.exists && doc.data()!.hasReceipt).map((doc) => doc.id);
  const partSnaps = await Promise.all(withReceipt.map((id) => db.collection("receipts").doc(id).collection("parts").get()));
  partSnaps.forEach((snap) => snap.docs.forEach((part) => ops.push((writer) => writer.delete(part.ref))));
  transactionIds.forEach((id) => ops.push((writer) => writer.delete(db.collection("receipts").doc(id))));
  await commitInChunks(ops);
  const groupIds = new Set(docs.filter((doc) => doc.exists).map((doc) => doc.data()!.groupId as string));
  groupIds.forEach((groupId) => invalidateTransactionReads(groupId));
}

export async function findTransactionsVisibleTo(
  groupId: string,
  requestingUserId: string,
  limit: number,
  range?: { monthStart: string; monthEnd: string },
  accountId?: string
): Promise<TransactionListRow[]> {
  let jointQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountType", "==", "joint");
  let ownQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountOwnerId", "==", requestingUserId);

  if (accountId) {
    jointQuery = jointQuery.where("accountId", "==", accountId);
    ownQuery = ownQuery.where("accountId", "==", accountId);
  }
  if (range) {
    jointQuery = jointQuery.where("occurredAt", ">=", range.monthStart).where("occurredAt", "<", range.monthEnd);
    ownQuery = ownQuery.where("occurredAt", ">=", range.monthStart).where("occurredAt", "<", range.monthEnd);
  }

  const shared = range && !accountId ? await sharedMonthDocs(groupId, range.monthStart, range.monthEnd) : null;
  let merged: FirebaseFirestore.QueryDocumentSnapshot[];
  if (shared) {
    merged = inScope(shared, requestingUserId, "visible");
  } else {
    const [jointSnap, ownSnap] = await Promise.all([jointQuery.get(), ownQuery.get()]);
    const seen = new Set<string>();
    merged = [...jointSnap.docs, ...ownSnap.docs].filter((doc) => {
      if (seen.has(doc.id)) return false;
      seen.add(doc.id);
      return true;
    });
  }

  const categoriesById = await loadCategoriesMap(groupId);

  return merged
    .filter((doc) => {
      const data = doc.data();
      return data.isPrivate === false || data.createdBy === requestingUserId;
    })
    .sort((a, b) => {
      const occurredCompare = (b.data().occurredAt as string).localeCompare(a.data().occurredAt as string);
      if (occurredCompare !== 0) return occurredCompare;
      const aCreated = (a.data().createdAt as FirebaseFirestore.Timestamp | undefined)?.toMillis() ?? 0;
      const bCreated = (b.data().createdAt as FirebaseFirestore.Timestamp | undefined)?.toMillis() ?? 0;
      return bCreated - aCreated;
    })
    .slice(0, limit)
    .map((doc) => {
      const stored = toTransactionRow(doc);
      const row = { ...stored, categoryId: resolveCategoryId(stored.categoryId, stored.transactionType, categoriesById) };
      const category = row.categoryId ? categoriesById.get(row.categoryId) : undefined;
      return { ...row, categoryName: category?.name ?? null, categoryEmoji: category?.emoji ?? null };
    });
}

export async function findTransactionById(transactionId: string): Promise<TransactionRow | null> {
  const doc = await transactionsCol.doc(transactionId).get();
  if (!doc.exists) return null;
  return toTransactionRow(doc);
}

export async function deleteTransaction(transactionId: string): Promise<void> {
  await deleteTransactionsBatch([transactionId]);
}

export async function updateTransaction(
  transactionId: string,
  fields: {
    description?: string;
    amount?: number;
    transactionType?: TransactionType;
    categoryId?: string | null;
    occurredAt?: string;
    payerId?: string;
    // null volta pra "não informado".
    paymentMethod?: PaymentMethod | null;
    // Mudar um lançamento de conta também exige mudar o accountType e o
    // accountOwnerId dele (copiados da conta na hora de gravar, pras consultas
    // de privacidade acima) -- o service descobre a conta de destino e passa os
    // três juntos, nunca só o accountId.
    accountId?: string;
    accountType?: "personal" | "joint";
    accountOwnerId?: string | null;
    // Só ao passar um lançamento pra conta pessoal de quem moveu.
    createdBy?: string;
    tags?: string[];
  },
  // undefined: as divisões ficam como estão; uma lista (vazia inclusive):
  // troca todas, no mesmo lote da edição.
  splits?: SplitInput[]
): Promise<TransactionRow> {
  const update: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
  if (fields.description !== undefined) update.description = fields.description;
  if (fields.amount !== undefined) update.amountCents = toCents(fields.amount);
  if (fields.transactionType !== undefined) update.transactionType = fields.transactionType;
  if (fields.categoryId !== undefined) update.categoryId = fields.categoryId;
  if (fields.occurredAt !== undefined) update.occurredAt = fields.occurredAt;
  if (fields.payerId !== undefined) update.payerId = fields.payerId;
  if (fields.paymentMethod !== undefined) update.paymentMethod = fields.paymentMethod;
  if (fields.accountId !== undefined) update.accountId = fields.accountId;
  if (fields.accountType !== undefined) update.accountType = fields.accountType;
  if (fields.accountOwnerId !== undefined) update.accountOwnerId = fields.accountOwnerId;
  if (fields.createdBy !== undefined) update.createdBy = fields.createdBy;
  if (fields.tags !== undefined) update.tags = fields.tags;

  const ref = transactionsCol.doc(transactionId);
  const batch = db.batch();
  batch.update(ref, update);
  if (splits !== undefined) {
    const [current, existing] = await Promise.all([ref.get(), ref.collection("splits").get()]);
    existing.docs.forEach((split) => batch.delete(split.ref));
    if (current.exists) writeSplits(batch, current.data()!.groupId, ref, splits);
  }
  await batch.commit();
  const doc = await ref.get();
  invalidateTransactionReads(doc.data()?.groupId);
  return toTransactionRow(doc);
}

export interface AccountBalanceRow {
  accountId: string;
  balanceCents: number;
}

// Entrada menos saída por conta (não existe saldo guardado -- ver as notas
// do esquema). Somado pelo próprio Firestore (sum): ~3 leituras por conta,
// em vez de uma por lançamento desde sempre -- isso era o que mais pesava na
// cota, e crescia todo mês. Sem o índice (firestore.indexes.json não
// publicado ainda), volta pro jeito antigo em vez de quebrar.
export function getAccountBalances(groupId: string): Promise<AccountBalanceRow[]> {
  return memoizeReads(
    `balances:${groupId}`,
    () =>
      sumAccountBalances(groupId).catch((err) => {
        console.warn("[saldos] soma no Firestore falhou, lendo tudo:", (err as Error).message);
        return loadAccountBalances(groupId);
      }),
    groupId
  );
}

async function sumAccountBalances(groupId: string): Promise<AccountBalanceRow[]> {
  const accounts = await db.collection("accounts").where("groupId", "==", groupId).select().get();
  const sumOf = async (query: FirebaseFirestore.Query) =>
    Number((await query.aggregate({ cents: AggregateField.sum("amountCents") }).get()).data().cents ?? 0);
  return Promise.all(
    accounts.docs.map(async (account) => {
      const base = transactionsCol.where("groupId", "==", groupId).where("accountId", "==", account.id);
      const [income, expense, onCard] = await Promise.all([
        sumOf(base.where("transactionType", "==", "income")),
        sumOf(base.where("transactionType", "==", "expense")),
        // Compra no crédito é gasto, mas o dinheiro só sai da conta quando a
        // fatura é paga (card_payment) -- o espelho é sempre "expense".
        sumOf(base.where("linkKind", "==", "card_purchase")),
      ]);
      return { accountId: account.id, balanceCents: income - expense + onCard };
    })
  );
}

// O jeito antigo (lê todo lançamento do grupo). Fica como reserva e como
// conferência nos testes.
export async function loadAccountBalances(groupId: string): Promise<AccountBalanceRow[]> {
  const snapshot = await transactionsCol.where("groupId", "==", groupId).select("accountId", "amountCents", "transactionType", "linkKind").get();
  const balances = new Map<string, number>();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    // Compra no crédito é gasto, mas o dinheiro só sai da conta quando a
    // fatura é paga (card_payment).
    if (data.linkKind === "card_purchase") continue;
    const delta = data.transactionType === "income" ? data.amountCents : -data.amountCents;
    balances.set(data.accountId, (balances.get(data.accountId) ?? 0) + delta);
  }
  return Array.from(balances.entries()).map(([accountId, balanceCents]) => ({ accountId, balanceCents }));
}

export interface CategorySummaryRow {
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  total: string;
}

export interface PayerSummaryRow {
  payerId: string;
  total: string;
}

export type SummaryScope = "joint" | "visible" | "own";

// "joint": só o que sai da "Nossa Conta" -- usado pela tela Par, que é
// justamente sobre o orçamento compartilhado.
// "visible": conjunta + a conta pessoal de quem pede -- exatamente o que o
// findTransactionsVisibleTo devolve, então uma tela que mostra divisão por
// categoria e extrato juntos (Relatórios) nunca tem um contradizendo o outro.
// "own": só a conta pessoal de quem pede -- a mesma base do número do Painel
// e do fechamento do mês, pra "onde mais foi" bater com "saiu".
function fetchExpenseDocsForSummary(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  return memoizeReads(`summaryDocs:${groupId}:${requestingUserId}:${monthStart}:${monthEnd}:${scope}`, () =>
    loadExpenseDocsForSummary(groupId, requestingUserId, monthStart, monthEnd, scope)
,
    groupId
  );
}

async function loadExpenseDocsForSummary(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const split = splitAtCurrentMonth(monthStart, monthEnd);
  if (split) {
    const [before, now] = await Promise.all([
      loadExpenseDocsForSummary(groupId, requestingUserId, split[0], split[1], scope),
      loadExpenseDocsForSummary(groupId, requestingUserId, split[1], split[2], scope),
    ]);
    return [...before, ...now];
  }
  const shared = await sharedMonthDocs(groupId, monthStart, monthEnd);
  if (shared) return inScope(shared, requestingUserId, scope).filter((doc) => doc.get("transactionType") === "expense");

  let jointQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountType", "==", "joint")
    .where("transactionType", "==", "expense")
    .where("occurredAt", ">=", monthStart)
    .where("occurredAt", "<", monthEnd);

  if (scope === "joint") {
    return (await jointQuery.get()).docs;
  }

  const ownQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountOwnerId", "==", requestingUserId)
    .where("transactionType", "==", "expense")
    .where("occurredAt", ">=", monthStart)
    .where("occurredAt", "<", monthEnd);

  if (scope === "own") {
    return (await ownQuery.get()).docs;
  }

  const [jointSnap, ownSnap] = await Promise.all([jointQuery.get(), ownQuery.get()]);
  const seen = new Set<string>();
  return [...jointSnap.docs, ...ownSnap.docs].filter((doc) => {
    if (seen.has(doc.id)) return false;
    seen.add(doc.id);
    return true;
  });
}

type MonthlySummary = { byCategory: CategorySummaryRow[]; byPayer: PayerSummaryRow[]; total: string };

// Mês que já acabou: resultado guardado e só conferido (utils/pastSnapshot).
// O mês de agora é sempre calculado na hora.
export async function getMonthlySummary(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope = "joint"
): Promise<MonthlySummary> {
  if (monthEnd > currentMonthStart()) {
    return computeMonthlySummary(groupId, requestingUserId, monthStart, monthEnd, scope);
  }
  return pastSnapshot(
    groupId,
    `summary:${requestingUserId}:${scope}:${monthStart}`,
    { from: monthStart, to: monthEnd },
    () => computeMonthlySummary(groupId, requestingUserId, monthStart, monthEnd, scope),
    await categoriesFingerprint(groupId)
  );
}

async function computeMonthlySummary(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope
): Promise<MonthlySummary> {
  const docs = await fetchExpenseDocsForSummary(groupId, requestingUserId, monthStart, monthEnd, scope);

  const categoriesById = await loadCategoriesMap(groupId);

  // Uma passada só pelos documentos -- byCategory (com a trava de privacidade),
  // byPayer (sem a trava, ver comentário abaixo) e o total vão somando juntos,
  // em vez de três voltas separadas na mesma lista.
  const byCategoryMap = new Map<string, { categoryId: string | null; total: number }>();
  const byPayerMap = new Map<string, number>();
  let totalCents = 0;

  for (const doc of docs) {
    const data = doc.data();
    if (isTransferData(data)) continue;
    totalCents += data.amountCents;
    byPayerMap.set(data.payerId, (byPayerMap.get(data.payerId) ?? 0) + data.amountCents);

    if (data.isPrivate === false || data.createdBy === requestingUserId) {
      const resolved = resolveCategoryId(data.categoryId ?? null, data.transactionType, categoriesById);
      // Subcategoria (Casa › Hipoteca) soma na categoria de cima: Painel,
      // Orçamento e alertas continuam vendo só "Casa". O detalhe fica na Planilha.
      const categoryId = (resolved && categoriesById.get(resolved)?.parentId) || resolved;
      const key = categoryId ?? "none";
      const entry = byCategoryMap.get(key) ?? { categoryId, total: 0 };
      entry.total += data.amountCents;
      byCategoryMap.set(key, entry);
    }
  }
  const byCategory: CategorySummaryRow[] = Array.from(byCategoryMap.values())
    .map((entry) => {
      const category = entry.categoryId ? categoriesById.get(entry.categoryId) : undefined;
      return {
        categoryId: entry.categoryId,
        categoryName: category?.name ?? null,
        categoryEmoji: category?.emoji ?? null,
        total: fromCents(entry.total),
      };
    })
    .sort((a, b) => Number(b.total) - Number(a.total));

  // O byPayer de propósito NÃO respeita o isPrivate -- mantém a assimetria do
  // SQL original (o total gasto por pessoa de um casal é real, mesmo que a
  // descrição de um lançamento seja privada).
  const byPayer: PayerSummaryRow[] = Array.from(byPayerMap.entries()).map(([payerId, total]) => ({
    payerId,
    total: fromCents(total),
  }));

  return { byCategory, byPayer, total: fromCents(totalCents) };
}

export interface DailySeriesPoint {
  day: string;
  income: string;
  expense: string;
}

// Mesmo formato de consulta do findTransactionsVisibleTo (groupId +
// accountType/accountOwnerId + faixa de occurredAt, sem filtro de
// transactionType), então usa os índices compostos que já existem pro
// extrato -- sem índice novo. Diferente do fetchExpenseDocsForSummary, traz
// receitas e despesas, porque a série diária desenha as duas.
function fetchDocsForDateRange(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  return memoizeReads(`rangeDocs:${groupId}:${requestingUserId}:${monthStart}:${monthEnd}:${scope}`, () =>
    loadDocsForDateRange(groupId, requestingUserId, monthStart, monthEnd, scope)
,
    groupId
  );
}

async function loadDocsForDateRange(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const shared = await sharedMonthDocs(groupId, monthStart, monthEnd);
  if (shared) return inScope(shared, requestingUserId, scope);

  let jointQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountType", "==", "joint")
    .where("occurredAt", ">=", monthStart)
    .where("occurredAt", "<", monthEnd);

  if (scope === "joint") {
    return (await jointQuery.get()).docs;
  }

  const ownQuery: FirebaseFirestore.Query = transactionsCol
    .where("groupId", "==", groupId)
    .where("accountOwnerId", "==", requestingUserId)
    .where("occurredAt", ">=", monthStart)
    .where("occurredAt", "<", monthEnd);

  const [jointSnap, ownSnap] = await Promise.all([jointQuery.get(), ownQuery.get()]);
  const seen = new Set<string>();
  return [...jointSnap.docs, ...ownSnap.docs].filter((doc) => {
    if (seen.has(doc.id)) return false;
    seen.add(doc.id);
    return true;
  });
}

// Quanto o saldo das contas que a pessoa vê (a dela e a conjunta) mudou em cada
// dia da faixa, com a mesma regra do getAccountBalances: compra no crédito só
// sai da conta quando a fatura é paga. Usa a mesma leitura do getDailySeries,
// então não custa nada a mais no Firestore.
export async function getAccountChangesByDay(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string
): Promise<Map<string, number>> {
  const docs = await fetchDocsForDateRange(groupId, requestingUserId, monthStart, monthEnd, "visible");
  const byDay = new Map<string, number>();
  for (const doc of docs) {
    const data = doc.data();
    if (data.linkKind === "card_purchase") continue;
    const delta = data.transactionType === "income" ? data.amountCents : -data.amountCents;
    byDay.set(data.occurredAt, (byDay.get(data.occurredAt) ?? 0) + delta);
  }
  return byDay;
}

export interface OwnRangeDoc {
  month: string;
  date: string;
  amountCents: number;
  transactionType: TransactionType;
  isSecuredCardTransfer: boolean;
  isLoanTransfer: boolean;
  // Guardado numa meta (soma com o guardado no cartão: saiu da conta, é seu).
  isGoalTransfer: boolean;
  // Entre as suas contas: não é receita nem gasto.
  isAccountsTransfer: boolean;
  // Pagamento de fatura: sai da conta, mas não é gasto (já contou na compra).
  isCardPayment: boolean;
  // Compra no crédito: é gasto, mas ainda não saiu da conta.
  isCardPurchase: boolean;
}

// Uma consulta só pra faixa inteira, só a conta pessoal (accountOwnerId, e
// não o escopo de grupo mais amplo das consultas de resumo e série diária) --
// bate exatamente com o que o número principal do Painel ("Você tem no mês")
// já significa. Mesma combinação de igualdade + faixa do ramo "own" do
// fetchDocsForDateRange acima, então reaproveita um índice que já existe em
// vez de precisar publicar um índice composto novo.
export function findOwnDocsForRange(
  groupId: string,
  userId: string,
  rangeStart: string,
  rangeEnd: string
): Promise<OwnRangeDoc[]> {
  return memoizeReads(`ownDocs:${groupId}:${userId}:${rangeStart}:${rangeEnd}`, () =>
    loadOwnDocsForRange(groupId, userId, rangeStart, rangeEnd)
,
    groupId
  );
}

async function loadOwnDocsForRange(
  groupId: string,
  userId: string,
  rangeStart: string,
  rangeEnd: string
): Promise<OwnRangeDoc[]> {
  const shared = await sharedMonthDocs(groupId, rangeStart, rangeEnd);
  const docs = shared
    ? shared.filter(isOwnDoc(userId))
    : (
        await transactionsCol
          .where("groupId", "==", groupId)
          .where("accountOwnerId", "==", userId)
          .where("occurredAt", ">=", rangeStart)
          .where("occurredAt", "<", rangeEnd)
          .select("occurredAt", "amountCents", "transactionType", "securedCardId", "loanId", "transferKind", "linkKind")
          .get()
      ).docs;
  return docs.map((doc) => {
    const data = doc.data();
    return {
      month: (data.occurredAt as string).slice(0, 7),
      date: (data.occurredAt as string).slice(0, 10),
      amountCents: data.amountCents as number,
      transactionType: data.transactionType as TransactionType,
      isSecuredCardTransfer: Boolean(data.securedCardId),
      isLoanTransfer: Boolean(data.loanId),
      isGoalTransfer: data.transferKind === "goal",
      isAccountsTransfer: data.transferKind === "accounts",
      isCardPayment: data.transferKind === "card",
      isCardPurchase: data.linkKind === "card_purchase",
    };
  });
}

// Entrada e saída acumuladas por dia, do dia 1 até o último dia do mês -- um
// ponto por dia do calendário, pra linha não ter buracos, levando o total
// adiante nos dias sem lançamento. Sempre percorre o mês inteiro, não só até
// hoje: quem lança antes algo que vem mais tarde no mês (um salário ou uma
// conta que já sabe que cai dia 5, lançada no dia 1) espera que conte na
// hora -- parar em "hoje" fazia isso sumir sem aviso de todo widget que usa
// o dailyTrend (o Entrada x Saída do menu lateral, o gráfico acumulado) até
// o calendário chegar naquela data, mesmo com o total do mês na mesma tela
// já incluindo.
export async function getDailySeries(
  groupId: string,
  requestingUserId: string,
  monthStart: string,
  monthEnd: string,
  scope: SummaryScope = "visible"
): Promise<DailySeriesPoint[]> {
  const docs = await fetchDocsForDateRange(groupId, requestingUserId, monthStart, monthEnd, scope);

  const byDay = new Map<string, { income: number; expense: number }>();
  for (const doc of docs) {
    const data = doc.data();
    if (!(data.isPrivate === false || data.createdBy === requestingUserId)) continue;
    if (isTransferData(data)) continue;
    const entry = byDay.get(data.occurredAt) ?? { income: 0, expense: 0 };
    if (data.transactionType === "income") {
      entry.income += data.amountCents;
    } else {
      entry.expense += data.amountCents;
    }
    byDay.set(data.occurredAt, entry);
  }

  const lastDate = new Date(new Date(`${monthEnd}T00:00:00Z`).getTime() - 86_400_000);

  const points: DailySeriesPoint[] = [];
  let cumIncomeCents = 0;
  let cumExpenseCents = 0;
  for (
    const cursor = new Date(`${monthStart}T00:00:00Z`);
    cursor <= lastDate;
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  ) {
    const day = cursor.toISOString().slice(0, 10);
    const entry = byDay.get(day);
    if (entry) {
      cumIncomeCents += entry.income;
      cumExpenseCents += entry.expense;
    }
    points.push({ day, income: fromCents(cumIncomeCents), expense: fromCents(cumExpenseCents) });
  }
  return points;
}

export interface MonthlyTotalPoint {
  month: string; // "YYYY-MM"
  income: string;
  expense: string;
}

export interface YearlySummary {
  year: number;
  months: MonthlyTotalPoint[];
  totalIncome: string;
  totalExpense: string;
}

// Um ponto por mês (jan a dez, sempre os 12, mesmo os vazios) do ano todo --
// reaproveita o fetchDocsForDateRange com uma faixa de um ano em vez de um
// mês; os mesmos índices compostos cobrem os dois, o Firestore não liga pro
// tamanho da faixa.
export async function getYearlySummary(
  groupId: string,
  requestingUserId: string,
  year: number,
  scope: SummaryScope = "visible"
): Promise<YearlySummary> {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year + 1}-01-01`;
  const docs = await fetchDocsForDateRange(groupId, requestingUserId, yearStart, yearEnd, scope);

  const byMonth = new Map<string, { income: number; expense: number }>();
  for (const doc of docs) {
    const data = doc.data();
    if (!(data.isPrivate === false || data.createdBy === requestingUserId)) continue;
    if (isTransferData(data)) continue;
    const monthKey = (data.occurredAt as string).slice(0, 7);
    const entry = byMonth.get(monthKey) ?? { income: 0, expense: 0 };
    if (data.transactionType === "income") {
      entry.income += data.amountCents;
    } else {
      entry.expense += data.amountCents;
    }
    byMonth.set(monthKey, entry);
  }

  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  const months: MonthlyTotalPoint[] = [];
  for (let month = 1; month <= 12; month++) {
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    const entry = byMonth.get(monthKey) ?? { income: 0, expense: 0 };
    totalIncomeCents += entry.income;
    totalExpenseCents += entry.expense;
    months.push({ month: monthKey, income: fromCents(entry.income), expense: fromCents(entry.expense) });
  }

  return { year, months, totalIncome: fromCents(totalIncomeCents), totalExpense: fromCents(totalExpenseCents) };
}

export interface BalanceRow {
  paidBy: string;
  owedBy: string;
  totalOwed: string;
}

// "Quem deve quem", calculado do zero a partir dos lançamentos + divisões
// (era uma VIEW no SQL; é a mesma conta, só que feita no Node, porque o
// Firestore não agrega no servidor).
//
// Evita de propósito o db.collectionGroup("splits") -- ele precisa de uma
// exceção de índice COLLECTION_GROUP (splits.groupId) que não é criada
// sozinha e pode demorar pra ficar pronta depois de publicada, na primeira
// vez que uma consulta precisa dela. Foi exatamente o que aconteceu na
// primeira vez que isto foi ligado a uma tela de verdade: erro 500 em
// produção até o índice terminar. Ler a subcoleção de divisões de cada
// lançamento não precisa de índice nenhum (um get() de subcoleção é sempre
// limitado ao documento pai) -- N leituras em vez de 1, mas N aqui é "gastos
// divididos ainda não acertados no grupo", longe de uma escala em que isso
// importe pra um app de casal ou grupo pequeno.
// "Quem deve quem" de todos os gastos divididos desde sempre. Antes deste
// mês: o total guardado (utils/pastSnapshot), só conferido; este mês: lido na
// hora. Antes lia todo gasto do grupo e as divisões de cada um, toda vez.
export function getBalanceRows(groupId: string): Promise<BalanceRow[]> {
  return memoizeReads(`balanceRows:${groupId}`, () => loadBalanceRows(groupId), groupId);
}

async function loadBalanceRows(groupId: string): Promise<BalanceRow[]> {
  // Três pedaços: antes deste mês e depois dele (recorrentes já lançados
  // pros próximos meses) ficam guardados; este mês é lido na hora.
  const monthStart = currentMonthStart();
  const [year, month] = monthStart.split("-").map(Number);
  const nextStart = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const [past, current, future] = await Promise.all([
    pastSnapshot(groupId, "balanceRows", { from: null, to: monthStart }, async () =>
      Object.fromEntries(await pairTotalsFor(groupId, null, monthStart))
    ),
    pairTotalsFor(groupId, monthStart, nextStart),
    pastSnapshot(groupId, "balanceRowsFuture", { from: nextStart, to: "9999-12-31" }, async () =>
      Object.fromEntries(await pairTotalsFor(groupId, nextStart, null))
    ),
  ]);
  const pairTotals = new Map<string, number>(Object.entries(past));
  for (const [key, cents] of [...current, ...Object.entries(future)]) pairTotals.set(key, (pairTotals.get(key) ?? 0) + cents);

  return Array.from(pairTotals.entries())
    .map(([key, cents]) => {
      const [paidBy, owedBy] = key.split("__");
      return { paidBy, owedBy, totalOwed: fromCents(cents) };
    });
}

// Gastos do grupo numa faixa de datas (from incluído, to excluído; null =
// sem limite). Usa o índice groupId + occurredAt; se ele ainda não foi
// publicado, cai na consulta antiga e filtra a data aqui.
async function expenseDocsInRange(
  groupId: string,
  from: string | null,
  to: string | null,
  fields: string[]
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  if (from !== null && to !== null) {
    const shared = await sharedMonthDocs(groupId, from, to);
    if (shared) return shared.filter((doc) => doc.get("transactionType") === "expense");
  }
  if (from === null && to === null) {
    return (await transactionsCol.where("groupId", "==", groupId).where("transactionType", "==", "expense").select(...fields).get()).docs;
  }
  let query: FirebaseFirestore.Query = transactionsCol.where("groupId", "==", groupId);
  if (from !== null) query = query.where("occurredAt", ">=", from);
  if (to !== null) query = query.where("occurredAt", "<", to);
  try {
    const snap = await query.select("transactionType", ...fields).get();
    return snap.docs.filter((doc) => doc.get("transactionType") === "expense");
  } catch (err) {
    console.warn("[quem deve quem] consulta por data falhou, lendo tudo:", (err as Error).message);
    const all = await transactionsCol
      .where("groupId", "==", groupId)
      .where("transactionType", "==", "expense")
      .select("occurredAt", ...fields)
      .get();
    return all.docs.filter((doc) => {
      const date = doc.get("occurredAt") as string;
      return (from === null || date >= from) && (to === null || date < to);
    });
  }
}

async function pairTotalsFor(groupId: string, from: string | null, to: string | null): Promise<Map<string, number>> {
  const docs = await expenseDocsInRange(groupId, from, to, ["payerId", "splitType", "isSettled"]);

  // Um lançamento que alguém já marcou como "pago" (acertado fora do app -- um
  // Pix, dinheiro...), ou que nunca foi dividido, não tem mais nada a somar
  // aqui.
  const relevantDocs = docs.filter((doc) => {
    const data = doc.data();
    return data.splitType && data.splitType !== "none" && !data.isSettled;
  });
  const pairTotals = new Map<string, number>();
  if (relevantDocs.length === 0) return pairTotals;

  const splitsSnapshots = await Promise.all(relevantDocs.map((doc) => doc.ref.collection("splits").get()));
  relevantDocs.forEach((doc, index) => {
    const paidBy = doc.data().payerId as string;
    for (const splitDoc of splitsSnapshots[index].docs) {
      const data = splitDoc.data();
      if (data.userId === paidBy) continue;
      const key = `${paidBy}__${data.userId}`;
      pairTotals.set(key, (pairTotals.get(key) ?? 0) + data.shareAmountCents);
    }
  });
  return pairTotals;
}

// ---- Planilha do ano (função Planilha) ------------------------------------
// Tudo o que a pessoa vê (conta conjunta + a pessoal dela) numa faixa de
// datas, receita e despesa. Transferências (cartão guardado, empréstimo,
// meta, entre contas) não são gasto nem receita e ficam de fora; lançamento
// privado de outra pessoa também.
export interface SheetDoc {
  id: string;
  date: string;
  description: string;
  amountCents: number;
  transactionType: TransactionType;
  categoryId: string | null;
  tags: string[];
}

export async function findSheetDocs(groupId: string, userId: string, from: string, to: string): Promise<SheetDoc[]> {
  const [docs, categoriesById] = await Promise.all([
    fetchDocsForDateRange(groupId, userId, from, to, "visible"),
    loadCategoriesMap(groupId),
  ]);
  return docs
    .map((doc) => ({ doc, data: doc.data() }))
    .filter(({ data }) => !isTransferData(data) && (data.isPrivate === false || data.createdBy === userId))
    .map(({ doc, data }) => ({
      id: doc.id,
      date: String(data.occurredAt).slice(0, 10),
      description: data.description,
      amountCents: data.amountCents,
      transactionType: data.transactionType,
      categoryId: resolveCategoryId(data.categoryId ?? null, data.transactionType, categoriesById),
      tags: Array.isArray(data.tags) ? data.tags : [],
    }));
}

export async function findSheetImportIds(groupId: string, sheetImportId: string): Promise<string[]> {
  const snap = await transactionsCol.where("groupId", "==", groupId).where("sheetImportId", "==", sheetImportId).get();
  return snap.docs.map((doc) => doc.id);
}
