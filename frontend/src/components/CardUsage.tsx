// "Limite dos cartões" no Painel do PC: quanto do limite de cada cartão já foi
// usado, na cor escolhida em Cartões > Editar cartão, um ao lado do outro (ver
// .uso-cartoes no ui-v2.css). O mais usado vem primeiro. No celular os cartões
// ficam junto das contas (MoneyCards).
import { Link } from "react-router-dom";
import { useMoney } from "../hooks/useMoney";
import { CARD_COLOR_STYLES, guessColor, type CardColor } from "./CardTiles";

export interface CardSummary {
  id: string;
  name: string;
  limit: string | null;
  limitUsed: string | null;
  color?: CardColor | null;
}

function usage(card: CardSummary) {
  const limit = Number(card.limit ?? 0);
  const used = Number(card.limitUsed ?? 0);
  return { limit, used, percent: limit > 0 ? (used / limit) * 100 : null };
}

export function percentText(percent: number) {
  if (percent > 0 && percent < 1) return "<1%";
  // 99,6% não vira 100%: ainda sobra limite.
  return `${percent < 100 ? Math.min(99, Math.round(percent)) : Math.round(percent)}%`;
}

// O mais usado primeiro; sem limite cadastrado, no fim.
export const sortByUsage = (cards: CardSummary[]) =>
  cards.map((card) => ({ card, ...usage(card) })).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));

export function cardLook(card: CardSummary) {
  const color = card.color ?? guessColor(card.name);
  return { color, look: CARD_COLOR_STYLES[color] };
}

export function CardUsage({ cards, max }: { cards: CardSummary[]; max: number }) {
  const money = useMoney();
  if (cards.length === 0) return null;
  const rows = sortByUsage(cards);
  return (
    <section className="ui-sec uso-cartoes" aria-label="Limite dos cartões">
      <div className="ui-sec-head">
        <h2>Limite dos cartões</h2>
        <Link to="/cards">{cards.length > max ? `Ver os ${cards.length}` : "Ver cartões"}</Link>
      </div>
      <ul className="card">
        {rows.slice(0, max).map(({ card, limit, used, percent }) => {
          const { color, look } = cardLook(card);
          return (
            <li key={card.id} className={`is-${color}`}>
              <Link to={percent === null ? "/cards" : `/cards/${card.id}/fatura`} className="ui-row">
                <span className="ui-plastic" aria-hidden="true" style={{ background: look.background }} />
                <span className="uso-cartao">
                  <span className="uso-cartao-top">
                    <strong>{card.name}</strong>
                    {percent !== null && (
                      <b className={percent >= 100 ? "is-bad" : percent >= 80 ? "is-warn" : undefined}>{percentText(percent)}</b>
                    )}
                  </span>
                  {percent !== null && (
                    <span className="uso-cartao-bar" aria-hidden="true">
                      <i style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: look.solid }} />
                    </span>
                  )}
                  <small>{percent === null ? "Cadastre o limite para ver quanto já usou" : `${money(used)} de ${money(limit)}`}</small>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
