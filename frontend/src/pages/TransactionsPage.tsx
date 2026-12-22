// ============================================================================
// TRANSAÇÕES: tudo o que entrou e saiu no mês, agrupado por dia
// ============================================================================
// Tocar na linha abre a folha com os detalhes e o que dá pra fazer (editar,
// repetir, ver comprovante, excluir). No celular: totais, busca e a lista, com
// os filtros atrás de um botão. "Selecionar" marca vários (ou um dia inteiro)
// pra excluir de uma vez. No PC: a lista em colunas e, do lado, os
// totais e os filtros sempre à vista. Transferências
// (cartão guardado, empréstimo, meta, entre contas) aparecem na lista mas não
// contam como receita nem despesa.
// Dados: /transactions?month= (até 500 por mês) e /groups/me (nomes).
// ============================================================================
import { bankName } from "../utils/bankName";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryIcon } from "../components/CategoryIcon";
import { EditRecurringModal } from "../components/EditRecurringModal";
import { EditTransactionModal, type EditableTransaction } from "../components/EditTransactionModal";
import { EmptyState } from "../components/EmptyState";
import { useConfirm } from "../components/ConfirmDialog";
import { Icon, type IconName } from "../components/Icon";
import { ImportStatementModal } from "../components/ImportStatementModal";
import { NoPaymentModal } from "../components/NoPaymentModal";
import { openReceipt } from "../components/ReceiptControl";
import { MonthPicker } from "../components/MonthPicker";
import { Sheet } from "../components/Sheet";
import { SplitStatusPill } from "../components/SplitStatusPill";
import { useToast } from "../components/ToastProvider";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, parseLocalDate } from "../utils/format";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import {
  canDeleteFromStatement,
  canDeleteSecuredTransfer,
  deleteConfirmBody,
  deleteLinkedNote,
  isReadOnlyRow,
  linkedHint,
} from "../utils/linkedTransaction";
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel } from "../utils/paymentMethod";
import { repeatHref } from "../utils/quickEntry";
import { DATA_CHANGED_EVENT } from "../utils/pendingWrites";

interface TxRow extends EditableTransaction {
  categoryName: string | null;
  categoryEmoji: string | null;
  splitType: string;
  accountType: "personal" | "joint";
  loanId: string | null;
  securedCardId: string | null;
  transferKind: string | null;
  goalId?: string | null;
  recurringGroupId?: string | null;
  isSettled?: boolean;
  cardId?: string | null;
  tags?: string[];
}

interface GroupResponse {
  accounts: { id: string; name: string; type: "personal" | "joint" }[];
  members: { id: string; displayName: string }[];
}

const isTransfer = (tx: TxRow) => Boolean(tx.loanId || tx.securedCardId || tx.transferKind);
// Transferência, reembolso e compra no cartão só se desfazem pela tela que
// criou: não entram na seleção. Parcela de dívida e fatura paga entram.
const isLocked = (tx: TxRow) => isReadOnlyRow(tx) || Boolean(tx.transferKind) || !canDeleteFromStatement(tx);
const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function dayLabel(date: string): string {
  const day = parseLocalDate(date.slice(0, 10));
  const today = new Date();
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(today) - start(day)) / 86_400_000);
  const long = day.toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
  if (diff === 0) return `Hoje, ${long}`;
  if (diff === 1) return `Ontem, ${long}`;
  return long.charAt(0).toUpperCase() + long.slice(1);
}

export function TransactionsPage() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const isDesktop = useIsDesktop();
  // ?month= vem de Análises ("Ver os lançamentos").
  const [searchParams] = useSearchParams();
  const [month, setMonth] = useState(() => searchParams.get("month") ?? currentMonthParam());
  const [rows, setRows] = useState<TxRow[] | null>(null);
  const [group, setGroup] = useState<GroupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [who, setWho] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState("");
  const [payment, setPayment] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [editing, setEditing] = useState<TxRow | null>(null);
  const [open, setOpen] = useState<TxRow | null>(null);
  const [editingRecurring, setEditingRecurring] = useState<TxRow | null>(null);
  const [isNoPaymentOpen, setIsNoPaymentOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // Excluídos em lote que ainda dão pra desfazer: um recarregamento no meio
  // não pode trazer de volta pra lista.
  const bulkHidden = useRef(new Set<string>());
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setRows(null);
    stopSelecting();
    apiRequest<TxRow[]>(`/transactions?month=${month}&limit=500`, { token })
      .then((data) => {
        if (!alive) return;
        // Excluído há pouco e ainda dando pra desfazer: não volta pra lista.
        setRows(data.filter((tx) => !isDeferredPending(`tx:${tx.id}`) && !bulkHidden.current.has(tx.id)));
        setError(null);
      })
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : "Não deu pra carregar as transações."));
    return () => {
      alive = false;
    };
  }, [token, month, reloadKey]);

  useEffect(() => {
    apiRequest<GroupResponse>("/groups/me", { token }).then(setGroup).catch(() => setGroup(null));
  }, [token]);

  // Lançou ou editou em outra tela (o + do menu): recarrega.
  useEffect(() => {
    const reload = () => setReloadKey((key) => key + 1);
    window.addEventListener(DATA_CHANGED_EVENT, reload);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, reload);
  }, []);

  const memberName = (id: string) => (id === user?.id ? "Você" : (group?.members.find((m) => m.id === id)?.displayName ?? "Alguém"));
  const accountName = (id: string) => group?.accounts.find((a) => a.id === id)?.name ?? "Conta";

  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const tx of rows ?? []) seen.set(tx.categoryId ?? "none", tx.categoryName ?? "Sem categoria");
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
  }, [rows]);

  const filtered = useMemo(() => {
    const text = plain(query.trim());
    return (rows ?? []).filter(
      (tx) =>
        (!text || plain(`${tx.description} ${tx.categoryName ?? ""} ${(tx.tags ?? []).join(" ")}`).includes(text)) &&
        (!who || (who === "shared" ? tx.accountType === "joint" : tx.payerId === who)) &&
        (!categoryId || (tx.categoryId ?? "none") === categoryId) &&
        (!accountId || tx.accountId === accountId) &&
        (!kind || tx.transactionType === kind) &&
        (!payment || (tx.paymentMethod ?? "none") === payment)
    );
  }, [rows, query, who, categoryId, accountId, kind, payment]);

  const activeFilters = [who, categoryId, accountId, kind, payment].filter(Boolean).length;

  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const tx of filtered) {
      if (isTransfer(tx)) continue;
      if (tx.transactionType === "income") income += Number(tx.amount);
      else expense += Number(tx.amount);
    }
    return { income, expense };
  }, [filtered]);

  const days = useMemo(() => {
    const map = new Map<string, TxRow[]>();
    for (const tx of filtered) {
      const key = tx.occurredAt.slice(0, 10);
      map.set(key, [...(map.get(key) ?? []), tx]);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  const signed = (tx: TxRow) => `${tx.transactionType === "income" ? "+" : "-"}${formatCurrency(Number(tx.amount))}`;
  const spentOn = (items: TxRow[]) =>
    items.reduce((sum, tx) => (tx.transactionType === "expense" && !isTransfer(tx) ? sum + Number(tx.amount) : sum), 0);

  function clearFilters() {
    setWho("");
    setCategoryId("");
    setAccountId("");
    setKind("");
    setPayment("");
  }

  function stopSelecting() {
    setSelecting(false);
    setSelectedIds(new Set());
  }

  function toggleSelected(tx: TxRow) {
    if (isLocked(tx)) {
      showToast(linkedHint(tx) || "Esse só dá pra desfazer pela tela que criou", { variant: "info" });
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(tx.id)) next.add(tx.id);
      return next;
    });
  }

  const freeOf = (items: TxRow[]) => items.filter((tx) => !isLocked(tx));
  const isDaySelected = (items: TxRow[]) => freeOf(items).length > 0 && freeOf(items).every((tx) => selectedIds.has(tx.id));

  function toggleDay(items: TxRow[]) {
    const remove = isDaySelected(items);
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const tx of freeOf(items)) {
        if (remove) next.delete(tx.id);
        else next.add(tx.id);
      }
      return next;
    });
  }

  // Só conta o que está à vista: filtrou depois de marcar, o escondido fica.
  const selectedRows = filtered.filter((tx) => selectedIds.has(tx.id));
  const selectedTotal = selectedRows.reduce((sum, tx) => sum + (tx.transactionType === "income" ? 0 : Number(tx.amount)), 0);

  async function handleBulkDelete() {
    const picked = selectedRows;
    if (picked.length === 0) return;
    const linkedCount = picked.filter((tx) => deleteLinkedNote(tx)).length;
    const confirmed = await confirm({
      title: `Excluir ${picked.length} ${picked.length === 1 ? "lançamento" : "lançamentos"}?`,
      body: [
        "Saem da lista e dos totais do mês.",
        linkedCount === 1 && "1 é parcela de dívida ou fatura paga: volta a ficar em aberto.",
        linkedCount > 1 && `${linkedCount} são parcelas de dívida ou faturas pagas: voltam a ficar em aberto.`,
        "Você ainda vai poder desfazer por alguns segundos.",
      ]
        .filter(Boolean)
        .join(" "),
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;
    setError(null);
    const ids = picked.map((tx) => tx.id);
    const key = `bulk:${Date.now()}`;
    const reload = () => {
      ids.forEach((id) => bulkHidden.current.delete(id));
      setReloadKey((current) => current + 1);
    };
    ids.forEach((id) => bulkHidden.current.add(id));
    setRows((current) => current?.filter((tx) => !ids.includes(tx.id)) ?? null);
    stopSelecting();
    scheduleDeferred(key, async () => {
      try {
        const result = await apiRequest<{ skipped: { id: string }[] }>("/transactions/bulk-delete", {
          method: "POST",
          token,
          body: { transactionIds: ids },
        });
        if (result.skipped.length > 0) {
          const one = result.skipped.length === 1;
          showToast(`${result.skipped.length} ${one ? "lançamento não pôde ser excluído" : "lançamentos não puderam ser excluídos"}`, {
            variant: "error",
            description: "É reembolso ou de outra pessoa.",
          });
          reload();
        }
      } catch (err) {
        showToast("Não foi possível excluir", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
        reload();
      }
    });
    showToast(`${ids.length} ${ids.length === 1 ? "lançamento excluído" : "lançamentos excluídos"}`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) reload();
      },
    });
  }

  async function handleCancelRecurring(tx: TxRow) {
    const confirmed = await confirm({
      title: `Cancelar a recorrência de “${bankName(tx.description)}”?`,
      body: "Este lançamento e os dos próximos meses somem. Os que já aconteceram continuam na lista.",
      confirmLabel: "Cancelar recorrência",
    });
    if (!confirmed) return;
    setError(null);
    try {
      await apiRequest(`/transactions/${tx.id}/recurring`, { method: "DELETE", token });
      showToast("Recorrência cancelada");
      setReloadKey((current) => current + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível cancelar a recorrência");
    }
  }

  async function handleDelete(tx: TxRow) {
    const confirmed = await confirm({
      title: `Excluir “${bankName(tx.description)}”?`,
      body: deleteConfirmBody(tx),
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;
    setError(null);
    const key = `tx:${tx.id}`;
    const reload = () => setReloadKey((current) => current + 1);
    setRows((current) => current?.filter((row) => row.id !== tx.id) ?? null);
    scheduleDeferred(key, async () => {
      try {
        await apiRequest(`/transactions/${tx.id}`, { method: "DELETE", token });
      } catch (err) {
        showToast("Não foi possível excluir", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
        reload();
      }
    });
    showToast(`“${bankName(tx.description)}” excluído`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) reload();
      },
    });
  }

  function actionsFor(tx: TxRow) {
    const locked = isReadOnlyRow(tx) || Boolean(tx.transferKind);
    const actions: { label: string; icon: IconName; danger?: boolean; run: () => void }[] = [];
    if (!locked) actions.push({ label: "Editar", icon: "pencil", run: () => setEditing(tx) });
    if (!locked && tx.recurringGroupId) {
      actions.push({ label: "Editar valor da recorrência", icon: "pencil", run: () => setEditingRecurring(tx) });
      actions.push({ label: "Cancelar recorrência", icon: "repeatOff", run: () => void handleCancelRecurring(tx) });
    }
    if (tx.cardId && tx.linkKind === "card_purchase") {
      actions.push({ label: "Ver na fatura", icon: "card", run: () => navigate(`/cards/${tx.cardId}/fatura`) });
    }
    if (!locked) actions.push({ label: "Repetir hoje", icon: "repeat", run: () => navigate(repeatHref(tx)) });
    if (tx.hasReceipt) {
      actions.push({
        label: "Ver comprovante",
        icon: "file",
        run: () => void openReceipt(token, tx.id).catch(() => setError("Não abriu o comprovante.")),
      });
    }
    if ((!locked && canDeleteFromStatement(tx)) || canDeleteSecuredTransfer(tx)) {
      actions.push({ label: "Excluir", icon: "trash", danger: true, run: () => void handleDelete(tx) });
    }
    return actions;
  }

  const search = (
    <input
      type="search"
      aria-label="Buscar transações"
      placeholder="Buscar"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
    />
  );

  const filterFields = (
    <>
      <select aria-label="Quem" value={who} onChange={(e) => setWho(e.target.value)}>
        <option value="">Todo mundo</option>
        {(group?.members ?? []).map((member) => (
          <option key={member.id} value={member.id}>
            {memberName(member.id)}
          </option>
        ))}
        {(group?.members.length ?? 0) > 1 && <option value="shared">Conta conjunta</option>}
      </select>
      <select aria-label="Categoria" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
        <option value="">Todas as categorias</option>
        {categories.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <select aria-label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
        <option value="">Todas as contas</option>
        {(group?.accounts ?? []).map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </select>
      <select aria-label="Entrada ou saída" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">Entradas e saídas</option>
        <option value="expense">Só saídas</option>
        <option value="income">Só entradas</option>
      </select>
      <select aria-label="Forma de pagamento" value={payment} onChange={(e) => setPayment(e.target.value)}>
        <option value="">Todas as formas</option>
        {PAYMENT_METHOD_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value="none">Sem forma informada</option>
      </select>
      {payment === "none" && filtered.length > 0 && (
        <button type="button" className="link-button" onClick={() => setIsNoPaymentOpen(true)}>
          Informar a forma
        </button>
      )}
      {activeFilters > 0 && (
        <button type="button" className="link-button" onClick={clearFilters}>
          Limpar filtros
        </button>
      )}
    </>
  );

  const period = (
    <dl className="card ui-period" aria-label="Totais do período">
      <div>
        <dt>Entrou</dt>
        <dd className="is-good">{formatCurrency(totals.income)}</dd>
      </div>
      <div>
        <dt>Saiu</dt>
        <dd>{formatCurrency(totals.expense)}</dd>
      </div>
    </dl>
  );

  function row(tx: TxRow) {
    const place = isTransfer(tx) ? "Transferência" : (tx.categoryName ?? "Sem categoria");
    const shared = tx.accountType === "joint";
    // No celular, só diz de quem é quando não é seu.
    const whose = shared ? "grupo" : tx.payerId !== user?.id ? memberName(tx.payerId) : null;
    return (
      <li key={tx.id}>
        <button
          type="button"
          className={`ui-row${selecting && isLocked(tx) ? " is-locked" : ""}`}
          role={selecting ? "checkbox" : undefined}
          aria-checked={selecting ? selectedIds.has(tx.id) : undefined}
          aria-disabled={selecting && isLocked(tx) ? true : undefined}
          onClick={() => (selecting ? toggleSelected(tx) : setOpen(tx))}
        >
          {selecting && (
            <span className="tx-check" aria-hidden="true">
              {selectedIds.has(tx.id) && <Icon name="check" />}
            </span>
          )}
          <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
          <span className="ui-row-text">
            <strong>{bankName(tx.description)}</strong>
            <small>{!isDesktop && whose ? `${place}, ${whose}` : place}</small>
          </span>
          {isDesktop && <span className="tx-col">{shared ? "Compartilhado" : memberName(tx.payerId)}</span>}
          {isDesktop && <span className="tx-col">{accountName(tx.accountId)}</span>}
          <b className={tx.transactionType === "income" ? "is-income" : undefined}>{signed(tx)}</b>
        </button>
      </li>
    );
  }

  const list = (
    <>
      {error && <p className="form-error">{error}</p>}
      {rows === null && !error && <p className="ui-muted">Carregando…</p>}
      {rows !== null && days.length === 0 && (
        <div className="card">
          <EmptyState art="receipt">{rows.length === 0 ? "Nada lançado neste mês ainda." : "Nada com esses filtros."}</EmptyState>
        </div>
      )}
      {days.length > 0 && (
        <div className={`card tx-list${selecting ? " is-selecting" : ""}`}>
          {days.map(([date, items]) => (
            <section key={date} aria-label={dayLabel(date)}>
              <h2>
                {dayLabel(date)}
                {selecting && freeOf(items).length > 0 ? (
                  <button type="button" className="link-button" onClick={() => toggleDay(items)} aria-label={`${isDaySelected(items) ? "Desmarcar" : "Marcar"} o dia: ${dayLabel(date)}`}>
                    {isDaySelected(items) ? "Desmarcar o dia" : "Marcar o dia"}
                  </button>
                ) : (
                  items.length > 1 && spentOn(items) > 0 && <small>{formatCurrency(spentOn(items))}</small>
                )}
              </h2>
              <ul className="ui-rows">{items.map(row)}</ul>
            </section>
          ))}
        </div>
      )}
    </>
  );

  const tools = (
    <div className="tx-tools">
      {days.length > 0 && (
        <button type="button" onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
          {selecting ? "Cancelar seleção" : "Selecionar"}
        </button>
      )}
      <button type="button" onClick={() => setIsImportOpen(true)}>
        <Icon name="upload" /> Importar extrato
      </button>
    </div>
  );

  const openActions = open ? actionsFor(open) : [];

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack transacoes">
        <div className="tx-head">
          <h1>Transações</h1>
          {isDesktop && <div className="ui-filters" role="search">{search}</div>}
          <MonthPicker value={month} onChange={setMonth} />
        </div>

        {isDesktop ? (
          <div className="tx-pc">
            <div>
              {tools}
              {list}
            </div>
            <aside>
              {period}
              <div className="card tx-pc-filters" role="group" aria-label="Filtros">
                <h2>Filtrar</h2>
                <div className="ui-filters">{filterFields}</div>
              </div>
            </aside>
          </div>
        ) : (
          <>
            {period}
            <div className="ui-filters" role="search">
              {search}
              <button
                type="button"
                className={`ui-filter-toggle${activeFilters > 0 ? " active" : ""}`}
                aria-expanded={showFilters}
                onClick={() => setShowFilters((current) => !current)}
              >
                <Icon name="sliders" />
                {activeFilters > 0 ? `Filtros (${activeFilters})` : "Filtros"}
              </button>
              {showFilters && filterFields}
            </div>
            {tools}
            {list}
          </>
        )}
      </div>

      {open && (
        <Sheet onClose={() => setOpen(null)} labelledBy="tx-title">
          <div className="ui-detail">
            <h2 id="tx-title">{bankName(open.description)}</h2>
            <strong className="ui-detail-value">{signed(open)}</strong>
            <dl className="tx-facts">
              <div>
                <dt>Quando</dt>
                <dd>{dayLabel(open.occurredAt)}</dd>
              </div>
              <div>
                <dt>Categoria</dt>
                <dd>{isTransfer(open) ? "Transferência" : (open.categoryName ?? "Sem categoria")}</dd>
              </div>
              <div>
                <dt>{open.transactionType === "income" ? "Quem recebeu" : "Quem pagou"}</dt>
                <dd>{memberName(open.payerId)}</dd>
              </div>
              {open.splitType === "equal" && (
                <div>
                  <dt>Dividido entre vocês</dt>
                  <dd>
                    <SplitStatusPill
                      token={token}
                      transactionId={open.id}
                      totalAmount={Number(open.amount)}
                      isSettled={Boolean(open.isSettled)}
                      onOptimisticChange={(isSettled) => {
                        setOpen((current) => (current ? { ...current, isSettled } : current));
                        setRows((current) => current?.map((row) => (row.id === open.id ? { ...row, isSettled } : row)) ?? null);
                      }}
                      onSettled={() => setReloadKey((key) => key + 1)}
                      onError={(message) => {
                        setOpen(null);
                        setError(message);
                      }}
                    />
                  </dd>
                </div>
              )}
              {open.recurringGroupId && (
                <div>
                  <dt>Repete</dt>
                  <dd>Todo mês</dd>
                </div>
              )}
              <div>
                <dt>Conta</dt>
                <dd>
                  {accountName(open.accountId)}
                  {open.paymentMethod && `, ${paymentMethodLabel(open.paymentMethod)}`}
                </dd>
              </div>
              {(open.tags ?? []).length > 0 && (
                <div>
                  <dt>Marcações</dt>
                  <dd>{(open.tags ?? []).join(", ")}</dd>
                </div>
              )}
            </dl>
            {linkedHint(open) && <p className="ui-muted">{linkedHint(open)}</p>}
            {openActions.length > 0 && (
              <div className="ui-actions">
                {openActions.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className={action.danger ? "is-danger" : undefined}
                    onClick={() => {
                      setOpen(null);
                      action.run();
                    }}
                  >
                    <Icon name={action.icon} /> {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </Sheet>
      )}

      {selecting && (
        <div className="selection-bar" role="region" aria-label="Lançamentos selecionados">
          <span className="selection-bar-text">
            <span>
              {selectedRows.length} {selectedRows.length === 1 ? "selecionado" : "selecionados"}
            </span>
            {selectedTotal > 0 && <span className="selection-bar-total">{formatCurrency(selectedTotal)}</span>}
          </span>
          <span className="selection-bar-actions">
            <button type="button" className="btn btn-outline" onClick={stopSelecting}>
              Cancelar
            </button>
            <button type="button" className="btn btn-danger" disabled={selectedRows.length === 0} onClick={() => void handleBulkDelete()}>
              Excluir
            </button>
          </span>
        </div>
      )}
      {isNoPaymentOpen && (
        <NoPaymentModal month={month} onClose={() => setIsNoPaymentOpen(false)} onSaved={() => setReloadKey((key) => key + 1)} />
      )}
      {isImportOpen && <ImportStatementModal onClose={() => setIsImportOpen(false)} onImported={() => setReloadKey((key) => key + 1)} />}
      {editingRecurring && (
        <EditRecurringModal
          transaction={editingRecurring}
          onClose={() => setEditingRecurring(null)}
          onSaved={() => setReloadKey((key) => key + 1)}
        />
      )}
      {editing && (
        <EditTransactionModal
          transaction={editing}
          onClose={() => setEditing(null)}
          onSaved={() => setReloadKey((key) => key + 1)}
        />
      )}
    </AppLayout>
  );
}
