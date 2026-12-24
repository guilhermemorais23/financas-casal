import { Link } from "react-router-dom";
import { useMoney } from "../hooks/useMoney";
import { cardLook, percentText, sortByUsage, type CardSummary } from "./CardUsage";
import { Icon } from "./Icon";

const MAX_CARDS = 2;

// "Contas e cartões" do Painel no celular: quanto há nas contas (tocar mostra
// dia a dia e onde está) e, embaixo, os cartões mais usados com o que sobra
// de limite.
export function MoneyCards({
  total,
  own,
  joint,
  together,
  cards,
  onOpenMoney,
}: {
  total: number;
  own: number;
  // null: sem outra pessoa no grupo, não há o que separar.
  joint: number | null;
  // "do casal" ou "do grupo".
  together: string;
  cards: CardSummary[];
  onOpenMoney: () => void;
}) {
  const money = useMoney();
  const title = cards.length > 0 ? "Contas e cartões" : "Suas contas";
  return (
    <section className="ui-sec" aria-label={title}>
      <div className="ui-sec-head">
        <h2>{title}</h2>
        {cards.length > 0 && <Link to="/cards">{cards.length > MAX_CARDS ? `Ver os ${cards.length}` : "Ver cartões"}</Link>}
      </div>
      <div className="card">
        <button type="button" className="contas-total" onClick={onOpenMoney}>
          <span>
            <small>Você tem nas contas</small>
            <strong>{money(total)}</strong>
            {joint !== null && (
              <small>
                {money(own)} seu e {money(joint)} {together}
              </small>
            )}
          </span>
          <Icon name="chevron" className="icon is-right" />
        </button>
        {cards.length > 0 && (
          <ul className="contas-cartoes">
            {sortByUsage(cards)
              .slice(0, MAX_CARDS)
              .map(({ card, limit, used, percent }) => {
                const { color, look } = cardLook(card);
                return (
                  <li key={card.id} className={`is-${color}`}>
                    <Link to={percent === null ? "/cards" : `/cards/${card.id}/fatura`}>
                      <span className="uso-cartao-top">
                        <strong>{card.name}</strong>
                        {percent !== null && <b className={percent >= 100 ? "is-bad" : percent >= 80 ? "is-warn" : undefined}>{percentText(percent)}</b>}
                      </span>
                      {percent !== null && (
                        <span className="uso-cartao-bar" aria-hidden="true">
                          <i style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: look.solid }} />
                        </span>
                      )}
                      <small>
                        {percent === null ? "Cadastre o limite" : used > limit ? `Passou ${money(used - limit)}` : `Livre ${money(limit - used)}`}
                      </small>
                    </Link>
                  </li>
                );
              })}
          </ul>
        )}
      </div>
    </section>
  );
}
