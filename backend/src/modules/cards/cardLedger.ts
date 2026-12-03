// ============================================================================
// A CONTA DE CADA FATURA (sem ler nem gravar nada -- só calcula)
// ============================================================================
// Para cada mês de fatura de um cartão:
//   compras do mês + resto trazido da fatura anterior = total
//   total - pagamentos = falta pagar
// Pagou só uma parte e a fatura venceu: o que faltou vai pra fatura do mês
// seguinte ("Saldo da fatura anterior"), igual o banco faz -- e a fatura
// antiga fica como "levada pra próxima". Fatura que venceu sem NENHUM
// pagamento continua só "vencida" (não leva nada sozinha: quem nunca usou o
// Pagar não ganha uma bola de neve de faturas antigas).
// ============================================================================
import type { PurchaseRow, StatementPayment, StatementRow } from "./cards.repository";
import { addMonths } from "../../utils/month";
import { toCents } from "../../utils/money";

export type StatementStatus = "empty" | "open" | "partial" | "paid" | "carried";

export interface MonthLedger {
  month: string;
  dueDate: string;
  purchasesCents: number;
  // Resto não pago que veio da fatura anterior.
  carryInCents: number;
  totalCents: number;
  paidCents: number;
  // O que ainda falta nesta fatura (0 quando paga ou levada pra próxima).
  openCents: number;
  // Quanto saiu desta fatura pra próxima.
  carriedOutCents: number;
  status: StatementStatus;
  payments: StatementPayment[];
}

export function buildLedger(
  purchases: PurchaseRow[],
  statements: Map<string, StatementRow>,
  dueDateOf: (month: string) => string,
  today: string
): Map<string, MonthLedger> {
  const purchasesByMonth = new Map<string, number>();
  for (const purchase of purchases) {
    purchasesByMonth.set(purchase.statementMonth, (purchasesByMonth.get(purchase.statementMonth) ?? 0) + toCents(Number(purchase.amount)));
  }
  const months = new Set<string>([...purchasesByMonth.keys(), ...statements.keys()]);
  const ledger = new Map<string, MonthLedger>();
  const pendingCarry = new Map<string, number>();

  // Em ordem; um resto levado pode criar o mês seguinte (que talvez não
  // tenha compra nenhuma).
  const queue = [...months].sort();
  for (let i = 0; i < queue.length; i++) {
    const month = queue[i];
    if (ledger.has(month)) continue;
    const statement = statements.get(month);
    const purchasesCents = purchasesByMonth.get(month) ?? 0;
    const carryInCents = pendingCarry.get(month) ?? 0;
    const totalCents = purchasesCents + carryInCents;
    const payments = statement?.payments ?? [];
    // Fatura paga do jeito antigo (antes dos pagamentos em partes): paga inteira.
    const paidCents =
      payments.length > 0 ? payments.reduce((sum, payment) => sum + payment.amountCents, 0) : statement?.isPaid ? totalCents : 0;
    const remaining = Math.max(0, totalCents - paidCents);
    const dueDate = dueDateOf(month);

    let status: StatementStatus;
    let carriedOutCents = 0;
    if (totalCents === 0 && paidCents === 0) status = "empty";
    else if (remaining === 0) status = "paid";
    else if (paidCents > 0 && dueDate < today) {
      status = "carried";
      carriedOutCents = remaining;
      const next = addMonths(month, 1);
      pendingCarry.set(next, (pendingCarry.get(next) ?? 0) + remaining);
      if (!months.has(next)) {
        months.add(next);
        // Entra na fila em ordem (o próximo mês vem logo depois deste).
        queue.splice(i + 1, 0, next);
      }
    } else status = paidCents > 0 ? "partial" : "open";

    ledger.set(month, {
      month,
      dueDate,
      purchasesCents,
      carryInCents,
      totalCents,
      paidCents,
      openCents: status === "open" || status === "partial" ? remaining : 0,
      carriedOutCents,
      status,
      payments,
    });
  }
  return ledger;
}

// "Paga" pra quem só pergunta sim/não (lembretes, compras retroativas).
export function isSettled(entry: MonthLedger | undefined): boolean {
  return entry?.status === "paid" || entry?.status === "carried";
}
