// "Meus cartões" da tela Contas: cada cartão como um cartão de verdade, com o
// limite usado em barra. Dados do /cards (o mesmo da tela Cartões).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { formatCurrency } from "../utils/format";
import { Icon } from "./Icon";

interface CardRow {
  id: string;
  name: string;
  dueDay: number;
  limit: string | null;
  limitUsed: string | null;
  limitType: "normal" | "secured";
}

// Cor pelo nome do banco quando dá pra reconhecer; senão, uma da paleta.
const BANK_GRADIENTS: [RegExp, string][] = [
  [/nu ?bank|\bnu\b|roxinho/i, "linear-gradient(135deg,#8a2be2,#5b21b6)"],
  [/ita[uú]/i, "linear-gradient(135deg,#1e3a8a,#0f172a)"],
  [/inter/i, "linear-gradient(135deg,#f97316,#c2410c)"],
  [/santander/i, "linear-gradient(135deg,#ef4444,#991b1b)"],
  [/bradesco/i, "linear-gradient(135deg,#e11d48,#9f1239)"],
  [/c6/i, "linear-gradient(135deg,#334155,#0f172a)"],
  [/caixa/i, "linear-gradient(135deg,#0284c7,#075985)"],
  [/brasil|\bbb\b|ourocard/i, "linear-gradient(135deg,#facc15,#ca8a04)"],
  [/picpay/i, "linear-gradient(135deg,#22c55e,#15803d)"],
  [/mercado ?pago/i, "linear-gradient(135deg,#38bdf8,#0369a1)"],
];
const FALLBACK = ["linear-gradient(135deg,#3b82f6,#1d4ed8)", "linear-gradient(135deg,#0f172a,#1e3a8a)", "linear-gradient(135deg,#14b8a6,#0f766e)"];
const gradientOf = (name: string, index: number) => BANK_GRADIENTS.find(([re]) => re.test(name))?.[1] ?? FALLBACK[index % FALLBACK.length];

export function CardTiles() {
  const { token } = useAuth();
  const [cards, setCards] = useState<CardRow[] | null>(null);

  useEffect(() => {
    apiRequest<CardRow[]>("/cards", { token })
      .then(setCards)
      .catch(() => setCards([]));
  }, [token]);

  if (!cards || cards.length === 0) return null;
  return (
    <section aria-label="Meus cartões" className="ui-card-tiles-wrap">
      <div className="ui-card-head">
        <h2 className="ui-section-title">Meus cartões</h2>
        <Link to="/cards">
          <Icon name="plus" /> Adicionar cartão
        </Link>
      </div>
      <div className="ui-card-tiles">
        {cards.map((card, index) => {
          const limit = card.limit ? Number(card.limit) : null;
          const used = card.limitUsed ? Number(card.limitUsed) : 0;
          const percent = limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
          return (
            <Link key={card.id} to={`/cards/${card.id}/fatura`} className="ui-card-tile" style={{ background: gradientOf(card.name, index) }}>
              <span className="ui-card-tile-top">
                <strong>{card.name}</strong>
                <span>{card.limitType === "secured" ? "Garantido" : `Vence dia ${card.dueDay}`}</span>
              </span>
              {limit !== null ? (
                <>
                  <span className="ui-card-tile-line">Limite: {formatCurrency(limit)}</span>
                  <span className="ui-card-tile-line">
                    Usado: {formatCurrency(used)} <b>({percent}%)</b>
                  </span>
                  <span className="ui-card-tile-bar">
                    <i style={{ width: `${percent}%` }} />
                  </span>
                </>
              ) : (
                <span className="ui-card-tile-line">Sem limite cadastrado</span>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
