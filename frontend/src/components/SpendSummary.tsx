import { useState } from "react";
import { Link } from "react-router-dom";
import { useMoney } from "../hooks/useMoney";
import type { DonutSlice } from "./DashboardV2";
import { percentText } from "./CardUsage";

const TOP = 3;
const BAR_COLOR = "#2563eb";

// "Seus gastos" no celular: o total, quanto do orçamento já foi e as maiores
// categorias. Tocar numa categoria abre os gastos dela.
export function SpendSummary({
  rows,
  total,
  budget,
  onPick,
}: {
  rows: { name: string; total: number }[];
  total: number;
  // null: mês passado, sem a linha do orçamento.
  budget: { cap: number | null; spent: number } | null;
  onPick: (slice: DonutSlice) => void;
}) {
  const money = useMoney();
  const [showAll, setShowAll] = useState(false);
  const cap = budget?.cap ?? null;
  const spent = budget?.spent ?? 0;
  const percent = cap ? Math.round((spent / cap) * 100) : 0;
  return (
    <>
      <p className="gastos-total">
        <strong>{money(total)}</strong>
        {cap ? (
          <b className={percent >= 100 ? "is-bad" : percent >= 80 ? "is-warn" : undefined}>{percent}% do orçamento</b>
        ) : (
          budget && <Link to="/orcamento">Definir teto</Link>
        )}
      </p>
      {cap && (
        <div className="gastos-teto">
          <span className={`ui-bar${percent >= 100 ? " is-bad" : percent >= 80 ? " is-warn" : ""}`} aria-hidden="true">
            <i style={{ width: `${Math.min(100, percent)}%` }} />
          </span>
          <small>{spent > cap ? `${money(spent - cap)} acima do limite do mês` : `Faltam ${money(cap - spent)} para chegar no limite do mês`}</small>
        </div>
      )}
      {total <= 0 || rows.length === 0 ? (
        <p className="ui-muted">Nenhum gasto neste mês ainda.</p>
      ) : (
        <ul className="gastos-categorias">
          {rows.slice(0, showAll ? undefined : TOP).map((row) => {
            const share = (row.total / total) * 100;
            return (
              <li key={row.name}>
                <button type="button" onClick={() => onPick({ ...row, color: BAR_COLOR, names: [row.name] })}>
                  <strong>{row.name}</strong>
                  <small>{percentText(share)}</small>
                  <b>{money(row.total)}</b>
                  <span className="ui-bar" aria-hidden="true">
                    <i style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {total > 0 && rows.length > TOP && (
        <button type="button" className="ui-more" aria-expanded={showAll} onClick={() => setShowAll((open) => !open)}>
          {showAll ? "Mostrar só as maiores" : `Ver as ${rows.length} categorias`}
        </button>
      )}
    </>
  );
}
