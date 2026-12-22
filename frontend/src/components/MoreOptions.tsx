import { useId, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

// "Mais opções" dos cadastros: o essencial fica à vista e o resto entra aqui,
// já preenchido com o mais comum. `summary` diz o que está valendo, pra dar
// pra conferir sem abrir.
export function MoreOptions({ summary, children }: { summary: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="more-options-wrap">
      <button
        type="button"
        className="more-options-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((current) => !current)}
      >
        <span>
          <strong>Mais opções</strong>
          <small>{summary}</small>
        </span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div id={id} className="more-options">
          {children}
        </div>
      )}
    </div>
  );
}
