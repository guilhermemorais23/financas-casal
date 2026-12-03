// "Meus cartões": cada cartão como um cartãozinho de verdade, com a fatura do
// mês, o limite usado em barra e a cor que a pessoa escolher (prata, rosa,
// azul, preto ou platinado -- as bolinhas embaixo trocam na hora). Sem cor
// escolhida, o app chuta pela marca do banco. Aparece no Painel e em Contas.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { formatCurrency } from "../utils/format";
import { Icon } from "./Icon";
import { useToast } from "./ToastProvider";

export type CardColor = "prata" | "rosa" | "azul" | "preto" | "platinado";

interface CardRow {
  id: string;
  name: string;
  dueDay: number;
  limit: string | null;
  limitUsed: string | null;
  limitType: "normal" | "secured";
  color?: CardColor | null;
  currentStatement?: { remaining?: string; total: string; isPaid: boolean };
}

// Cada cor: fundo, cor do texto e da barra. Prata e platinado são claros
// (texto escuro), com um brilho metálico.
export const CARD_COLOR_STYLES: Record<CardColor, { label: string; background: string; ink: string; bar: string }> = {
  prata: {
    label: "Prata",
    background: "linear-gradient(135deg,#f1f3f6 0%,#c9ced6 45%,#9aa3ae 100%)",
    ink: "#1f2937",
    bar: "#374151",
  },
  rosa: {
    label: "Rosa",
    background: "linear-gradient(135deg,#f9a8d4 0%,#ec4899 55%,#be185d 100%)",
    ink: "#ffffff",
    bar: "#ffffff",
  },
  azul: {
    label: "Azul",
    background: "linear-gradient(135deg,#60a5fa 0%,#2563eb 50%,#1e3a8a 100%)",
    ink: "#ffffff",
    bar: "#ffffff",
  },
  preto: {
    label: "Preto",
    background: "linear-gradient(135deg,#374151 0%,#111827 55%,#030712 100%)",
    ink: "#ffffff",
    bar: "#e5e7eb",
  },
  platinado: {
    label: "Platinado",
    background: "linear-gradient(120deg,#e5e4e2 0%,#fdfdfc 30%,#c9c6bf 55%,#f4f3ef 75%,#a9a59c 100%)",
    ink: "#2b2a27",
    bar: "#55524b",
  },
};
export const CARD_COLOR_KEYS = Object.keys(CARD_COLOR_STYLES) as CardColor[];

// Sem cor escolhida: pela marca do banco (senão, azul).
function guessColor(name: string): CardColor {
  if (/nu ?bank|\bnu\b|roxinho|rosa|pink/i.test(name)) return "rosa";
  if (/black|infinite|preto|c6/i.test(name)) return "preto";
  if (/platin/i.test(name)) return "platinado";
  if (/prata|silver|gold/i.test(name)) return "prata";
  return "azul";
}

export function CardTiles({ title = "Meus cartões" }: { title?: string }) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [cards, setCards] = useState<CardRow[] | null>(null);

  useEffect(() => {
    apiRequest<CardRow[]>("/cards", { token })
      .then(setCards)
      .catch(() => setCards([]));
  }, [token]);

  async function chooseColor(card: CardRow, color: CardColor) {
    const previous = card.color ?? null;
    setCards((current) => current?.map((c) => (c.id === card.id ? { ...c, color } : c)) ?? current);
    try {
      await apiRequest(`/cards/${card.id}/color`, { method: "PATCH", token, body: { color } });
    } catch {
      setCards((current) => current?.map((c) => (c.id === card.id ? { ...c, color: previous } : c)) ?? current);
      showToast("Não deu pra trocar a cor", { variant: "error" });
    }
  }

  if (!cards || cards.length === 0) return null;
  return (
    <section aria-label={title} className="ui-card-tiles-wrap">
      <div className="ui-card-head">
        <h2 className="ui-section-title">{title}</h2>
        <Link to="/cards">
          <Icon name="plus" /> Adicionar cartão
        </Link>
      </div>
      <div className="ui-card-tiles">
        {cards.map((card) => {
          const color = card.color ?? guessColor(card.name);
          const look = CARD_COLOR_STYLES[color];
          const limit = card.limit ? Number(card.limit) : null;
          const used = card.limitUsed ? Number(card.limitUsed) : 0;
          const percent = limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
          const owed = card.currentStatement ? Number(card.currentStatement.remaining ?? card.currentStatement.total) : null;
          return (
            <div key={card.id} className="ui-card-tile-box">
              <Link
                to={`/cards/${card.id}/fatura`}
                className={`ui-card-tile is-${color}`}
                style={{ background: look.background, color: look.ink }}
                aria-label={`${card.name}: abrir a fatura`}
              >
                <span className="ui-card-tile-top">
                  <strong>{card.name}</strong>
                  <span>{card.limitType === "secured" ? "Garantido" : `Vence dia ${card.dueDay}`}</span>
                </span>
                <span className="ui-card-tile-chip" aria-hidden="true" />
                {owed !== null && (
                  <span className="ui-card-tile-line">
                    Fatura atual: <b>{card.currentStatement?.isPaid ? "paga" : formatCurrency(owed)}</b>
                  </span>
                )}
                {limit !== null ? (
                  <>
                    <span className="ui-card-tile-line">
                      Limite usado: {formatCurrency(used)} de {formatCurrency(limit)} <b>({percent}%)</b>
                    </span>
                    <span className="ui-card-tile-bar" style={{ background: `color-mix(in srgb, ${look.bar} 25%, transparent)` }}>
                      <i style={{ width: `${percent}%`, background: look.bar }} />
                    </span>
                  </>
                ) : (
                  <span className="ui-card-tile-line">Sem limite cadastrado</span>
                )}
              </Link>
              <div className="ui-card-colors" role="radiogroup" aria-label={`Cor do cartão ${card.name}`}>
                {CARD_COLOR_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={color === key}
                    aria-label={CARD_COLOR_STYLES[key].label}
                    title={CARD_COLOR_STYLES[key].label}
                    className={color === key ? "active" : undefined}
                    style={{ background: CARD_COLOR_STYLES[key].background }}
                    onClick={() => void chooseColor(card, key)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
