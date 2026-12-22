import { useState } from "react";
import { useMoney } from "../hooks/useMoney";
import { monthLongName } from "../utils/format";

// Entrou e saiu por mês, em barras (6 meses no Painel, o ano em Análises). Os
// números são do mês tocado, com a mesma conta do topo do Painel (entrou menos saiu = sobrou).
export function MonthBars({ points, initial = null }: { points: { month: string; income: number; net: number }[]; initial?: string | null }) {
  const money = useMoney();
  const [picked, setPicked] = useState<string | null>(initial);
  if (points.length === 0) return <p className="ui-muted">Sem lançamentos nos últimos meses.</p>;
  const months = points.map((point) => ({ ...point, out: Math.max(0, point.income - point.net) }));
  const current = months.find((point) => point.month === picked) ?? months[months.length - 1];
  const max = Math.max(1, ...months.flatMap((point) => [point.income, point.out]));
  return (
    <div className="painel-months">
      <dl aria-live="polite">
        <div>
          <dt>
            <i className="is-in" /> Entrou
          </dt>
          <dd>{money(current.income)}</dd>
        </div>
        <div>
          <dt>
            <i className="is-out" /> Saiu
          </dt>
          <dd>{money(current.out)}</dd>
        </div>
        <div>
          <dt>{current.net < 0 ? "Faltou" : "Sobrou"}</dt>
          <dd>{money(Math.abs(current.net))}</dd>
        </div>
      </dl>
      <div className={`painel-months-bars${months.length > 8 ? " is-year" : ""}`}>
        {months.map((point) => (
          <button
            key={point.month}
            type="button"
            aria-pressed={point.month === current.month}
            aria-label={monthLongName(point.month)}
            onClick={() => setPicked(point.month)}
          >
            <span aria-hidden="true">
              <i className="is-in" style={{ height: `${(point.income / max) * 100}%` }} />
              <i className="is-out" style={{ height: `${(point.out / max) * 100}%` }} />
            </span>
            {monthLongName(point.month).slice(0, 3)}
          </button>
        ))}
      </div>
    </div>
  );
}
