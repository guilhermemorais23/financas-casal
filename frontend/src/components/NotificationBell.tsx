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
import { notifyDataChanged } from "../utils/pendingWrites";
import { formatCurrency } from "../utils/format";
import { categoriesFor, type CategoryType } from "../utils/categories";

// Lançamento do banco dentro do aviso: entrou/saiu, valor, de quem/pra quem.
export interface InboxLine {
  in: boolean;
  amountCents: number;
  name: string;
  kind?: string;
  date: string;
  // Entrou sozinho no saldo: o lançamento, e se ainda falta a categoria.
  transactionId?: string;
  ask?: boolean;
  categoryId?: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
  emoji: string | null;
  type?: CategoryType;
}

// Categorias pra responder no sininho: lidas uma vez só, quando precisa.
let categoriesCache: Promise<CategoryRow[]> | null = null;
function loadCategories(token: string | null): Promise<CategoryRow[]> {
  categoriesCache ??= apiRequest<CategoryRow[]>("/categories", { token }).catch(() => {
    categoriesCache = null;
    return [];
  });
  return categoriesCache;
}

// A pergunta de um lançamento que entrou sozinho: categoria, um nome melhor
// (se quiser) e "sempre usar" pra não perguntar de novo.
function LineQuestion({ line, onSave }: { line: InboxLine; onSave: (answer: { categoryId: string; description: string; remember: boolean }) => Promise<void> }) {
  const { token } = useAuth();
  const [categories, setCategories] = useState<CategoryRow[] | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void loadCategories(token).then((rows) => alive && setCategories(rows));
    return () => {
      alive = false;
    };
  }, [token]);
  const options = categoriesFor(categories ?? [], line.in ? "income" : "expense");

  async function save() {
    if (!categoryId) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ categoryId, description: description.trim(), remember });
    } catch {
      setError("Não deu pra salvar. Tente de novo.");
      setBusy(false);
    }
  }

  return (
    <div className="notif-question">
      <select aria-label={`Categoria de ${line.name}`} value={categoryId} onChange={(event) => setCategoryId(event.target.value)} disabled={busy}>
        <option value="">{categories === null ? "Carregando categorias..." : "Escolha a categoria"}</option>
        {options.map((category) => (
          <option key={category.id} value={category.id}>
            {category.emoji ? `${category.emoji} ` : ""}
            {category.name}
          </option>
        ))}
      </select>
      <input
        type="text"
        aria-label={`Descrição de ${line.name}`}
        placeholder="Descrição (opcional)"
        maxLength={120}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        disabled={busy}
      />
      <label className="notif-question-remember">
        <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} disabled={busy} />
        Sempre usar pra "{line.name}"
      </label>
      {error && <small className="notif-question-error">{error}</small>}
      <button type="button" className="btn btn-primary btn-sm" disabled={!categoryId || busy} onClick={() => void save()}>
        {busy ? "Salvando..." : "Salvar"}
      </button>
    </div>
  );
}

function categoryLabel(categoryId: string | null | undefined, categories: CategoryRow[] | null): string {
  const found = categories?.find((category) => category.id === categoryId);
  return found ? `${found.emoji ? `${found.emoji} ` : ""}${found.name}` : "categoria salva";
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
export const INBOX_CHANGED_EVENT = "par:inbox-changed";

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
  categoriesCache = null;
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
    // Entrou lançamento do banco agora: pode ter pergunta nova no sino.
    const onInbox = () => load(true);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener(INBOX_CHANGED_EVENT, onInbox);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener(INBOX_CHANGED_EVENT, onInbox);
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

  // Nome da categoria das linhas já respondidas.
  const [knownCategories, setKnownCategories] = useState<CategoryRow[] | null>(null);
  const hasAnswered = !!items?.some((item) => item.lines?.some((line) => line.transactionId && !line.ask));
  useEffect(() => {
    if (isOpen && hasAnswered) void loadCategories(token).then(setKnownCategories);
  }, [isOpen, hasAnswered, token]);

  async function answer(item: InboxItem, index: number, input: { categoryId: string; description: string; remember: boolean }) {
    await apiRequest("/open-finance/auto/categorize", {
      method: "POST",
      token,
      body: { notificationId: item.id, index, categoryId: input.categoryId, description: input.description || undefined, remember: input.remember },
    });
    void loadCategories(token).then(setKnownCategories);
    const lines = (item.lines ?? []).map((line, i) =>
      i === index ? { ...line, ask: false, categoryId: input.categoryId, ...(input.description ? { name: input.description } : {}) } : line
    );
    const done = lines.every((line) => !line.ask);
    setState({
      items: state.items?.map((entry) => (entry.id === item.id ? { ...entry, lines, read: entry.read || done } : entry)) ?? null,
      unread: done && !item.read ? Math.max(0, state.unread - 1) : state.unread,
    });
    // O Painel atrás ainda contava este gasto como sem categoria.
    notifyDataChanged();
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
                    <div
                      className={`notif-item notif-item-bank${item.read ? "" : " is-unread"}`}
                      onClick={() => !item.read && !item.lines?.some((line) => line.ask) && markRead(item.id)}
                    >
                      <span className="notif-item-text">
                        <strong>{item.title}</strong>
                        <ul className="notif-lines">
                          {item.lines.map((line, index) => (
                            <li key={index} className={`${line.in ? "is-in" : "is-out"}${line.ask ? " is-asking" : ""}`}>
                              <div className="notif-line-row">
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
                              </div>
                              {line.transactionId && line.ask && <LineQuestion line={line} onSave={(input) => answer(item, index, input)} />}
                              {line.transactionId && !line.ask && (
                                <small className="notif-line-done">
                                  <Icon name="check" /> {line.categoryId ? categoryLabel(line.categoryId, knownCategories) : "lançamento apagado"}
                                </small>
                              )}
                            </li>
                          ))}
                        </ul>
                        {item.lines.some((line) => line.transactionId) ? (
                          <>
                            <span>Já entrou no seu saldo.</span>
                            {!!item.more && (
                              <button type="button" className="link-button notif-line-cta" onClick={() => open(item)}>
                                Ver os outros {item.more} sem categoria
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {!!item.more && <span>e mais {item.more} esperando</span>}
                            <button type="button" className="link-button notif-line-cta" onClick={() => open(item)}>
                              Lançar no PAR.
                            </button>
                          </>
                        )}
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
