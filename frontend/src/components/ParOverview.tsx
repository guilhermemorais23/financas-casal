// Topo do Par no desenho do Painel, com o saldo da conta de vocês. As metas
// ficam em ParGoals.tsx. Contas a vencer ficam em Contas e os meses anteriores em
// Análises, pra não repetir a mesma informação em três telas.
import { useEffect, useState, type ReactNode } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { currentMonthParam, formatCurrency, monthLongName } from "../utils/format";
import { ArcHero } from "./ArcHero";

interface YearSummary {
  months: { month: string; income: string; expense: string }[];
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
