import { Link } from "react-router-dom";
import { useMoney } from "../hooks/useMoney";

// Uma linha embaixo dos gastos: quanto do orçamento do mês já foi. A mesma no
// Painel e no Par.
export function BudgetLine({ cap, spent }: { cap: number | null; spent: number }) {
  const money = useMoney();
  const percent = cap ? Math.round((spent / cap) * 100) : 0;
  return (
    <div className="ui-budget-line">
      <p>
        <span>Orçamento do mês</span>
        {cap ? <b>{percent >= 100 ? "Passou do limite" : `${percent}% usado`}</b> : <Link to="/account#orcamento">Definir teto</Link>}
      </p>
      {cap && (
        <>
          <span className={`ui-bar${percent >= 100 ? " is-bad" : percent >= 80 ? " is-warn" : ""}`}>
            <i style={{ width: `${Math.min(100, percent)}%` }} />
          </span>
          <small>{spent > cap ? `${money(spent - cap)} acima de ${money(cap)}` : `Ainda dá pra gastar ${money(cap - spent)}`}</small>
        </>
      )}
    </div>
  );
}
