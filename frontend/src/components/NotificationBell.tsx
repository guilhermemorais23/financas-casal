// O SININHO do topo (celular e PC): os avisos que o PAR. mandou -- lançamentos
// novos do banco, conta pra vencer, fatura, orçamento. Todo aviso que vira
// notificação no celular também fica aqui, então quem não ligou as
// notificações vê do mesmo jeito.
//
// Leve no banco: a caixa é um documento só (1 leitura). Busca ao abrir o app,
// ao voltar pra aba (no máximo a cada 2 min) e ao clicar no sino.
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Icon } from "./Icon";
import { formatCurrency } from "../utils/format";

// Lançamento do banco dentro do aviso: entrou/saiu, valor, de quem/pra quem.
export interface InboxLine {
  in: boolean;
  amountCents: number;
  name: string;
  kind?: string;
  date: string;
}

export interface InboxItem {
  lines?: InboxLine[];
  more?: number;
  id: string;
  title: string;
  body: string;
  url: string;
  createdAt: number;
  read: boolean;
}

const REFRESH_GAP_MS = 2 * 60 * 1000;

export function timeAgo(createdAt: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - createdAt) / 60000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.round(hours / 24);
  if (days === 1) return "ontem";
  if (days < 7) return `há ${days} dias`;
  return new Date(createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

// Um estado só pro app inteiro: cada tela monta a moldura de novo (e o sino
// existe duas vezes, no topo do celular e no do PC). Sem isso, cada troca de
// tela era uma leitura a mais -- e podia ler antes de o "visto" gravar.
interface InboxState {
  owner: string | null;
  items: InboxItem[] | null;
  unread: number;
  loadedAt: number;
}
let state: InboxState = { owner: null, items: null, unread: 0, loadedAt: 0 };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
function setState(next: Partial<InboxState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

// Testes: começa do zero.
export function resetNotificationBell() {
  state = { owner: null, items: null, unread: 0, loadedAt: 0 };
  inflight = null;
}

function loadInbox(token: string, owner: string, force = false): Promise<void> {
  if (state.owner !== owner) setState({ owner, items: null, unread: 0, loadedAt: 0 });
  if (inflight) return inflight;
  if (!force && Date.now() - state.loadedAt < REFRESH_GAP_MS) return Promise.resolve();
  state.loadedAt = Date.now();
  inflight = apiRequest<{ unread: number; items: InboxItem[] }>("/notifications", { token })
    .then((inbox) => {
      if (state.owner === owner) setState({ items: inbox.items, unread: inbox.unread });
    })
    .catch(() => undefined)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function NotificationBell({ className = "" }: { className?: string }) {
  const { token, user } = useAuth();
  const owner = user?.id ?? "";
  const navigate = useNavigate();
  const [, rerender] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const mine = state.owner === owner;
  const items = mine ? state.items : null;
  const unread = mine ? state.unread : 0;

  useEffect(() => {
    const fn = () => rerender((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  const load = useCallback(
    (force = false) => {
      if (token && owner) void loadInbox(token, owner, force);
    },
    [token, owner]
  );

  useEffect(() => {
    load();
    function onFocus() {
      if (document.visibilityState === "visible") load();
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [load]);

  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setIsOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  function toggle() {
    if (!isOpen) load(true);
    setIsOpen(!isOpen);
  }

  function markRead(id?: string) {
    setState({
      items: state.items?.map((item) => (!id || item.id === id ? { ...item, read: true } : item)) ?? null,
      unread: id ? Math.max(0, state.unread - 1) : 0,
    });
    void apiRequest("/notifications/read", { method: "POST", token, body: id ? { id } : {} }).catch(() => undefined);
  }

  function open(item: InboxItem) {
    if (!item.read) markRead(item.id);
    setIsOpen(false);
    navigate(item.url);
  }

  const label = unread > 0 ? `Avisos: ${unread} ${unread === 1 ? "novo" : "novos"}` : "Avisos";

  return (
    <div className={`notif-wrap ${className}`} ref={wrapRef}>
      <button type="button" className="notif-bell" onClick={toggle} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={isOpen}>
        <Icon name="bell" />
        {unread > 0 && <span className="notif-count">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {isOpen && (
        <div className="notif-panel" role="dialog" aria-label="Avisos">
          <div className="notif-panel-head">
            <strong>Avisos</strong>
            {unread > 0 && (
              <button type="button" className="link-button" onClick={() => markRead()}>
                Marcar todos como vistos
              </button>
            )}
          </div>
          {items === null ? (
            <p className="notif-empty">Carregando...</p>
          ) : items.length === 0 ? (
            <p className="notif-empty">
              Nenhum aviso por enquanto. Quando chegar lançamento novo do banco ou uma conta estiver pra vencer, aparece aqui.
            </p>
          ) : (
            <ul className="notif-list">
              {items.map((item) => (
                <li key={item.id}>
                  {item.lines?.length ? (
                    // Lançamentos do banco: aparecem aqui mesmo. Lançar no
                    // PAR. é só se quiser, pelo botão.
                    <div className={`notif-item notif-item-bank${item.read ? "" : " is-unread"}`} onClick={() => !item.read && markRead(item.id)}>
                      <span className="notif-item-text">
                        <strong>{item.title}</strong>
                        <ul className="notif-lines">
                          {item.lines.map((line, index) => (
                            <li key={index} className={line.in ? "is-in" : "is-out"}>
                              <span className="notif-line-arrow" aria-hidden="true">{line.in ? "↓" : "↑"}</span>
                              <span className="notif-line-name">
                                <span>{line.name}</span>
                                <small>
                                  {line.in ? "Entrada" : "Saída"}
                                  {line.kind ? ` · ${line.kind}` : ""} · {line.date.slice(8, 10)}/{line.date.slice(5, 7)}
                                </small>
                              </span>
                              <span className="notif-line-amount">
                                {line.in ? "+" : "−"}
                                {formatCurrency(line.amountCents / 100)}
                              </span>
                            </li>
                          ))}
                        </ul>
                        {!!item.more && <span>e mais {item.more} esperando</span>}
                        <button type="button" className="link-button notif-line-cta" onClick={() => open(item)}>
                          Lançar no PAR.
                        </button>
                      </span>
                      <small>{timeAgo(item.createdAt)}</small>
                    </div>
                  ) : (
                    <button type="button" className={`notif-item${item.read ? "" : " is-unread"}`} onClick={() => open(item)}>
                      <span className="notif-item-text">
                        <strong>{item.title}</strong>
                        {item.body && <span>{item.body}</span>}
                      </span>
                      <small>{timeAgo(item.createdAt)}</small>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
