import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useMoney } from "../hooks/useMoney";
import { monthLongName } from "../utils/format";
import { bankName } from "../utils/bankName";
import { paymentMethodLabel, type PaymentMethod } from "../utils/paymentMethod";
import type { DonutSlice } from "./DashboardV2";
import { Sheet } from "./Sheet";

interface SpendRow {
  id: string;
  description: string;
  amount: string;
  transactionType: "expense" | "income";
  occurredAt: string;
  categoryName: string | null;
  accountType: "personal" | "joint";
  paymentMethod: PaymentMethod | null;
  payerId: string;
  securedCardId?: string | null;
  loanId?: string | null;
  transferKind?: string | null;
}

const NO_CATEGORY = "Sem categoria";
const sum = (rows: SpendRow[]) => rows.reduce((total, row) => total + Number(row.amount), 0);

// Tocou numa categoria do Painel: os gastos dela no mês, separados pela forma
// de pagamento, com o dia e o valor de cada um.
export function CategorySheet({
  slice,
  share,
  month,
  payerName,
  onOrganize,
  onClose,
}: {
  slice: DonutSlice;
  // Quanto essa categoria é dos gastos do mês, de 0 a 1.
  share: number;
  month: string;
  payerName: (userId: string) => string;
  onOrganize: () => void;
  onClose: () => void;
}) {
  const { token } = useAuth();
  const money = useMoney();
  const [rows, setRows] = useState<SpendRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<SpendRow[]>(`/transactions?month=${month}&limit=500`, { token })
      .then((all) => {
        if (!active) return;
        setRows(
          all.filter(
            (row) =>
              row.transactionType === "expense" &&
              !row.transferKind &&
              !row.securedCardId &&
              !row.loanId &&
              slice.names.includes(row.categoryName ?? NO_CATEGORY)
          )
        );
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [token, month, slice]);

  const groups = new Map<string, SpendRow[]>();
  for (const row of rows ?? []) {
    const label = paymentMethodLabel(row.paymentMethod) ?? "Sem forma de pagamento";
    groups.set(label, [...(groups.get(label) ?? []), row]);
  }

  return (
    <Sheet onClose={onClose} labelledBy="category-title">
      <div className="ui-detail">
        <h2 id="category-title">{slice.name}</h2>
        <strong className="ui-detail-value">{money(slice.total)}</strong>
        <p className="ui-muted">
          {Math.round(share * 100)}% dos gastos de {monthLongName(month).toLowerCase()}
        </p>
        {slice.names.includes(NO_CATEGORY) && (
          <button type="button" className="btn btn-primary" onClick={onOrganize}>
            Escolher as categorias
          </button>
        )}
        {failed ? (
          <p className="alert" role="alert">
            Não deu pra carregar os gastos. Feche e toque de novo.
          </p>
        ) : !rows ? (
          <p className="ui-muted">Carregando...</p>
        ) : (
          [...groups]
            .sort((a, b) => sum(b[1]) - sum(a[1]))
            .map(([label, items]) => (
              <section key={label} className="painel-spends" aria-label={label}>
                <h3>
                  <span>{label}</span>
                  <b>{money(sum(items))}</b>
                </h3>
                <ul>
                  {items.map((row) => (
                    <li key={row.id}>
                      <span className="painel-day" aria-label={`Dia ${Number(row.occurredAt.slice(8, 10))}`}>
                        {Number(row.occurredAt.slice(8, 10))}
                      </span>
                      <span className="ui-row-text">
                        <strong>{bankName(row.description)}</strong>
                        {row.accountType === "joint" && <small>Nossa Conta, {payerName(row.payerId)} pagou</small>}
                      </span>
                      <b>{money(Number(row.amount))}</b>
                    </li>
                  ))}
                </ul>
              </section>
            ))
        )}
      </div>
    </Sheet>
  );
}
