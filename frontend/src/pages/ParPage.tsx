import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryDonutCard, type DonutSlice } from "../components/DashboardV2";
import { ParGoals, ParHero } from "../components/ParOverview";
import { Sheet } from "../components/Sheet";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { SplitStatusPill } from "../components/SplitStatusPill";
import { AppLayout } from "../layouts/AppLayout";
import { personColor } from "../utils/categoryColor";
import { currentMonthParam, formatCurrency, parseLocalDate } from "../utils/format";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { whenWritesSettled } from "../utils/pendingWrites";
import { paymentMethodLabel, type PaymentMethod } from "../utils/paymentMethod";
import { Icon } from "../components/Icon";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { CategoryIcon } from "../components/CategoryIcon";
import { EmptyState } from "../components/EmptyState";
import {
  canDeleteFromStatement,
  canDeleteSecuredTransfer,
  canMoveAccount,
  deleteConfirmBody,
  isReadOnlyRow,
  moveConfirm,
  type LinkKind,
} from "../utils/linkedTransaction";

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
  balance: number;
}

interface MemberRow {
  id: string;
  displayName: string;
}

interface GroupResponse {
  accounts: AccountRow[];
  members: MemberRow[];
}

interface TransactionListRow {
  id: string;
  description: string;
  amount: string;
  transactionType: "expense" | "income";
  occurredAt: string;
  payerId: string;
  accountId: string;
  paymentMethod: PaymentMethod | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  splitType: "none" | "equal" | "custom";
  isSettled: boolean;
  // Transferências (cartão garantido, empréstimo) são mexidas nas próprias
  // páginas -- sem editar/excluir aqui.
  securedCardId?: string | null;
  loanId?: string | null;
  // Dinheiro guardado numa meta (goalId) ou entre as suas contas: transferência.
  transferKind?: "goal" | "accounts" | null;
  goalId?: string | null;
  linkKind?: LinkKind | null;
  accountType: "personal" | "joint";
}

interface PayerSummaryRow {
  payerId: string;
  total: string;
}

interface CategorySummaryRow {
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  total: string;
}

interface SummaryResponse {
  byPayer: PayerSummaryRow[];
  byCategory: CategorySummaryRow[];
}

// Quantos lançamentos aparecem antes do "Ver mais".
const SHOWN_FIRST = 5;

const dayMonth = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });

interface BudgetResponse {
  budget: { capAmount: string } | null;
  spent: number;
}

interface BalanceRow {
  fromUserId: string;
  toUserId: string;
  amount: number;
}

interface BalanceResponse {
  balances: BalanceRow[];
}

export function ParPage() {
  const { user, token } = useAuth();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const cacheKey = (name: string) => `par:${name}:${user?.id ?? "anon"}`;

  const [group, setGroup] = useState<GroupResponse | null>(() => readCache(cacheKey("group")));
  const [summary, setSummary] = useState<SummaryResponse | null>(() => readCache(cacheKey("summary")));
  const [balance, setBalance] = useState<BalanceResponse | null>(() => readCache(cacheKey("balance")));
  const [budget, setBudget] = useState<BudgetResponse | null>(() => readCache(cacheKey("budget")));
  const [transactions, setTransactions] = useState<TransactionListRow[] | null>(() =>
    readCache(cacheKey("transactions"))
  );
  const [isLoading, setIsLoading] = useState(!group);
  const [editingTx, setEditingTx] = useState<TransactionListRow | null>(null);
  // As folhas que abrem por cima: um lançamento, os gastos de uma categoria e o acerto.
  const [openTxId, setOpenTxId] = useState<string | null>(null);
  const [slice, setSlice] = useState<DonutSlice | null>(null);
  const [isSettling, setIsSettling] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const month = currentMonthParam();
    // O extrato da conta conjunta precisa do id da conta conjunta, que
    // normalmente só vem do /groups/me -- mas essa conta quase nunca muda, então,
    // se já foi carregada uma vez (guardada em `group` de uma visita anterior),
    // reaproveita e dispara este pedido em paralelo com o resto, em vez de
    // esperar uma ida e volta nova ao /groups/me antes. Esse "espera o grupo,
    // depois busca o extrato" era exatamente o motivo de um lançamento recém
    // feito na "Nossa conta" demorar um pouco pra aparecer aqui.
    const sameGroup = sameGroupGuard();
    const knownJointAccountId = group?.accounts.find((a) => a.type === "joint")?.id;

    await whenWritesSettled();
    const groupPromise = apiRequest<GroupResponse>("/groups/me", { token });
    const summaryPromise = apiRequest<SummaryResponse>(`/transactions/summary?month=${month}`, { token });
    const balancePromise = apiRequest<BalanceResponse>("/transactions/balance", { token });
    const budgetPromise = apiRequest<BudgetResponse>(`/budgets/current?month=${month}`, { token });

    async function jointTransactions(): Promise<TransactionListRow[]> {
      const jointAccountId = knownJointAccountId ?? (await groupPromise).accounts.find((a) => a.type === "joint")?.id;
      if (!jointAccountId) return [];
      return apiRequest<TransactionListRow[]>(`/transactions?limit=50&accountId=${jointAccountId}`, { token });
    }

    const [groupRes, summaryRes, balanceRes, budgetRes, txRes] = await Promise.all([
      groupPromise,
      summaryPromise,
      balancePromise,
      budgetPromise,
      jointTransactions(),
    ]);

    if (!sameGroup()) return;
    setGroup(groupRes);
    setSummary(summaryRes);
    setBalance(balanceRes);
    setBudget(budgetRes);
    setTransactions(txRes.filter((row) => !isDeferredPending(`tx:${row.id}`)));
    writeCache(cacheKey("group"), groupRes);
    writeCache(cacheKey("summary"), summaryRes);
    writeCache(cacheKey("balance"), balanceRes);
    writeCache(cacheKey("budget"), budgetRes);
    writeCache(cacheKey("transactions"), txRes);
    setIsLoading(false);
  }

  useEffect(() => {
    load();
  }, [token]);

  // Apagar com Desfazer (ver utils/deferredDelete.ts): a linha sai da lista na
  // hora, e o pedido vai quando o tempo de desfazer acaba.
  // Era só seu (ex.: guardado num cartão criado como "Do grupo"): passa pra
  // sua conta pessoal sem apagar -- sai do Par e continua no seu Painel.
  async function handleMoveToPersonal(tx: TransactionListRow) {
    if (!(await confirm({ ...moveConfirm(tx, "personal"), tone: "primary" }))) return;
    setError(null);
    try {
      await apiRequest(`/transactions/${tx.id}/account`, { method: "PATCH", token, body: { to: "personal" } });
      showToast("Passou pra sua conta");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível passar pra sua conta");
    }
  }

  async function handleDelete(tx: TransactionListRow) {
    const confirmed = await confirm({
      title: `Excluir “${tx.description}”?`,
      body: deleteConfirmBody(tx, "da conta conjunta"),
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;

    setError(null);
    const snapshot = transactions;
    const key = `tx:${tx.id}`;
    setLeavingIds((current) => new Set(current).add(tx.id));
    window.setTimeout(() => {
      setTransactions((current) => current?.filter((row) => row.id !== tx.id) ?? current);
      setLeavingIds((current) => {
        const next = new Set(current);
        next.delete(tx.id);
        return next;
      });
    }, 280);
    scheduleDeferred(key, async () => {
      try {
        await apiRequest(`/transactions/${tx.id}`, { method: "DELETE", token });
        await load();
      } catch (err) {
        setTransactions(snapshot);
        setError(err instanceof ApiError ? err.message : "Não foi possível excluir");
      }
    });
    showToast(`“${tx.description}” excluído`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) setTransactions(snapshot);
      },
    });
  }

  // Atualização local da lista que o SplitStatusPill comanda direto (troca
  // otimista, desfeita se o pedido dele falhar) -- as chamadas de acertar e
  // reabrir estão naquele componente.
  function setTransactionSettled(transactionId: string, nextSettled: boolean) {
    setTransactions(
      (current) => current?.map((row) => (row.id === transactionId ? { ...row, isSettled: nextSettled } : row)) ?? current
    );
  }

  if (!group) {
    return (
      <AppLayout>
        <p className="loading-page">Carregando...</p>
      </AppLayout>
    );
  }

  const jointAccount = group.accounts.find((a) => a.type === "joint");

  // Ordem fixa: você primeiro, depois os outros ordenados pelo id, pra cor de
  // cada pessoa não ficar trocando entre carregamentos (a ordem da API não é
  // garantida).
  const others = group.members.filter((m) => m.id !== user?.id).sort((a, b) => a.id.localeCompare(b.id));
  const orderedMembers = user ? [{ id: user.id, displayName: "Você" }, ...others] : others;

  function memberName(userId: string) {
    if (userId === user?.id) return "Você";
    return group?.members.find((m) => m.id === userId)?.displayName ?? "Alguém do grupo";
  }

  const spentByUser = (userId: string | undefined) =>
    userId ? summary?.byPayer.find((row) => row.payerId === userId)?.total ?? "0" : "0";

  const cap = budget?.budget ? Number(budget.budget.capAmount) : null;
  const spent = budget?.spent ?? 0;
  const rawPercent = cap ? Math.round((spent / cap) * 100) : 0;
  const budgetPercent = Math.min(100, rawPercent);
  const budgetSeverity = rawPercent >= 100 ? "over" : rawPercent >= 80 ? "warning" : "";

  const payers = orderedMembers.map((member, index) => ({
    ...member,
    total: Number(spentByUser(member.id)),
    color: personColor(index),
  }));
  const paidTotal = payers.reduce((sum, payer) => sum + payer.total, 0);
  const isGroup = orderedMembers.length > 1;

  const categories = (summary?.byCategory ?? []).map((row) => ({ name: row.categoryName ?? "Sem categoria", total: Number(row.total) }));
  const balances = balance?.balances ?? [];
  const openTx = transactions?.find((tx) => tx.id === openTxId) ?? null;
  const openSplits = transactions?.filter((tx) => tx.splitType === "equal" && !tx.isSettled) ?? [];
  const isSpend = (tx: TransactionListRow) =>
    tx.transactionType === "expense" && !tx.transferKind && !tx.securedCardId && !tx.loanId && tx.occurredAt.startsWith(currentMonthParam());
  const sliceRows = slice ? (transactions ?? []).filter((tx) => isSpend(tx) && slice.names.includes(tx.categoryName ?? "Sem categoria")) : [];

  function settleText(row: BalanceRow) {
    if (row.fromUserId === user?.id) return `Você deve pra ${memberName(row.toUserId)}`;
    if (row.toUserId === user?.id) return `${memberName(row.fromUserId)} te deve`;
    return `${memberName(row.fromUserId)} deve pra ${memberName(row.toUserId)}`;
  }

  function pill(tx: TransactionListRow) {
    return (
      <SplitStatusPill
        token={token}
        transactionId={tx.id}
        totalAmount={Number(tx.amount)}
        isSettled={tx.isSettled}
        onOptimisticChange={(next) => setTransactionSettled(tx.id, next)}
        onSettled={() => load()}
        onError={(message) => {
          // O aviso fica na tela, atrás da folha: fecha pra ele aparecer.
          setIsSettling(false);
          setOpenTxId(null);
          setError(message);
        }}
      />
    );
  }

  function signed(tx: TransactionListRow) {
    return `${tx.transactionType === "income" ? "+" : "-"}${formatCurrency(Number(tx.amount))}`;
  }

  // Linha simples: tocar abre o lançamento, com o que dá pra fazer com ele.
  function row(tx: TransactionListRow) {
    return (
      <li key={tx.id} className={leavingIds.has(tx.id) ? "is-leaving" : undefined}>
        <button
          type="button"
          className="ui-row"
          onClick={() => {
            setSlice(null);
            setOpenTxId(tx.id);
          }}
        >
          <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
          <span className="ui-row-text">
            <strong>{tx.description}</strong>
            <small>
              {memberName(tx.payerId)}, {dayMonth(tx.occurredAt)}
            </small>
          </span>
          <b className={tx.transactionType === "income" ? "is-income" : undefined}>{signed(tx)}</b>
        </button>
      </li>
    );
  }

  // Fecha a folha antes de pedir a confirmação ou abrir a edição.
  function act(action: () => void) {
    setOpenTxId(null);
    action();
  }

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack">
        <ParHero jointBalance={jointAccount?.balance ?? 0}>
          {isGroup &&
            balance &&
            (balances.length === 0 ? (
              <p className="arc-hero-pill">
                <Icon name="check" />
                <span>Tudo acertado. Ninguém deve nada.</span>
              </p>
            ) : (
              balances.map((item) => (
                <button key={`${item.fromUserId}_${item.toUserId}`} type="button" className="arc-hero-pill" onClick={() => setIsSettling(true)}>
                  <Icon name="users" />
                  <span>
                    <span>{settleText(item)}</span> <b>{formatCurrency(item.amount)}</b>
                  </span>
                  <Icon name="chevron" className="icon is-right" />
                </button>
              ))
            ))}
        </ParHero>
        {isLoading && <p className="refresh-note">Atualizando...</p>}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        {isGroup && paidTotal > 0 && (
          <section className="ui-sec" aria-label="Quem pagou o quê">
            <div className="ui-sec-head">
              <h2>Quem pagou este mês</h2>
            </div>
            <div className="card">
              <ul className="ui-payers">
                {payers.map((payer) => (
                  <li key={payer.id}>
                    <small>
                      <i style={{ background: payer.color }} />
                      {payer.displayName}
                    </small>
                    <strong>{formatCurrency(payer.total)}</strong>
                  </li>
                ))}
              </ul>
              <div className="split-bar" aria-hidden="true">
                {payers
                  .filter((payer) => payer.total > 0)
                  .map((payer) => (
                    <span key={payer.id} style={{ flexGrow: payer.total, background: payer.color }} />
                  ))}
              </div>
            </div>
          </section>
        )}

        <section className="ui-sec" aria-label="Gastos do mês">
          <div className="ui-sec-head">
            <h2>Gastos do mês</h2>
          </div>
          <CategoryDonutCard rows={categories} total={categories.reduce((sum, item) => sum + item.total, 0)} onPick={setSlice}>
            <div className="ui-budget-line">
              <p>
                <span>Orçamento do mês</span>
                {cap ? (
                  <b>{budgetSeverity === "over" ? "Passou do limite" : `${rawPercent}% usado`}</b>
                ) : (
                  <Link to="/account">Definir teto</Link>
                )}
              </p>
              {cap && (
                <>
                  <span className={`ui-bar${budgetSeverity === "over" ? " is-bad" : budgetSeverity === "warning" ? " is-warn" : ""}`}>
                    <i style={{ width: `${budgetPercent}%` }} />
                  </span>
                  <small>
                    {spent > cap
                      ? `${formatCurrency(spent - cap)} acima de ${formatCurrency(cap)}`
                      : `Ainda dá pra gastar ${formatCurrency(cap - spent)}`}
                  </small>
                </>
              )}
            </div>
          </CategoryDonutCard>
        </section>

        <ParGoals />

        <section className="ui-sec" aria-label="Últimos lançamentos">
          <div className="ui-sec-head">
            <h2>Últimos lançamentos</h2>
            <Link to="/transactions/new">
              <Icon name="plus" /> Lançar
            </Link>
          </div>
          <div className="card">
            {transactions && transactions.length === 0 && (
              <EmptyState
                art="heart"
                action={
                  <Link to="/transactions/new" className="btn btn-primary btn-sm">
                    Lançar um gasto
                  </Link>
                }
              >
                Nada lançado ainda. Lancem o primeiro gasto juntos.
              </EmptyState>
            )}
            <ul className="ui-rows">{(showAll ? transactions : transactions?.slice(0, SHOWN_FIRST))?.map(row)}</ul>
            {!showAll && transactions && transactions.length > SHOWN_FIRST && (
              <button type="button" className="ui-more" onClick={() => setShowAll(true)}>
                Ver mais {transactions.length - SHOWN_FIRST}
              </button>
            )}
          </div>
        </section>
      </div>

      {slice && (
        <Sheet onClose={() => setSlice(null)} labelledBy="slice-title">
          <div className="ui-detail">
            <h2 id="slice-title">{slice.name}</h2>
            <strong className="ui-detail-value">{formatCurrency(slice.total)}</strong>
            <ul className="ui-rows">{sliceRows.map(row)}</ul>
            <Link to="/transacoes" className="ui-more">
              Ver tudo em Transações
            </Link>
          </div>
        </Sheet>
      )}

      {isSettling && (
        <Sheet onClose={() => setIsSettling(false)} labelledBy="settle-title">
          <div className="ui-detail">
            <h2 id="settle-title">Acerto entre vocês</h2>
            {balances.length === 0 ? (
              <p>Tudo acertado.</p>
            ) : (
              balances.map((item) => (
                <p key={`${item.fromUserId}_${item.toUserId}`}>
                  {settleText(item)} <b>{formatCurrency(item.amount)}</b>
                </p>
              ))
            )}
            <p className="ui-muted">Toque em “Em aberto” quando acertarem o gasto.</p>
            <ul className="ui-rows">
              {openSplits.map((tx) => (
                <li key={tx.id} className="ui-row">
                  <span className="ui-row-text">
                    <strong>{tx.description}</strong>
                    <small>
                      {memberName(tx.payerId)} pagou {formatCurrency(Number(tx.amount))}, {dayMonth(tx.occurredAt)}
                    </small>
                  </span>
                  {pill(tx)}
                </li>
              ))}
            </ul>
          </div>
        </Sheet>
      )}

      {openTx && (
        <Sheet onClose={() => setOpenTxId(null)} labelledBy="tx-title">
          <div className="ui-detail">
            <h2 id="tx-title">{openTx.description}</h2>
            <strong className="ui-detail-value">{signed(openTx)}</strong>
            <p className="ui-muted">
              {memberName(openTx.payerId)}, {dayMonth(openTx.occurredAt)}. {openTx.categoryName ?? "Sem categoria"}
              {openTx.paymentMethod && `, ${paymentMethodLabel(openTx.paymentMethod)}`}.
            </p>
            {openTx.splitType === "equal" && (
              <p className="ui-detail-split">
                <span>Dividido entre vocês</span>
                {pill(openTx)}
              </p>
            )}
            <div className="ui-actions">
              {!isReadOnlyRow(openTx) && (
                <button type="button" onClick={() => act(() => setEditingTx(openTx))}>
                  <Icon name="pencil" /> Editar
                </button>
              )}
              {canMoveAccount(openTx) && (
                <button type="button" onClick={() => act(() => void handleMoveToPersonal(openTx))}>
                  <Icon name="user" /> Passar pra minha conta
                </button>
              )}
              {((!isReadOnlyRow(openTx) && canDeleteFromStatement(openTx)) || canDeleteSecuredTransfer(openTx)) && (
                <button type="button" className="is-danger" onClick={() => act(() => void handleDelete(openTx))}>
                  <Icon name="trash" /> Excluir
                </button>
              )}
            </div>
          </div>
        </Sheet>
      )}

      {editingTx && (
        <EditTransactionModal
          transaction={editingTx}
          onClose={() => setEditingTx(null)}
          onSaved={load}
        />
      )}
    </AppLayout>
  );
}
