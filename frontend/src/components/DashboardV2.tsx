// Blocos do Painel no visual novo (nov/2026): números do topo, gráfico de
// entradas e saídas dos últimos meses, rosca de categorias, metas, insights
// e a faixa "Finanças do casal". Só desenham o que o Painel já calcula --
// nenhum número novo vem do servidor por aqui.
import type { ReactNode } from "react";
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
export function CashflowCard({ points }: { points: { month: string; income: number; expense: number }[] }) {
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
  const last = points[points.length - 1];
  return (
    <section className="card" aria-label="Entradas e saídas">
      <div className="ui-card-head">
        <h2>
          <Icon name="chart" />
          Entradas e saídas
        </h2>
        <span className="ui-chart-legend">
          <span>
            <i style={{ background: "#2563eb" }} />
            Entrou
          </span>
          <span>
            <i style={{ background: "#93b4ff" }} />
            Saiu
          </span>
        </span>
      </div>
      {points.length < 2 ? (
        <p className="ui-muted">Aparece quando tiver pelo menos dois meses lançados.</p>
      ) : (
        <svg className="ui-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Entradas e saídas dos últimos meses">
          <defs>
            <linearGradient id="cashflow-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#2563eb" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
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
          <path d={area} fill="url(#cashflow-fill)" />
          <path d={path("expense")} fill="none" stroke="#93b4ff" strokeWidth="2.5" strokeLinejoin="round" />
          <path d={path("income")} fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinejoin="round" />
          {points.map((p, i) => (
            <g key={p.month}>
              <circle cx={x(i)} cy={y(p.income)} r="3.5" fill="#2563eb" />
              <circle cx={x(i)} cy={y(p.expense)} r="3.5" fill="#93b4ff" />
              <text x={x(i)} y={height - 6} textAnchor="middle">
                {MONTH_SHORT[Number(p.month.slice(5, 7)) - 1]}
              </text>
            </g>
          ))}
          {last && (
            <g>
              <rect x={x(points.length - 1) - 78} y={y(last.income) - 30} width="76" height="20" rx="6" fill="#1e3a8a" />
              <text x={x(points.length - 1) - 40} y={y(last.income) - 16} textAnchor="middle" style={{ fill: "#fff", fontWeight: 700 }}>
                {compact(last.income)}
              </text>
            </g>
          )}
        </svg>
      )}
    </section>
  );
}

// Rosca das categorias do mês.
export function CategoryDonutCard({ rows, total }: { rows: { name: string; total: number }[]; total: number }) {
  const top = rows.slice(0, 5);
  const rest = rows.slice(5).reduce((sum, row) => sum + row.total, 0);
  const slices = rest > 0 ? [...top, { name: "Outros", total: rest }] : top;
  const r = 60;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  return (
    <section className="card" aria-label="Gastos por categoria">
      <div className="ui-card-head">
        <h2>
          <Icon name="tag" />
          Gastos por categoria
        </h2>
      </div>
      {total <= 0 ? (
        <p className="ui-muted">Nenhum gasto neste mês ainda.</p>
      ) : (
        <div className="ui-donut-wrap">
          <div className="ui-donut">
            <svg viewBox="0 0 160 160" aria-hidden="true">
              <circle cx="80" cy="80" r={r} fill="none" stroke="var(--tan-track)" strokeWidth="22" />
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
                    strokeWidth="22"
                    strokeDasharray={`${Math.max(0, length - 2)} ${circumference}`}
                    strokeDashoffset={-offset}
                  />
                );
                offset += length;
                return circle;
              })}
            </svg>
            <div className="ui-donut-center">
              <strong>{formatCurrency(total)}</strong>
              <small>Total gasto</small>
            </div>
          </div>
          <ul className="ui-legend">
            {slices.map((slice, i) => (
              <li key={slice.name + i}>
                <i style={{ background: CATEGORY_COLORS[i % CATEGORY_COLORS.length] }} />
                <span>{slice.name}</span>
                <small>{Math.round((slice.total / total) * 100)}%</small>
                <b>{formatCurrency(slice.total)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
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
