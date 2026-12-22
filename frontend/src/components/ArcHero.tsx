import { useEffect, useState, type ReactNode } from "react";
import { AnimatedNumber } from "./AnimatedNumber";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { useMoney } from "../hooks/useMoney";

// Topo azul do Painel novo, usado também em Par e Contas: um arco, um número
// grande, dois ou três valores embaixo e uma linha branca que se toca. A
// mesma forma em todo lugar, pra pessoa aprender a ler uma vez só. No celular
// ele encosta na barra de cima e nas bordas (ver .arc-hero no ui-v2.css). No
// PC o arco esticado ficava vazio: vira uma faixa baixa, com uma barra.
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
  top,
  children,
}: {
  title: string;
  value: number;
  note: string;
  // Quanto do arco fica cheio, de 0 a 1.
  share: number;
  figures: HeroFigure[];
  // Linha acima do arco (mês e esconder valores, no Painel).
  top?: ReactNode;
  children?: ReactNode;
}) {
  const money = useMoney();
  const isDesktop = useIsDesktop();
  const filled = Math.max(0, Math.min(1, share));
  // Começa vazio e enche ao abrir (a transição está no CSS).
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(filled));
    return () => cancelAnimationFrame(frame);
  }, [filled]);

  if (isDesktop) {
    return (
      <section className="pc-hero" aria-label={title}>
        <div className="pc-hero-main">
          <h1>{title}</h1>
          <strong>
            <AnimatedNumber value={value} />
          </strong>
          <span className="pc-hero-bar" aria-hidden="true">
            <i style={{ width: `${filled * 100}%` }} />
          </span>
          <p>{note}</p>
        </div>
        {figures.length > 0 && (
          <dl>
            {figures.map((figure) => (
              <div key={figure.label}>
                <dt>{figure.label}</dt>
                <dd>{money(figure.value)}</dd>
              </div>
            ))}
          </dl>
        )}
        {children && <div className="pc-hero-side">{children}</div>}
      </section>
    );
  }

  return (
    <section className="arc-hero" aria-label={title}>
      {top && <div className="arc-hero-top">{top}</div>}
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
              <dd>{money(figure.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
}
