import { Icon, type IconName } from "./Icon";

export interface Notice {
  id: string;
  tone: "bad" | "warn" | "info" | "good";
  icon: IconName;
  text: string;
  open?: () => void;
}

function NoticeRow({ notice }: { notice: Notice }) {
  const body = (
    <>
      <Icon name={notice.icon} />
      <span>{notice.text}</span>
      {notice.open && <Icon name="chevron" className="icon is-right" />}
    </>
  );
  return notice.open ? (
    <button type="button" className={`painel-notice is-${notice.tone}`} onClick={notice.open}>
      {body}
    </button>
  ) : (
    <p className={`painel-notice is-${notice.tone}`}>{body}</p>
  );
}

// Aviso do dia: só o mais urgente fica à vista; os outros abrem no toque. A
// ordem de urgência é a da lista que chega.
export function DayNotice({ notices, isOpen, onToggle }: { notices: Notice[]; isOpen: boolean; onToggle: () => void }) {
  const [first, ...others] = notices;
  return (
    <section className="painel-notices" data-open={isOpen} aria-label="Aviso do dia">
      <NoticeRow notice={first ?? { id: "ok", tone: "good", icon: "check", text: "Tudo em dia. Nada para resolver hoje." }} />
      {isOpen && others.map((notice) => <NoticeRow key={notice.id} notice={notice} />)}
      {others.length > 0 && (
        <button type="button" className="ui-more" aria-expanded={isOpen} onClick={onToggle}>
          {isOpen ? "Mostrar só o mais urgente" : `Mais ${others.length} ${others.length === 1 ? "aviso" : "avisos"}`}
        </button>
      )}
    </section>
  );
}
