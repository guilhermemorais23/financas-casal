import { useEffect, useState, type ReactNode } from "react";
import { AnimatedNumber } from "./AnimatedNumber";
import { formatCurrency } from "../utils/format";

// Topo azul do Painel novo, usado também em Par e Contas: um arco, um número
// grande, dois ou três valores embaixo e uma linha branca que se toca. A
// mesma forma em todo lugar, pra pessoa aprender a ler uma vez só. No celular
// ele encosta na barra de cima e nas bordas (ver .arc-hero no ui-v2.css).
export interface HeroFigure {
  label: string;
  value: number;
}

export function ArcHero({
  title,
  value,
  note,
  share,
  figures,
  children,
}: {
  title: string;
  value: number;
  note: string;
  // Quanto do arco fica cheio, de 0 a 1.
  share: number;
  figures: HeroFigure[];
  children?: ReactNode;
}) {
  const filled = Math.max(0, Math.min(1, share));
  // Começa vazio e enche ao abrir (a transição está no CSS).
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(filled));
    return () => cancelAnimationFrame(frame);
  }, [filled]);

  return (
    <section className="arc-hero" aria-label={title}>
      <div className="arc-hero-arc">
        <svg viewBox="0 0 320 168" aria-hidden="true">
          <path d="M16 158a144 144 0 0 1 288 0" className="is-track" />
          <path d="M16 158a144 144 0 0 1 288 0" pathLength={100} strokeDasharray="100 200" strokeDashoffset={100 - drawn * 100} opacity={filled > 0 ? 1 : 0} />
        </svg>
        <div>
          <h1>{title}</h1>
          <strong>
            <AnimatedNumber value={value} />
          </strong>
          <p>{note}</p>
        </div>
      </div>
      {figures.length > 0 && (
        <dl className="arc-hero-figures">
          {figures.map((figure) => (
            <div key={figure.label}>
              <dt>{figure.label}</dt>
              <dd>{formatCurrency(figure.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
}
