// Blocos do Par no desenho do Painel: o topo com o saldo da conta de vocês e
// as metas. Contas a vencer ficam em Contas e os meses anteriores em
// Análises, pra não repetir a mesma informação em três telas.
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useModules } from "../hooks/useModules";
import { currentMonthParam, formatCurrency, monthLongName } from "../utils/format";
import { ArcHero } from "./ArcHero";
import { Icon } from "./Icon";

interface YearSummary {
  months: { month: string; income: string; expense: string }[];
}

interface Goal {
  id: string;
  name: string;
  currentAmount: string;
  targetAmount: string;
  achievedAt?: string | null;
}

// Saldo de hoje e o que entrou e saiu da conta de vocês neste mês. O acerto
// entre os dois vem como children, na linha branca.
export function ParHero({ jointBalance, children }: { jointBalance: number; children?: ReactNode }) {
  const { token } = useAuth();
  const month = currentMonthParam();
  const [flow, setFlow] = useState<{ income: number; expense: number } | null>(null);

  useEffect(() => {
    apiRequest<YearSummary>(`/transactions/summary/year?year=${month.slice(0, 4)}&scope=joint`, { token })
      .then((result) => {
        const now = result.months.find((point) => point.month === month);
        setFlow({ income: Number(now?.income ?? 0), expense: Number(now?.expense ?? 0) });
      })
      .catch(() => setFlow(null));
  }, [token, month]);

  const left = flow ? flow.income - flow.expense : 0;
  const share = flow && flow.income > 0 ? left / flow.income : 0;
  const monthName = monthLongName(month).toLowerCase();
  const note = !flow
    ? "O que tem hoje na conta conjunta"
    : flow.income <= 0
      ? `Nada entrou em ${monthName}`
      : left < 0
        ? `Saiu ${formatCurrency(-left)} a mais do que entrou`
        : `Sobrou ${Math.round(share * 100)}% do que entrou no mês`;

  return (
    <ArcHero
      title="Saldo da conta de vocês"
      value={jointBalance}
      note={note}
      share={share}
      figures={
        flow
          ? [
              { label: `Entrou em ${monthName}`, value: flow.income },
              { label: "Saiu", value: flow.expense },
            ]
          : []
      }
    >
      {children}
    </ArcHero>
  );
}

const RING = 2 * Math.PI * 40;

export function ParGoals() {
  const { token } = useAuth();
  const moduleOn = useModules();
  const isOn = moduleOn("goals");
  const [goals, setGoals] = useState<Goal[]>([]);

  useEffect(() => {
    if (!isOn) return;
    apiRequest<Goal[]>("/goals", { token })
      .then((rows) => setGoals(rows.filter((goal) => !goal.achievedAt)))
      .catch(() => setGoals([]));
  }, [token, isOn]);

  if (!isOn || goals.length === 0) return null;
  return (
    <section className="ui-sec" aria-label="Metas">
      <div className="ui-sec-head">
        <h2>Metas</h2>
        <Link to="/goals">Ver todas</Link>
      </div>
      <div className="card ui-rings">
        {goals.slice(0, 2).map((goal, index) => {
          const current = Number(goal.currentAmount);
          const target = Number(goal.targetAmount) || 1;
          const share = Math.max(0, Math.min(1, current / target));
          return (
            <Link key={goal.id} to="/goals" className="ui-ring">
              <span className="ui-ring-art" style={{ color: index === 0 ? "var(--person-1)" : "var(--person-2)" }}>
                <svg viewBox="0 0 92 92" aria-hidden="true">
                  <circle cx="46" cy="46" r="40" className="is-track" />
                  {share > 0 && (
                    <circle cx="46" cy="46" r="40" strokeDasharray={`${share * RING} ${RING}`} transform="rotate(-90 46 46)" />
                  )}
                </svg>
                <Icon name="target" />
              </span>
              <strong>
                {goal.name}, {Math.round(share * 100)}%
              </strong>
              <small>Faltam {formatCurrency(Math.max(0, target - current))}</small>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
