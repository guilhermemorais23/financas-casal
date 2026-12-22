// ============================================================================
// COMPRA NO CRÉDITO COMO GASTO (o "espelho" de cada compra do cartão)
// ============================================================================
// Cada compra do cartão (cada parcela, numa parcelada) tem um lançamento
// gêmeo, de id fixo "cp_<id da compra>", com linkKind "card_purchase":
//   - conta como gasto no mês e na categoria da compra (Painel, Relatórios,
//     Orçamento, Pode gastar hoje) -- à vista no dia da compra, parcelada uma
//     parcela por mês;
//   - NÃO tira dinheiro da conta (o saldo das contas ignora card_purchase);
//     quem tira é o pagamento da fatura (transferKind "card").
// Quem manda é a compra: criar, editar e apagar compra regrava o espelho.
//
// ensureCardModel: grupos de antes disso tinham a fatura paga como um gasto
// só ("Fatura X"). Na primeira leitura, cria os espelhos de todas as compras
// e transforma cada "Fatura X" antiga num pagamento (transferência), sem
// mexer nas divisões dele -- o "quem deve quem" continua igual.
// ============================================================================
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../../db/firestore";
import { findAccountForOwner } from "../groups/groups.repository";
import { setTransactionDoc, type NewTransactionInput } from "../transactions/transactions.repository";
import { addMonthsToDate } from "../../utils/month";
import { invalidateTransactionReads } from "../../utils/readCache";
import { toCents } from "../../utils/money";
import { findAllPurchasesByCardId, findCardsByGroupId, findStatementsByCardId, statementRef, type CardRow, type PurchaseRow } from "./cards.repository";

const transactionsCol = db.collection("transactions");
export const mirrorId = (purchaseId: string) => `cp_${purchaseId}`;
export const purchaseIdOf = (transactionId: string) => transactionId.replace(/^cp_/, "");
const CARD_MODEL_VERSION = 2;

function mirrorInput(groupId: string, card: CardRow, account: { id: string; type: "personal" | "joint"; ownerUserId: string | null }, purchase: PurchaseRow): NewTransactionInput {
  const installment = purchase.installmentsCount > 1 ? ` (${purchase.installmentNumber}/${purchase.installmentsCount})` : "";
  return {
    groupId,
    accountId: account.id,
    accountType: account.type,
    accountOwnerId: account.ownerUserId,
    categoryId: purchase.categoryId,
    payerId: purchase.buyerId,
    createdBy: purchase.buyerId,
    description: `${purchase.description}${installment}`.slice(0, 200),
    amount: Number(purchase.amount),
    transactionType: "expense",
    // Parcela N conta N-1 meses depois da compra.
    occurredAt: addMonthsToDate(purchase.purchaseDate, purchase.installmentNumber - 1),
    isPrivate: false,
    splitType: "none",
    paymentMethod: "credit",
    linkKind: "card_purchase",
    cardId: card.id,
  };
}

// Regrava os espelhos destas compras (cria ou atualiza).
export async function syncPurchaseMirrors(groupId: string, card: CardRow, purchases: PurchaseRow[]): Promise<void> {
  if (purchases.length === 0) return;
  const account = await findAccountForOwner(groupId, card.ownerUserId);
  if (!account) return;
  for (let start = 0; start < purchases.length; start += 400) {
    const batch = db.batch();
    for (const purchase of purchases.slice(start, start + 400)) {
      setTransactionDoc(batch, mirrorId(purchase.id), { ...mirrorInput(groupId, card, account, purchase) });
    }
    await batch.commit();
  }
  invalidateTransactionReads(groupId);
}

export async function deletePurchaseMirrors(groupId: string, purchaseIds: string[]): Promise<void> {
  for (let start = 0; start < purchaseIds.length; start += 400) {
    const batch = db.batch();
    purchaseIds.slice(start, start + 400).forEach((id) => batch.delete(transactionsCol.doc(mirrorId(id))));
    await batch.commit();
  }
  invalidateTransactionReads(groupId);
}

// Uma vez por grupo (e uma vez por processo, pra não ler o grupo a cada pedido).
const migrated = new Set<string>();

export async function ensureCardModel(groupId: string): Promise<void> {
  if (migrated.has(groupId)) return;
  const groupRef = db.collection("groups").doc(groupId);
  const group = await groupRef.get();
  if (!group.exists) return;
  if ((group.data()!.cardModelVersion ?? 1) >= CARD_MODEL_VERSION) {
    migrated.add(groupId);
    return;
  }
  for (const card of await findCardsByGroupId(groupId)) {
    await syncPurchaseMirrors(groupId, card, await findAllPurchasesByCardId(card.id));
    const statements = await findStatementsByCardId(card.id);
    for (const [month, statement] of statements) {
      if (!statement.isPaid || !statement.transactionId || statement.payments.length > 0) continue;
      const txRef = transactionsCol.doc(statement.transactionId);
      const tx = await txRef.get();
      if (!tx.exists) continue;
      const data = tx.data()!;
      const batch = db.batch();
      // A "Fatura X" antiga vira o pagamento: sai da conta, mas não é mais
      // gasto (as compras já contam). As divisões ficam como estavam.
      batch.update(txRef, { transferKind: "card", linkKind: "card_payment", cardId: card.id, categoryId: null, updatedAt: FieldValue.serverTimestamp() });
      batch.set(
        statementRef(card.id, month),
        {
          payments: [
            {
              id: statement.transactionId,
              amountCents: Number(data.amountCents) || toCents(0),
              paidAt: String(data.occurredAt).slice(0, 10),
              transactionId: statement.transactionId,
            },
          ],
        },
        { merge: true }
      );
      await batch.commit();
    }
  }
  await groupRef.set({ cardModelVersion: CARD_MODEL_VERSION }, { merge: true });
  invalidateTransactionReads(groupId);
  migrated.add(groupId);
}

// Pros testes: esquece o que já migrou neste processo.
export function forgetMigratedGroups(): void {
  migrated.clear();
}
