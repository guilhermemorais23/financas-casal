import type { ReactNode } from "react";
import { useMoney } from "../hooks/useMoney";
import { AnimatedNumber } from "./AnimatedNumber";

// Topo do Painel no celular: quanto está livre pra gastar, uma barra com o
// caminho do dinheiro do mês (já saiu, falta pagar, livre) e os valores dela.
// Usa a classe .arc-hero pra encostar na barra de cima, como nas outras telas.
export function FreeHero({
  title,
  value,
  cameIn,
  gone,
  toPay,
  top,
  children,
}: {
  title: string;
  value: number;
  cameIn: number;
  gone: number;
  // null: mês que não é o de agora, onde não há o que falta pagar.
  toPay: number | null;
  top: ReactNode;
  children?: ReactNode;
}) {
  const money = useMoney();
  const parts = [
    { key: "gone", size: gone },
    { key: "pay", size: toPay ?? 0 },
    { key: "free", size: value },
  ].filter((part) => part.size > 0);
  return (
    <section className="arc-hero livre" aria-label={title}>
      <div className="arc-hero-top">{top}</div>
      <div>
        <h1>{title}</h1>
        <strong className="livre-valor">
          <AnimatedNumber value={value} />
        </strong>
      </div>
      <span className="livre-barra" aria-hidden="true">
        {cameIn > 0 && parts.map((part) => <i key={part.key} className={`is-${part.key}`} style={{ flexGrow: part.size }} />)}
      </span>
      <dl className="livre-valores">
        <div>
          <dt>Entrou</dt>
          <dd>{money(cameIn)}</dd>
        </div>
        <div>
          <dt className="is-gone">Já saiu</dt>
          <dd>{money(gone)}</dd>
        </div>
        {toPay !== null && (
          <div>
            <dt className="is-pay">Falta pagar</dt>
            <dd>{money(toPay)}</dd>
          </div>
        )}
      </dl>
      {children}
    </section>
  );
}
