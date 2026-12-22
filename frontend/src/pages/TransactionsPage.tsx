// ============================================================================
// TRANSAÇÕES: tudo o que entrou e saiu no mês, agrupado por dia
// ============================================================================
// Tocar na linha abre a folha com os detalhes e o que dá pra fazer (editar,
// repetir, ver comprovante, excluir). No celular: totais, busca e a lista, com
// os filtros atrás de um botão. No PC: a lista em colunas e, do lado, os
// totais e os filtros sempre à vista. Transferências
// (cartão guardado, empréstimo, meta, entre contas) aparecem na lista mas não
// contam como receita nem despesa.
// Dados: /transactions?month= (até 500 por mês) e /groups/me (nomes).
// ============================================================================
import { bankName } from "../utils/bankName";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryIcon } from "../components/CategoryIcon";
import { EditTransactionModal, type EditableTransaction } from "../components/EditTransactionModal";
import { EmptyState } from "../components/EmptyState";
import { useConfirm } from "../components/ConfirmDialog";
import { Icon, type IconName } from "../components/Icon";
import { openReceipt } from "../components/ReceiptControl";
import { MonthPicker } from "../components/MonthPicker";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/ToastProvider";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, parseLocalDate } from "../utils/format";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import {
  canDeleteFromStatement,
  canDeleteSecuredTransfer,
  deleteConfirmBody,
  isReadOnlyRow,
  linkedHint,
} from "../utils/linkedTransaction";
import { paymentMethodLabel } from "../utils/paymentMethod";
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
  cardId?: string | null;
  tags?: string[];
}

interface GroupResponse {
  accounts: { id: string; name: string; type: "personal" | "joint" }[];
  members: { id: string; displayName: string }[];
}

const isTransfer = (tx: TxRow) => Boolean(tx.loanId || tx.securedCardId || tx.transferKind);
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
  const [month, setMonth] = useState(currentMonthParam);
  const [rows, setRows] = useState<TxRow[] | null>(null);
  const [group, setGroup] = useState<GroupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [who, setWho] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [editing, setEditing] = useState<TxRow | null>(null);
  const [open, setOpen] = useState<TxRow | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setRows(null);
    apiRequest<TxRow[]>(`/transactions?month=${month}&limit=500`, { token })
      .then((data) => {
        if (!alive) return;
        // Excluído há pouco e ainda dando pra desfazer: não volta pra lista.
        setRows(data.filter((tx) => !isDeferredPending(`tx:${tx.id}`)));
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
        (!accountId || tx.accountId === accountId)
    );
  }, [rows, query, who, categoryId, accountId]);

  const activeFilters = [who, categoryId, accountId].filter(Boolean).length;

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
        <button type="button" className="ui-row" onClick={() => setOpen(tx)}>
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
        <div className="card tx-list">
          {days.map(([date, items]) => (
            <section key={date} aria-label={dayLabel(date)}>
              <h2>
                {dayLabel(date)}
                {items.length > 1 && spentOn(items) > 0 && <small>{formatCurrency(spentOn(items))}</small>}
              </h2>
              <ul className="ui-rows">{items.map(row)}</ul>
            </section>
          ))}
        </div>
      )}
    </>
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
            <div>{list}</div>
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
                <dd>{memberName(open.payerId)}{open.splitType === "equal" && ", dividido"}</dd>
              </div>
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
