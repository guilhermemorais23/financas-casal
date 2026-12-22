// Blocos de números e gráficos usados no Painel, no Par, em Orçamento e em
// Análises: cartões de número, rosca de categorias e barras por mês. Só
// desenham o que a tela já calculou.
import { useState, type ReactNode } from "react";
import { useMoney } from "../hooks/useMoney";
import { formatCurrency } from "../utils/format";
import { Icon, type IconName } from "./Icon";

const MONTH_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
export const CATEGORY_COLORS = ["#2563eb", "#22c55e", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6", "#ec4899", "#94a3b8"];

export function Delta({ value, goodWhenUp = true, suffix }: { value: number | null; goodWhenUp?: boolean; suffix?: string }) {
  if (value === null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10) / 10;
  const good = rounded === 0 ? null : goodWhenUp ? rounded > 0 : rounded < 0;
  return (
    <span className={`ui-delta ${good === null ? "is-flat" : good ? "is-good" : "is-bad"}`}>
      {rounded > 0 ? "↗" : rounded < 0 ? "↘" : "→"} {rounded > 0 ? "+" : ""}
      {String(rounded).replace(".", ",")}%{suffix ? ` ${suffix}` : ""}
    </span>
  );
}

export function Kpi({
  icon,
  tone,
  label,
  value,
  children,
}: {
  icon: IconName;
  tone?: "good" | "bad" | "warn" | "violet";
  label: string;
  value: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="ui-kpi">
      <span className={`ui-chip-icon${tone ? ` is-${tone}` : ""}`}>
        <Icon name={icon} />
      </span>
      <div className="ui-kpi-text">
        <span className="ui-kpi-label">{label}</span>
        <span className="ui-kpi-value">{value}</span>
        {children}
      </div>
    </div>
  );
}

const compact = (value: number) =>
  Math.abs(value) >= 1000 ? `R$ ${(value / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : `R$ ${Math.round(value)}`;

// Texto escuro ou claro em cima da fatia, pelo que dá mais contraste.
function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.35 ? "#0f172a" : "#ffffff";
}

const pct = (part: number, total: number) => {
  const value = (part / total) * 100;
  return value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`;
};

export interface DonutSlice {
  name: string;
  total: number;
  color: string;
  // As categorias que estão na fatia (várias, no "Outros").
  names: string[];
}

// onPick: tocar numa fatia ou na legenda abre os gastos dela (Painel e Par). Sem
// ele, tocar só destaca a fatia (Análises). bare: sem o quadro nem o título em
// volta, pra ficar dentro de outro card.
export function CategoryDonutCard({
  rows,
  total,
  onPick,
  bare = false,
  label = "Gastos por categoria",
  centerLabel = "Total gasto",
  emptyText = "Nenhum gasto neste mês ainda.",
  children,
}: {
  rows: { name: string; total: number }[];
  total: number;
  onPick?: (slice: DonutSlice) => void;
  bare?: boolean;
  label?: string;
  centerLabel?: string;
  emptyText?: string;
  children?: ReactNode;
}) {
  const money = useMoney();
  const [active, setActive] = useState<number | null>(null);
  const top = rows.slice(0, 5);
  const rest = rows.slice(5).reduce((sum, row) => sum + row.total, 0);
  const slices = rest > 0 ? [...top, { name: "Outros", total: rest }] : top;
  const r = 60;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  let angle = -Math.PI / 2;
  // Porcentagem em cima da própria fatia (só nas que têm espaço: 8% ou mais).
  const labels = slices.map((slice, i) => {
    const share = slice.total / total;
    const mid = angle + share * Math.PI;
    angle += share * 2 * Math.PI;
    return share >= 0.08 ? { i, x: 80 + r * Math.cos(mid), y: 80 + r * Math.sin(mid), text: pct(slice.total, total) } : null;
  });
  const shown = active !== null ? slices[active] : null;
  function pick(i: number) {
    if (!onPick) {
      setActive(active === i ? null : i);
      return;
    }
    const names = i < top.length ? [top[i].name] : rows.slice(5).map((row) => row.name);
    onPick({ ...slices[i], color: CATEGORY_COLORS[i % CATEGORY_COLORS.length], names });
  }
  return (
    <section className={bare ? undefined : "card"} aria-label={label}>
      {!onPick && !bare && (
        <div className="ui-card-head">
          <h2>
            <Icon name="tag" />
            Gastos por categoria
          </h2>
        </div>
      )}
      {total <= 0 ? (
        <p className="ui-muted">{emptyText}</p>
      ) : (
        <div className="ui-donut-wrap" onMouseLeave={() => setActive(null)}>
          <div className="ui-donut">
            <svg viewBox="0 0 160 160" aria-hidden="true">
              <circle cx="80" cy="80" r={r} fill="none" stroke="var(--tan-track)" strokeWidth="20" />
              {slices.map((slice, i) => {
                const length = (slice.total / total) * circumference;
                const circle = (
                  <circle
                    key={slice.name + i}
                    cx="80"
                    cy="80"
                    r={r}
                    fill="none"
                    stroke={CATEGORY_COLORS[i % CATEGORY_COLORS.length]}
                    strokeWidth={active === i ? 24 : 20}
                    strokeDasharray={`${Math.max(0, length - (slices.length > 1 ? 2 : 0))} ${circumference}`}
                    strokeDashoffset={-offset}
                    opacity={active !== null && active !== i ? 0.45 : 1}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(i)}
                    style={{ cursor: "pointer" }}
                  />
                );
                offset += length;
                return circle;
              })}
            </svg>
            <svg className="ui-donut-labels" viewBox="0 0 160 160" aria-hidden="true">
              {labels.map(
                (label) =>
                  label && (
                    <text key={label.i} x={label.x} y={label.y + 3} textAnchor="middle" fill={inkOn(CATEGORY_COLORS[label.i % CATEGORY_COLORS.length])}>
                      {label.text}
                    </text>
                  )
              )}
            </svg>
            <div className="ui-donut-center">
              {shown ? (
                <>
                  <strong>{pct(shown.total, total)}</strong>
                  <small>{shown.name}</small>
                  <small>{money(shown.total)}</small>
                </>
              ) : (
                <>
                  <strong>{money(total)}</strong>
                  <small>{onPick ? "Toque para abrir" : centerLabel}</small>
                </>
              )}
            </div>
          </div>
          {onPick ? (
            <ul className="ui-cats">
              {slices.map((slice, i) => (
                <li key={slice.name + i}>
                  <button type="button" onClick={() => pick(i)}>
                    <i style={{ background: CATEGORY_COLORS[i % CATEGORY_COLORS.length] }} />
                    <span>
                      <strong>{slice.name}</strong>
                      <small>{money(slice.total)}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
          <ul className="ui-legend">
            {slices.map((slice, i) => (
              <li
                key={slice.name + i}
                className={active === i ? "is-active" : undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => setActive(active === i ? null : i)}
              >
                <i style={{ background: CATEGORY_COLORS[i % CATEGORY_COLORS.length] }} />
                <span title={slice.name}>{slice.name}</span>
                <small>{pct(slice.total, total)}</small>
                <b>{money(slice.total)}</b>
              </li>
            ))}
          </ul>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

export const GOAL_GRADIENTS = [
  "linear-gradient(135deg,#38bdf8,#2563eb)",
  "linear-gradient(135deg,#a78bfa,#7c3aed)",
  "linear-gradient(135deg,#34d399,#059669)",
  "linear-gradient(135deg,#fbbf24,#ea580c)",
];

// Barras de entradas x saídas por mês (Análises).
export function IncomeExpenseBars({ points, highlight }: { points: { month: string; income: number; expense: number }[]; highlight?: string }) {
  const width = 560;
  const height = 220;
  const pad = { top: 12, right: 8, bottom: 26, left: 62 };
  const rawMax = Math.max(1, ...points.flatMap((p) => [p.income, p.expense]));
  const step = Math.pow(10, Math.floor(Math.log10(rawMax))) / 2;
  const max = Math.ceil(rawMax / step) * step;
  const slot = (width - pad.left - pad.right) / Math.max(1, points.length);
  const barW = Math.min(26, slot / 3);
  const y = (v: number) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return (
    <section className="card" aria-label="Receitas x despesas">
      <div className="ui-card-head">
        <h2>
          <Icon name="chart" />
          Receitas x despesas
        </h2>
        <span className="ui-chart-legend">
          <span>
            <i style={{ background: "#22c55e" }} />
            Receitas
          </span>
          <span>
            <i style={{ background: "#ef4444" }} />
            Despesas
          </span>
        </span>
      </div>
      {points.length === 0 ? (
        <p className="ui-muted">Sem lançamentos neste ano ainda.</p>
      ) : (
        <svg className="ui-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Receitas e despesas por mês">
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
              <text x={pad.left - 8} y={y(tick) + 4} textAnchor="end">
                {compact(tick)}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const cx = pad.left + slot * i + slot / 2;
            return (
              <g key={p.month}>
                {p.month === highlight && (
                  <rect x={cx - slot / 2 + 3} y={pad.top} width={slot - 6} height={height - pad.top - pad.bottom} rx="8" fill="var(--coffee-100)" />
                )}
                <rect x={cx - barW - 2} y={y(p.income)} width={barW} height={y(0) - y(p.income)} rx="5" fill="#22c55e" />
                <rect x={cx + 2} y={y(p.expense)} width={barW} height={y(0) - y(p.expense)} rx="5" fill="#ef4444" />
                <text x={cx} y={height - 6} textAnchor="middle" style={p.month === highlight ? { fontWeight: 700, fill: "var(--color-text)" } : undefined}>
                  {MONTH_SHORT[Number(p.month.slice(5, 7)) - 1]}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </section>
  );
}

export function PeopleSpendCard({ people }: { people: { id: string; name: string; total: number }[] }) {
  const total = people.reduce((sum, p) => sum + p.total, 0);
  const colors = ["#2563eb", "#8b5cf6", "#14b8a6", "#f59e0b"];
  return (
    <section className="card" aria-label="Gastos por pessoa">
      <div className="ui-card-head">
        <h2>
          <Icon name="users" />
          Gastos por pessoa
        </h2>
      </div>
      {total <= 0 ? (
        <p className="ui-muted">Nenhum gasto neste mês.</p>
      ) : (
        <>
          <div className="ui-stackbar" aria-hidden="true">
            {people.map((p, i) => (
              <i key={p.id} style={{ width: `${(p.total / total) * 100}%`, background: colors[i % colors.length] }} />
            ))}
          </div>
          <ul className="ui-list" style={{ marginTop: "0.75rem" }}>
            {people.map((p, i) => (
              <li key={p.id}>
                <span className="ui-avatar" style={{ background: colors[i % colors.length] }}>
                  {p.name.slice(0, 2).toUpperCase()}
                </span>
                <div className="ui-list-text">
                  <strong>{p.name}</strong>
                </div>
                <span className="ui-list-amount">{formatCurrency(p.total)}</span>
                <small className="ui-muted" style={{ width: "3.2rem", textAlign: "right" }}>
                  {Math.round((p.total / total) * 100)}%
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
