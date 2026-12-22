// Blocos do Painel no visual novo (nov/2026): números do topo, gráfico de
// entradas e saídas dos últimos meses, rosca de categorias, metas, insights
// e a faixa "Finanças do casal". Só desenham o que o Painel já calcula --
// nenhum número novo vem do servidor por aqui.
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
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

// Entradas x saídas dos últimos meses (o trend6m que o Painel já recebe).
// Entrou (verde) e Saiu (laranja): par conferido no validador de cores pra
// daltonismo, no claro e no escuro. A cor nunca é a única pista: legenda no
// topo, linha do Saiu tracejada e o quadro do mês escolhido escrito por extenso.
const FLOW_IN = "#0f9f6e";
const FLOW_OUT = "#e8590c";

export function CashflowCard({ points }: { points: { month: string; income: number; expense: number }[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const width = 560;
  const height = 210;
  const pad = { top: 16, right: 16, bottom: 28, left: 62 };
  const values = points.flatMap((point) => [point.income, point.expense]);
  const rawMax = Math.max(1, ...values);
  const step = Math.pow(10, Math.floor(Math.log10(rawMax))) / 2;
  const max = Math.ceil(rawMax / step) * step;
  const x = (i: number) => pad.left + (points.length <= 1 ? 0 : (i * (width - pad.left - pad.right)) / (points.length - 1));
  const y = (v: number) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
  const path = (key: "income" | "expense") => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(" ");
  const area = `${path("income")} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  // Sem tocar em nada, o quadro mostra o mês mais recente.
  const sel = picked ?? points.length - 1;
  const current = points[sel];
  const slot = points.length > 1 ? (width - pad.left - pad.right) / (points.length - 1) : width;
  const monthName = (month: string) => MONTH_SHORT[Number(month.slice(5, 7)) - 1];
  return (
    <section className="card" aria-label="Entradas e saídas">
      <div className="ui-card-head">
        <h2>
          <Icon name="chart" />
          Entradas e saídas
        </h2>
        <span className="ui-chart-legend">
          <span>
            <i style={{ background: FLOW_IN }} />
            Entrou
          </span>
          <span>
            <i className="is-dashed" style={{ background: FLOW_OUT }} />
            Saiu
          </span>
        </span>
      </div>
      {points.length < 2 ? (
        <p className="ui-muted">Aparece quando tiver pelo menos dois meses lançados.</p>
      ) : (
        <>
          {current && (
            <p className="ui-flow-readout" aria-live="polite">
              <strong>{monthName(current.month)}</strong>
              <span>
                <i style={{ background: FLOW_IN }} />
                Entrou <b>{formatCurrency(current.income)}</b>
              </span>
              <span>
                <i style={{ background: FLOW_OUT }} />
                Saiu <b>{formatCurrency(current.expense)}</b>
              </span>
              <span className="ui-flow-left">
                {current.income - current.expense >= 0 ? "Sobrou" : "Faltou"} <b>{formatCurrency(Math.abs(current.income - current.expense))}</b>
              </span>
            </p>
          )}
          <svg
            className="ui-chart"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="Entradas e saídas dos últimos meses"
            onMouseLeave={() => setPicked(null)}
          >
            <defs>
              <linearGradient id="cashflow-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={FLOW_IN} stopOpacity="0.16" />
                <stop offset="100%" stopColor={FLOW_IN} stopOpacity="0" />
              </linearGradient>
            </defs>
            {ticks.map((tick) => (
              <g key={tick}>
                <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
                <text x={pad.left - 8} y={y(tick) + 4} textAnchor="end">
                  {compact(tick)}
                </text>
              </g>
            ))}
            <line className="ui-flow-cross" x1={x(sel)} x2={x(sel)} y1={pad.top} y2={y(0)} />
            <path d={area} fill="url(#cashflow-fill)" />
            <path d={path("expense")} fill="none" stroke={FLOW_OUT} strokeWidth="2" strokeDasharray="6 4" strokeLinejoin="round" />
            <path d={path("income")} fill="none" stroke={FLOW_IN} strokeWidth="2" strokeLinejoin="round" />
            {points.map((p, i) => (
              <g key={p.month}>
                <circle cx={x(i)} cy={y(p.expense)} r={i === sel ? 5 : 4} fill={FLOW_OUT} stroke="var(--color-card)" strokeWidth="2" />
                <circle cx={x(i)} cy={y(p.income)} r={i === sel ? 5 : 4} fill={FLOW_IN} stroke="var(--color-card)" strokeWidth="2" />
                <text x={x(i)} y={height - 6} textAnchor="middle" className={i === sel ? "is-picked" : undefined}>
                  {monthName(p.month)}
                </text>
                {/* Área de toque bem maior que a bolinha. */}
                <rect
                  x={x(i) - slot / 2}
                  y={pad.top}
                  width={slot}
                  height={height - pad.top}
                  fill="transparent"
                  onMouseEnter={() => setPicked(i)}
                  onClick={() => setPicked(i)}
                >
                  <title>{`${monthName(p.month)}: entrou ${formatCurrency(p.income)}, saiu ${formatCurrency(p.expense)}`}</title>
                </rect>
              </g>
            ))}
          </svg>
        </>
      )}
    </section>
  );
}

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

// onPick: tocar numa fatia ou na legenda abre os gastos dela (Par). Sem ele,
// tocar só destaca a fatia (Análises).
export function CategoryDonutCard({
  rows,
  total,
  onPick,
  children,
}: {
  rows: { name: string; total: number }[];
  total: number;
  onPick?: (slice: DonutSlice) => void;
  children?: ReactNode;
}) {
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
    <section className="card" aria-label="Gastos por categoria">
      {!onPick && (
        <div className="ui-card-head">
          <h2>
            <Icon name="tag" />
            Gastos por categoria
          </h2>
        </div>
      )}
      {total <= 0 ? (
        <p className="ui-muted">Nenhum gasto neste mês ainda.</p>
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
                  <small>{formatCurrency(shown.total)}</small>
                </>
              ) : (
                <>
                  <strong>{formatCurrency(total)}</strong>
                  <small>{onPick ? "Toque para abrir" : "Total gasto"}</small>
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
                      <small>{formatCurrency(slice.total)}</small>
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
                <b>{formatCurrency(slice.total)}</b>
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

export function GoalsMiniCard({ goals, title = "Metas" }: { goals: { id: string; name: string; currentAmount: string; targetAmount: string }[]; title?: string }) {
  return (
    <section className="card" aria-label="Suas metas">
      <div className="ui-card-head">
        <h2>
          <Icon name="target" />
          {title}
        </h2>
        <Link to="/goals">Ver todas</Link>
      </div>
      {goals.length === 0 ? (
        <p className="ui-muted">
          Nenhuma meta ainda. <Link to="/goals">Criar uma meta</Link>
        </p>
      ) : (
        <ul className="ui-list">
          {goals.slice(0, 3).map((goal, i) => {
            const current = Number(goal.currentAmount);
            const target = Number(goal.targetAmount) || 1;
            const percent = Math.min(100, Math.round((current / target) * 100));
            return (
              <li key={goal.id}>
                <span className="ui-chip-icon" style={{ background: GOAL_GRADIENTS[i % GOAL_GRADIENTS.length], color: "#fff" }}>
                  <Icon name="target" />
                </span>
                <div className="ui-list-text" style={{ gap: "0.3rem" }}>
                  <span style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                    <strong>{goal.name}</strong>
                    <b>{percent}%</b>
                  </span>
                  <small>
                    {formatCurrency(current)} de {formatCurrency(target)}
                  </small>
                  <span className="ui-bar">
                    <i style={{ width: `${percent}%` }} />
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export const GOAL_GRADIENTS = [
  "linear-gradient(135deg,#38bdf8,#2563eb)",
  "linear-gradient(135deg,#a78bfa,#7c3aed)",
  "linear-gradient(135deg,#34d399,#059669)",
  "linear-gradient(135deg,#fbbf24,#ea580c)",
];

export interface Insight {
  tone: "good" | "bad" | "warn" | "violet";
  icon: IconName;
  title: string;
  detail?: string;
}

export function InsightsCard({ insights }: { insights: Insight[] }) {
  return (
    <section className="card" aria-label="Insights">
      <div className="ui-card-head">
        <h2>
          <Icon name="spark" />
          Insights do mês
        </h2>
      </div>
      {insights.length === 0 ? (
        <p className="ui-muted">Lance alguns gastos e eu conto o que mudou no seu mês.</p>
      ) : (
        <ul className="ui-list">
          {insights.slice(0, 3).map((insight) => (
            <li key={insight.title} className="ui-insight">
              <span className={`ui-chip-icon is-${insight.tone}`}>
                <Icon name={insight.icon} />
              </span>
              <div className="ui-list-text">
                <strong style={{ whiteSpace: "normal" }}>{insight.title}</strong>
                {insight.detail && <small>{insight.detail}</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CoupleBand({ shared, payers }: { shared: number; payers: { id: string; displayName: string; total: number }[] }) {
  return (
    <section className="card ui-couple" aria-label="Finanças do casal">
      <div>
        <h2>Finanças do grupo</h2>
        <p className="ui-muted" style={{ margin: 0 }}>
          O que saiu da conta conjunta neste mês e quanto cada um pagou.
        </p>
      </div>
      <div className="ui-couple-stats">
        <div>
          <small>Gastos compartilhados</small>
          <strong>{formatCurrency(shared)}</strong>
        </div>
        {payers.slice(0, 2).map((payer) => (
          <div key={payer.id}>
            <small>Pago por {payer.displayName}</small>
            <strong>{formatCurrency(payer.total)}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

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
