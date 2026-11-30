// Topo do Par no visual novo: o saldo da conta conjunta, o que entrou e saiu
// dela no mês, a evolução dos últimos meses, as categorias, as contas que vão
// vencer e as metas. Tudo é da conta de vocês (scope=joint); o pessoal de
// cada um continua fora daqui.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useModules } from "../hooks/useModules";
import { currentMonthParam, formatCurrency, monthLongName, previousMonthParam } from "../utils/format";
import { CategoryDonutCard, Delta, GoalsMiniCard, IncomeExpenseBars, Kpi } from "./DashboardV2";
import { Icon, type IconName } from "./Icon";

interface YearSummary {
  months: { month: string; income: string; expense: string }[];
}

interface BillItem {
  id: string;
  kind: "card" | "debt" | "recurring";
  title: string;
  amount: number;
  daysUntil: number | null;
  isPaid: boolean;
}

const BILL_ICON: Record<BillItem["kind"], IconName> = { card: "card", debt: "file", recurring: "repeat" };

function dueLabel(days: number | null): { text: string; tone: string } {
  if (days === null) return { text: "Sem dia de vencimento", tone: "" };
  if (days < 0) return { text: `Venceu há ${-days} ${days === -1 ? "dia" : "dias"}`, tone: "is-late" };
  if (days === 0) return { text: "Vence hoje", tone: "is-late" };
  if (days === 1) return { text: "Vence amanhã", tone: "is-soon" };
  return { text: `Vence em ${days} dias`, tone: days <= 7 ? "is-soon" : "" };
}

export function ParOverview({
  jointBalance,
  categories,
  categoriesTotal,
}: {
  jointBalance: number;
  categories: { name: string; total: number }[];
  categoriesTotal: number;
}) {
  const { token } = useAuth();
  const moduleOn = useModules();
  const month = currentMonthParam();
  const [points, setPoints] = useState<{ month: string; income: number; expense: number }[]>([]);
  const [bills, setBills] = useState<BillItem[] | null>(null);
  const [goals, setGoals] = useState<{ id: string; name: string; currentAmount: string; targetAmount: string }[]>([]);

  useEffect(() => {
    const year = Number(month.slice(0, 4));
    // Os últimos 5 meses podem cair em dois anos (janeiro a abril).
    const years = Number(month.slice(5, 7)) < 5 ? [year - 1, year] : [year];
    Promise.all(years.map((y) => apiRequest<YearSummary>(`/transactions/summary/year?year=${y}&scope=joint`, { token })))
      .then((results) =>
        setPoints(
          results
            .flatMap((result) => result.months)
            .filter((point) => point.month <= month)
            .slice(-5)
            .map((point) => ({ month: point.month, income: Number(point.income), expense: Number(point.expense) }))
        )
      )
      .catch(() => setPoints([]));
    apiRequest<{ items: BillItem[] }>("/bills", { token })
      .then((data) => setBills(data.items.filter((item) => !item.isPaid).sort((a, b) => (a.daysUntil ?? 999) - (b.daysUntil ?? 999))))
      .catch(() => setBills([]));
    if (moduleOn("goals")) {
      apiRequest<{ id: string; name: string; currentAmount: string; targetAmount: string; achievedAt?: string | null }[]>("/goals", { token })
        .then((rows) => setGoals(rows.filter((goal) => !goal.achievedAt)))
        .catch(() => setGoals([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, month]);

  const current = points.find((point) => point.month === month) ?? { income: 0, expense: 0 };
  const previous = points.find((point) => point.month === previousMonthParam(month));
  const change = (now: number, before: number | undefined) => (before && before > 0 ? ((now - before) / before) * 100 : null);
  const prevName = monthLongName(previousMonthParam(month));
  const leftNow = current.income - current.expense;
  const leftBefore = previous ? previous.income - previous.expense : undefined;

  return (
    <>
      <section className="ui-par-hero" aria-label="Saldo do casal">
        <span className="ui-par-hero-icon" aria-hidden="true">
          <Icon name="heart" />
        </span>
        <div>
          <span>Saldo da conta de vocês</span>
          <strong>{formatCurrency(jointBalance)}</strong>
          <small>O que tem hoje na conta conjunta.</small>
        </div>
      </section>

      <section className="ui-kpis cols-3" aria-label="O mês do casal">
        <Kpi icon="download" tone="good" label="Receitas" value={formatCurrency(current.income)}>
          <Delta value={change(current.income, previous?.income)} suffix={`vs ${prevName}`} />
        </Kpi>
        <Kpi icon="upload" tone="bad" label="Despesas" value={formatCurrency(current.expense)}>
          <Delta value={change(current.expense, previous?.expense)} goodWhenUp={false} suffix={`vs ${prevName}`} />
        </Kpi>
        <Kpi icon="coin" label="Saldo do mês" value={formatCurrency(leftNow)}>
          <Delta value={leftBefore !== undefined && leftBefore !== 0 ? ((leftNow - leftBefore) / Math.abs(leftBefore)) * 100 : null} suffix={`vs ${prevName}`} />
        </Kpi>
      </section>

      <div className="ui-grid cols-2">
        <IncomeExpenseBars points={points} highlight={month} />
        <CategoryDonutCard rows={categories} total={categoriesTotal} />
      </div>

      <div className="ui-grid cols-2">
        <section className="card" aria-label="Contas a vencer">
          <div className="ui-card-head">
            <h2>
              <Icon name="receipt" />
              Contas a vencer
              {bills && bills.length > 0 && <span className="ui-count">{bills.length}</span>}
            </h2>
            <Link to="/contas">Ver todas</Link>
          </div>
          {bills === null ? (
            <p className="ui-muted">Carregando…</p>
          ) : bills.length === 0 ? (
            <p className="ui-muted">Nada pra pagar agora.</p>
          ) : (
            <ul className="ui-list">
              {bills.slice(0, 4).map((bill) => {
                const due = dueLabel(bill.daysUntil);
                return (
                  <li key={bill.id}>
                    <span className="ui-chip-icon">
                      <Icon name={BILL_ICON[bill.kind]} />
                    </span>
                    <div className="ui-list-text">
                      <strong>{bill.title}</strong>
                      <small className={`ui-due ${due.tone}`}>{due.text}</small>
                    </div>
                    <span className="ui-list-amount">{formatCurrency(bill.amount)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {moduleOn("goals") && <GoalsMiniCard goals={goals} title="Metas do casal" />}
      </div>
    </>
  );
}
