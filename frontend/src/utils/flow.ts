// Fundo pastel das linhas de lançamento: verdinho suave na entrada, rosado
// suave na saída. Transferência entre contas/metas fica sem cor (não é
// entrada nem gasto de verdade).
export function flowClass(tx: { transactionType: string; transferKind?: string | null }): string {
  if (tx.transferKind) return "";
  return tx.transactionType === "income" ? " is-flow-in" : " is-flow-out";
}
