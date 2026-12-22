// ============================================================================
// TRANSAÇÕES: tudo o que entrou e saiu no mês, agrupado por dia
// ============================================================================
// Busca, filtros (quem, categoria, conta, mês), os totais do que está na tela
// e a lista por dia. Tocar no lápis abre a edição de sempre. Transferências
// (cartão guardado, empréstimo, meta, entre contas) aparecem na lista mas não
// contam como receita nem despesa.
// Dados: /transactions?month= (até 500 por mês) e /groups/me (nomes).
// ============================================================================
import { bankName } from "../utils/bankName";
import { flowClass } from "../utils/flow";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryIcon } from "../components/CategoryIcon";
import { EditTransactionModal, type EditableTransaction } from "../components/EditTransactionModal";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { openReceipt } from "../components/ReceiptControl";
import { MonthPicker } from "../components/MonthPicker";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, parseLocalDate } from "../utils/format";
import { DATA_CHANGED_EVENT } from "../utils/pendingWrites";

interface TxRow extends EditableTransaction {
  categoryName: string | null;
  categoryEmoji: string | null;
  splitType: string;
  accountType: "personal" | "joint";
  loanId: string | null;
  securedCardId: string | null;
  transferKind: string | null;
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
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setRows(null);
    apiRequest<TxRow[]>(`/transactions?month=${month}&limit=500`, { token })
      .then((data) => alive && setRows(data))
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

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack">
        <div className="ui-page-head">
          <div>
            <h1>Transações</h1>
            <p>Tudo o que entrou e saiu, dia a dia.</p>
          </div>
          <div className="ui-page-head-actions">
            <MonthPicker value={month} onChange={setMonth} />
            <Link to="/transactions/new" className="btn btn-primary btn-compact">
              <Icon name="plus" />
              Adicionar
            </Link>
          </div>
        </div>

        <div className="ui-filters" role="search">
          <input
            type="search"
            aria-label="Buscar transações"
            placeholder="Buscar por nome, categoria ou marcação…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={`ui-filter-toggle${activeFilters > 0 ? " active" : ""}`}
            aria-expanded={showFilters}
            onClick={() => setShowFilters((open) => !open)}
          >
            <Icon name="chevron" />
            {activeFilters > 0 ? `Filtros (${activeFilters})` : "Filtros"}
          </button>
          {showFilters && (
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
            <option value="">Categorias</option>
            {categories.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <select aria-label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Contas</option>
            {(group?.accounts ?? []).map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
          {activeFilters > 0 && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setWho("");
                setCategoryId("");
                setAccountId("");
              }}
            >
              Limpar filtros
            </button>
          )}
          </>
          )}
        </div>

        <dl className="card ui-period" aria-label="Totais do período">
          <div>
            <dt>Entrou</dt>
            <dd className="is-good">{formatCurrency(totals.income)}</dd>
          </div>
          <div>
            <dt>Saiu</dt>
            <dd>{formatCurrency(totals.expense)}</dd>
          </div>
          <div>
            <dt>{totals.income < totals.expense ? "Faltou" : "Sobrou"}</dt>
            <dd>{formatCurrency(Math.abs(totals.income - totals.expense))}</dd>
          </div>
        </dl>

        {error && <p className="form-error">{error}</p>}
        {rows === null && !error && <p className="ui-muted">Carregando…</p>}
        {rows !== null && days.length === 0 && (
          <div className="card">
            <EmptyState art="receipt">{rows.length === 0 ? "Nada lançado neste mês ainda." : "Nada com esses filtros."}</EmptyState>
          </div>
        )}

        {days.map(([date, items]) => (
          <section key={date} className="ui-day" aria-label={dayLabel(date)}>
            <div className="ui-day-head">
              <span>
                <Icon name="file" /> {dayLabel(date)}
              </span>
              <small>
                {items.length} {items.length === 1 ? "transação" : "transações"}
              </small>
            </div>
            <div className="card">
              {items.map((tx) => (
                <div key={tx.id} className={`ui-tx${flowClass(tx)}`}>
                  <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
                  <span className="ui-tx-main">
                    <strong>
                      {bankName(tx.description)}
                      {tx.hasReceipt && (
                        <button
                          type="button"
                          className="ui-tx-clip link-button"
                          aria-label={`Ver comprovante de ${tx.description}`}
                          title="Ver comprovante"
                          onClick={() => openReceipt(token, tx.id).catch(() => setError("Não abriu o comprovante."))}
                        >
                          {" "}
                          <Icon name="file" />
                        </button>
                      )}
                    </strong>
                    <small>
                      {isTransfer(tx) ? "Transferência" : (tx.categoryName ?? "Sem categoria")}
                      {(tx.tags ?? []).length > 0 && ` · ${(tx.tags ?? []).map((tag) => `#${tag}`).join(" ")}`}
                    </small>
                  </span>
                  <span className={`ui-tx-meta ui-tx-who${tx.accountType === "joint" ? " is-shared" : ""}`}>
                    <Icon name={tx.accountType === "joint" ? "users" : "user"} />
                    {tx.accountType === "joint" ? "Compartilhado" : memberName(tx.payerId)}
                  </span>
                  <span className="ui-tx-meta ui-tx-account">
                    <Icon name="card" />
                    {accountName(tx.accountId)}
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                    <span className={`ui-tx-amount${tx.transactionType === "income" ? " is-income" : ""}`}>
                      {tx.transactionType === "income" ? "+ " : "- "}
                      {formatCurrency(Number(tx.amount))}
                    </span>
                    {tx.linkKind === "card_purchase" && tx.cardId ? (
                      <Link to={`/cards/${tx.cardId}/fatura`} className="ui-tx-edit" aria-label={`Ver ${tx.description} na fatura`} title="Ver na fatura">
                        <Icon name="card" />
                      </Link>
                    ) : (
                      !isTransfer(tx) && (
                        <button type="button" className="ui-tx-edit" aria-label={`Editar ${tx.description}`} onClick={() => setEditing(tx)}>
                          <Icon name="pencil" />
                        </button>
                      )
                    )}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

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
