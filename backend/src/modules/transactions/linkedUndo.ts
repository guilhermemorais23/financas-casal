// Excluir pelo extrato um lançamento que outra tela criou, desfazendo na
// origem -- assim nada fica desencontrado:
//   - parcela de dívida paga -> a parcela volta a ficar em aberto;
//   - pagamento de fatura    -> a fatura volta a ficar aberta.
// Os dois "desmarcar" já apagam o próprio lançamento. Reembolso e lista de
// compras continuam bloqueados (LinkedTransactionError com onde desfazer).
// Fica fora do transactions.service porque usa dívidas e cartões, que já
// dependem dele (evita import circular).
import { findCardsByGroupId, findStatementsByCardId } from "../cards/cards.repository";
import { removePurchase, removeStatementPayment } from "../cards/cards.service";
import { findTransactionById } from "./transactions.repository";
import { findDebtsByGroupId, findInstallmentsByDebtIds } from "../debts/debts.repository";
import { setInstallmentPaidForUser } from "../debts/debts.service";
import { requireGroupId } from "../groups/groups.service";
import { deleteTransactionForUser, deleteTransactionsForUser, LinkedTransactionError } from "./transactions.service";

// Também: compra no crédito -> apaga a compra do cartão; pagamento de fatura
// -> tira aquele pagamento (o dinheiro volta pra conta).
type UndoableKind = "debt_installment" | "card_statement" | "card_purchase" | "card_payment";

function isUndoable(kind: string): kind is UndoableKind {
  return kind === "debt_installment" || kind === "card_statement" || kind === "card_purchase" || kind === "card_payment";
}

// Devolve true se achou a origem e desfez.
async function undoAtSource(userId: string, transactionId: string, kind: UndoableKind): Promise<boolean> {
  const groupId = await requireGroupId(userId);
  if (kind === "debt_installment") {
    const debts = await findDebtsByGroupId(groupId);
    const installments = debts.length > 0 ? await findInstallmentsByDebtIds(debts.map((debt) => debt.id)) : [];
    const installment = installments.find((row) => row.transactionId === transactionId);
    if (!installment) return false;
    await setInstallmentPaidForUser(userId, installment.debtId, installment.id, false);
    return true;
  }
  if (kind === "card_purchase") {
    const tx = await findTransactionById(transactionId);
    if (!tx?.cardId || !transactionId.startsWith("cp_")) return false;
    await removePurchase(userId, tx.cardId, transactionId.slice(3));
    return true;
  }
  for (const card of await findCardsByGroupId(groupId)) {
    const statements = await findStatementsByCardId(card.id);
    for (const [month, statement] of statements) {
      const payment = statement.payments.find((p) => p.transactionId === transactionId);
      if (payment) {
        await removeStatementPayment(userId, card.id, month, payment.id);
        return true;
      }
    }
  }
  return false;
}

export async function deleteTransactionUndoingLinked(userId: string, transactionId: string): Promise<void> {
  try {
    await deleteTransactionForUser(userId, transactionId);
  } catch (err) {
    if (err instanceof LinkedTransactionError && isUndoable(err.kind) && (await undoAtSource(userId, transactionId, err.kind))) {
      return;
    }
    throw err;
  }
}

export async function deleteTransactionsUndoingLinked(userId: string, transactionIds: string[]) {
  const result = await deleteTransactionsForUser(userId, transactionIds);
  const skipped: typeof result.skipped = [];
  let deleted = result.deleted;
  // Em sequência: duas parcelas da mesma dívida não disputam a mesma leitura.
  for (const row of result.skipped) {
    if (isUndoable(row.reason) && (await undoAtSource(userId, row.id, row.reason))) {
      deleted += 1;
    } else {
      skipped.push(row);
    }
  }
  return { deleted, skipped };
}
