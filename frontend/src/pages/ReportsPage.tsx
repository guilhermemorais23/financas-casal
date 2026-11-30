import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { apiDownload, apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryBars } from "../components/CategoryBars";
import { EditRecurringModal } from "../components/EditRecurringModal";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { ExportMenu } from "../components/ExportMenu";
import { ImportStatementModal } from "../components/ImportStatementModal";
import { Icon } from "../components/Icon";
import { MonthPicker } from "../components/MonthPicker";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { repeatHref } from "../utils/quickEntry";
import { SplitStatusPill } from "../components/SplitStatusPill";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { AppLayout } from "../layouts/AppLayout";
import { categoryColor } from "../utils/categoryColor";
import { currentMonthParam, formatCurrency, groupByDay, monthLongName, previousMonthParam } from "../utils/format";
import { CategoryDonutCard, Delta, IncomeExpenseBars, Kpi, PeopleSpendCard } from "../components/DashboardV2";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { printMonthReport } from "../utils/printReport";
import { DATA_CHANGED_EVENT, whenWritesSettled } from "../utils/pendingWrites";
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel, type PaymentMethod } from "../utils/paymentMethod";
import { initialOf } from "../utils/initial";
import { canDeleteFromStatement, canDeleteSecuredTransfer, deleteConfirmBody, deleteLinkedNote, isReadOnlyRow, linkedHint, type LinkKind } from "../utils/linkedTransaction";
import { NoPaymentModal } from "../components/NoPaymentModal";
import { CategoryIcon } from "../components/CategoryIcon";
import { EmptyState } from "../components/EmptyState";

interface CategorySummaryRow {
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  total: string;
}

interface SummaryResponse {
  total: string;
  byCategory: CategorySummaryRow[];
}

interface MonthlyTotalPoint {
  month: string;
  income: string;
  expense: string;
}

interface YearlySummaryResponse {
  year: number;
  months: MonthlyTotalPoint[];
  totalIncome: string;
  totalExpense: string;
}

interface TransactionListRow {
  id: string;
  description: string;
  amount: string;
  transactionType: "expense" | "income";
  occurredAt: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  isPrivate: boolean;
  recurringGroupId: string | null;
  splitType: "none" | "equal" | "custom";
  isSettled: boolean;
  // Guardar/resgatar de um cartão com limite garantido -- controlado pelo
  // próprio cartão, então o extrato mostra sem editar nem apagar.
  securedCardId?: string | null;
  loanId?: string | null;
  // Dinheiro guardado numa meta (goalId) ou entre as suas contas: transferência.
  transferKind?: "goal" | "accounts" | null;
  goalId?: string | null;
  linkKind?: LinkKind | null;
  accountId: string;
  accountType: "personal" | "joint";
  paymentMethod: PaymentMethod | null;
  payerId: string;
}

type GroupMode = "day" | "category" | "payment";

interface TxGroup {
  key: string;
  label: string;
  icon: string | null;
  items: TransactionListRow[];
  expense: number;
  income: number;
}

function makeGroup(key: string, label: string, icon: string | null, items: TransactionListRow[]): TxGroup {
  let expense = 0;
  let income = 0;
  for (const tx of items) {
    if (tx.transactionType === "income") income += Number(tx.amount);
    else expense += Number(tx.amount);
  }
  return { key, label, icon, items, expense, income };
}

// Uma seção que abre e fecha por dia / categoria / forma de pagamento, cada
// uma com a sua contagem e subtotal -- um mês com centenas de lançamentos
// vira primeiro um punhado de cabeçalhos, e os detalhes quando a pessoa
// quiser.
function buildGroups(rows: TransactionListRow[], mode: GroupMode): TxGroup[] {
  if (mode === "day") {
    return groupByDay(rows).map((group) => makeGroup(group.label, group.label, null, group.items));
  }
  const buckets = new Map<string, TransactionListRow[]>();
  for (const tx of rows) {
    const key = mode === "category" ? (tx.categoryId ?? "none") : (tx.paymentMethod ?? "none");
    const bucket = buckets.get(key);
    if (bucket) bucket.push(tx);
    else buckets.set(key, [tx]);
  }
  return [...buckets.entries()]
    .map(([key, items]) => {
      if (mode === "category") {
        return makeGroup(key, items[0].categoryName ?? "Sem categoria", initialOf(items[0].categoryName), items);
      }
      const option = PAYMENT_METHOD_OPTIONS.find((o) => o.value === key);
      return makeGroup(key, option?.label ?? "Não informado", "", items);
    })
    .sort((a, b) => b.expense - a.expense || b.income - a.income);
}

export function ReportsPage() {
  const navigate = useNavigate();
  const { user, token } = useAuth();
  // Nomes de quem é do grupo (card "Gastos por pessoa").
  const [memberNames, setMemberNames] = useState<Record<string, string>>({});
  useEffect(() => {
    apiRequest<{ members: { id: string; displayName: string }[] }>("/groups/me", { token })
      .then((group) => setMemberNames(Object.fromEntries(group.members.map((m) => [m.id, m.displayName]))))
      .catch(() => setMemberNames({}));
  }, [token]);
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [isExporting, setIsExporting] = useState(false);
  const cacheKey = (name: string, forMonth: string) => `reports:${name}:${forMonth}:${user?.id ?? "anon"}`;

  // O mesmo mês guardado na URL da DashboardPage, pra os widgets do menu
  // lateral do AppLayout seguirem o mês visto aqui, e não o mês atual de
  // verdade.
  const [searchParams, setSearchParams] = useSearchParams();
  const month = searchParams.get("month") ?? currentMonthParam();
  function setMonth(nextMonth: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("month", nextMonth);
      return next;
    });
  }
  const [summary, setSummary] = useState<SummaryResponse | null>(() => readCache(cacheKey("summary", month)));
  const [transactions, setTransactions] = useState<TransactionListRow[] | null>(() =>
    readCache(cacheKey("transactions", month))
  );
  const [isLoading, setIsLoading] = useState(!summary);
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set());
  // Selecionar vários pra excluir (um dia inteiro ou à mão).
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [editingTx, setEditingTx] = useState<TransactionListRow | null>(null);
  const [editingRecurringTx, setEditingRecurringTx] = useState<TransactionListRow | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [groupBy, setGroupBy] = useState<GroupMode>("day");
  const [typeFilter, setTypeFilter] = useState<"expense" | "income" | null>(null);
  const [paymentFilter, setPaymentFilter] = useState<PaymentMethod | "none" | null>(null);
  const [isNoPaymentOpen, setIsNoPaymentOpen] = useState(false);
  const [accountFilter, setAccountFilter] = useState<"personal" | "joint" | null>(null);
  // Aberto/fechado de cada grupo que a pessoa mudou à mão; o que não está aqui
  // usa o padrão do isGroupOpen abaixo.
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const [showYearly, setShowYearly] = useState(true);
  const [isImportOpen, setIsImportOpen] = useState(false);
  // Gasto total do mês anterior, só pra escrever a frase de uma linha embaixo
  // dos números ("gastou X% menos que em agosto").
  const [prevExpenseTotal, setPrevExpenseTotal] = useState<number | null>(null);

  const [selectedYear, setSelectedYear] = useState(() => Number(month.slice(0, 4)));
  const [yearSummary, setYearSummary] = useState<YearlySummaryResponse | null>(() =>
    readCache(`reports:year:${selectedYear}:${user?.id ?? "anon"}`)
  );

  useEffect(() => {
    // Fechado por padrão -- não busca um ano inteiro até a seção ser aberta.
    if (!showYearly) return;
    const yearCacheKey = `reports:year:${selectedYear}:${user?.id ?? "anon"}`;
    const cached = readCache<YearlySummaryResponse>(yearCacheKey);
    if (cached) setYearSummary(cached);
    const sameGroup = sameGroupGuard();
    apiRequest<YearlySummaryResponse>(`/transactions/summary/year?year=${selectedYear}&scope=visible`, { token })
      .then((res) => {
        if (!sameGroup()) return;
        setYearSummary(res);
        writeCache(yearCacheKey, res);
      })
      .catch(() => {
        // Widget de melhor esforço -- se a busca falhar, fica o que já estava (do
        // cache ou null) em vez de mostrar uma faixa de erro.
      });
  }, [token, selectedYear, showYearly]);

  // O mês na tela agora. Uma resposta que chega depois de a pessoa ter trocado
  // de mês só vai pro cache, não pra tela (o mesmo cuidado do Painel).
  const activeMonthRef = useRef(month);
  activeMonthRef.current = month;

  async function load(selectedMonth: string, options?: { silent?: boolean }) {
    const sameGroup = sameGroupGuard();
    const isActive = () => selectedMonth === activeMonthRef.current;
    if (!options?.silent) {
      setIsLoading(true);
      setError(null);
    }
    const cached = readCache<SummaryResponse>(cacheKey("summary", selectedMonth));
    if (cached) {
      setSummary(cached);
      setTransactions(readCache(cacheKey("transactions", selectedMonth)));
    } else if (!options?.silent) {
      // Sem nada guardado deste mês: não deixa o mês anterior na tela com o
      // nome do mês novo enquanto carrega.
      setSummary(null);
      setTransactions(null);
    }
    try {
      await whenWritesSettled();
      const [summaryRes, txRes] = await Promise.all([
        apiRequest<SummaryResponse>(`/transactions/summary?month=${selectedMonth}&scope=visible`, { token }),
        apiRequest<TransactionListRow[]>(`/transactions?limit=500&month=${selectedMonth}`, { token }),
      ]);
      if (!sameGroup()) return;
      writeCache(cacheKey("summary", selectedMonth), summaryRes);
      writeCache(cacheKey("transactions", selectedMonth), txRes);
      if (!isActive()) return;
      setSummary(summaryRes);
      setTransactions(txRes.filter((row) => !isDeferredPending(`tx:${row.id}`)));
      setError(null);
    } catch (err) {
      if (isActive()) setError(err instanceof ApiError ? err.message : "Não foi possível carregar os relatórios");
    } finally {
      if (isActive()) setIsLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    apiRequest<SummaryResponse>(`/transactions/summary?month=${previousMonthParam(month)}&scope=visible`, { token })
      .then((res) => {
        if (!cancelled) setPrevExpenseTotal(Number(res.total));
      })
      .catch(() => {
        if (!cancelled) setPrevExpenseTotal(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, month]);

  useEffect(() => {
    const refetch = () => void load(month, { silent: true });
    window.addEventListener(DATA_CHANGED_EVENT, refetch);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, refetch);
  }, [token, month]);

  useEffect(() => {
    load(month);
    setSelectedCategoryId(null);
    setGroupOverrides({});
  }, [token, month]);

  async function handleExport() {
    setIsExporting(true);
    setError(null);
    try {
      await apiDownload(`/transactions/export?month=${month}`, token, `par-transacoes-${month}.csv`);
      showToast("CSV baixado");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível exportar");
    } finally {
      setIsExporting(false);
    }
  }

  // A mesma rota, só que sem ?month= -- o exportTransactionsForUser já trata
  // mês ausente como "sem filtro de data" (até 10 mil linhas, muito acima do
  // que qualquer grupo teria de verdade).
  async function handleExportAll() {
    setIsExporting(true);
    setError(null);
    try {
      await apiDownload("/transactions/export", token, "par-transacoes-tudo.csv");
      showToast("CSV baixado");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível exportar");
    } finally {
      setIsExporting(false);
    }
  }

  function handlePdf() {
    if (!transactions || !summary) return;
    const opened = printMonthReport({
      title: `${monthLongName(month)} de ${month.slice(0, 4)}`,
      ownerName: user?.displayName ?? "",
      incomeTotal,
      expenseTotal,
      categories: summary.byCategory.map((row) => ({
        label: row.categoryName ?? "Sem categoria",
        emoji: row.categoryEmoji,
        value: Number(row.total),
      })),
      rows: transactions
        .slice()
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .map((tx) => ({
          occurredAt: tx.occurredAt,
          description: tx.description,
          categoryLabel: tx.categoryName ?? "Sem categoria",
          amount: Number(tx.amount),
          transactionType: tx.transactionType,
        })),
    });
    if (opened) showToast("PDF pronto pra salvar", { variant: "info", description: "Na impressão, escolha “Salvar como PDF”" });
    else setError("O navegador bloqueou a janela do PDF. Libere pop-ups para este site e tente de novo.");
  }

  async function handleShare() {
    setError(null);
    try {
      const share = await apiRequest<{ id: string; expiresAt: string }>("/shares", {
        method: "POST",
        token,
        body: { month },
      });
      const url = `${window.location.origin}/r/${share.id}`;
      let copied = true;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        copied = false;
      }
      showToast(copied ? "Link copiado" : "Link criado", {
        description: copied ? "Vale por 7 dias" : url,
        actionLabel: "Revogar",
        durationMs: copied ? 6000 : 12000,
        onAction: () => {
          apiRequest(`/shares/${share.id}`, { method: "DELETE", token })
            .then(() => showToast("Link revogado"))
            .catch(() => showToast("Não foi possível revogar o link", { variant: "error" }));
        },
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar o link");
    }
  }

  // Atualização local imediata de uma linha removida (animação de saída,
  // depois sai da lista, e a fatia da categoria diminui) -- o servidor
  // confirma em segundo plano, nada aqui espera a rede.
  function removeLocally(tx: TransactionListRow) {
    const amount = Number(tx.amount);
    setLeavingIds((current) => new Set(current).add(tx.id));
    window.setTimeout(() => {
      setTransactions((current) => current?.filter((row) => row.id !== tx.id) ?? current);
      setLeavingIds((current) => {
        const next = new Set(current);
        next.delete(tx.id);
        return next;
      });
    }, 280);
    if (tx.transactionType === "expense") {
      setSummary((current) =>
        current
          ? {
              total: String(Math.max(0, Number(current.total) - amount)),
              byCategory: current.byCategory
                .map((row) =>
                  row.categoryId === tx.categoryId
                    ? { ...row, total: String(Math.max(0, Number(row.total) - amount)) }
                    : row
                )
                .filter((row) => Number(row.total) > 0),
            }
          : current
      );
    }
  }

  // Transferência, reembolso e lista de compras: não entram na seleção (só dá
  // pra desfazer pela tela que criou). Parcela de dívida e fatura paga
  // entram: excluir desfaz na origem.
  const isLocked = (tx: TransactionListRow) => isReadOnlyRow(tx) || !canDeleteFromStatement(tx);

  function toggleSelected(tx: TransactionListRow) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(tx.id)) next.delete(tx.id);
      else next.add(tx.id);
      return next;
    });
  }

  function selectGroup(items: TransactionListRow[]) {
    setSelecting(true);
    setSelectedIds((current) => {
      const next = new Set(current);
      const free = items.filter((tx) => !isLocked(tx));
      const allIn = free.length > 0 && free.every((tx) => next.has(tx.id));
      for (const tx of free) {
        if (allIn) next.delete(tx.id);
        else next.add(tx.id);
      }
      return next;
    });
  }

  const isGroupSelected = (items: TransactionListRow[]) =>
    selecting && items.filter((tx) => !isLocked(tx)).every((tx) => selectedIds.has(tx.id));

  function stopSelecting() {
    setSelecting(false);
    setSelectedIds(new Set());
  }

  const selectedRows = useMemo(
    () => (transactions ?? []).filter((tx) => selectedIds.has(tx.id)),
    [transactions, selectedIds]
  );
  const selectedTotal = selectedRows.reduce((sum, tx) => sum + (tx.transactionType === "income" ? 0 : Number(tx.amount)), 0);

  async function handleBulkDelete() {
    const rows = selectedRows;
    if (rows.length === 0) return;
    const linkedCount = rows.filter((tx) => deleteLinkedNote(tx)).length;
    const confirmed = await confirm({
      title: `Excluir ${rows.length} ${rows.length === 1 ? "lançamento" : "lançamentos"}?`,
      body: [
        "Saem do extrato e dos totais do mês.",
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
    const snapshot = { transactions, summary };
    const key = `bulk:${Date.now()}`;
    const targetMonth = month;
    rows.forEach((tx) => removeLocally(tx));
    stopSelecting();
    scheduleDeferred(key, async () => {
      try {
        const result = await apiRequest<{ deleted: number; skipped: { id: string; reason: string }[] }>("/transactions/bulk-delete", {
          method: "POST",
          token,
          body: { transactionIds: rows.map((tx) => tx.id) },
        });
        if (result.skipped.length > 0) {
          setError(
            `${result.skipped.length} ${result.skipped.length === 1 ? "lançamento não pôde" : "lançamentos não puderam"} ser excluído${
              result.skipped.length === 1 ? "" : "s"
            } (reembolso, lista de compras ou de outra pessoa).`
          );
        }
        await load(targetMonth, { silent: true });
      } catch (err) {
        setTransactions(snapshot.transactions);
        setSummary(snapshot.summary);
        setError(err instanceof ApiError ? err.message : "Não foi possível excluir");
      }
    });
    showToast(`${rows.length} ${rows.length === 1 ? "lançamento excluído" : "lançamentos excluídos"}`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) {
          setTransactions(snapshot.transactions);
          setSummary(snapshot.summary);
        }
      },
    });
  }

  // Apagar com Desfazer: o pedido só sai quando o tempo de desfazer acaba
  // (utils/deferredDelete.ts), então desfazer nunca recria nada.
  async function handleDelete(tx: TransactionListRow) {
    const confirmed = await confirm({
      title: `Excluir “${tx.description}”?`,
      body: deleteConfirmBody(tx),
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;

    setError(null);
    const snapshot = { transactions, summary };
    const key = `tx:${tx.id}`;
    const targetMonth = month;
    removeLocally(tx);
    scheduleDeferred(key, async () => {
      try {
        await apiRequest(`/transactions/${tx.id}`, { method: "DELETE", token });
        await load(targetMonth, { silent: true });
      } catch (err) {
        setTransactions(snapshot.transactions);
        setSummary(snapshot.summary);
        setError(err instanceof ApiError ? err.message : "Não foi possível excluir");
      }
    });
    showToast(`“${tx.description}” excluído`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) {
          setTransactions(snapshot.transactions);
          setSummary(snapshot.summary);
        }
      },
    });
  }

  async function handleCancelRecurring(tx: TransactionListRow) {
    const confirmed = await confirm({
      title: `Cancelar a recorrência de “${tx.description}”?`,
      body: "Este lançamento e os dos próximos meses somem. Os que já aconteceram continuam no extrato.",
      confirmLabel: "Cancelar recorrência",
    });
    if (!confirmed) return;

    setError(null);
    const snapshot = { transactions, summary };
    removeLocally(tx);
    try {
      await apiRequest(`/transactions/${tx.id}/recurring`, { method: "DELETE", token });
      showToast("Recorrência cancelada");
      await load(month, { silent: true });
    } catch (err) {
      setTransactions(snapshot.transactions);
      setSummary(snapshot.summary);
      setError(err instanceof ApiError ? err.message : "Não foi possível cancelar a recorrência");
    }
  }

  // Atualização local da lista que o SplitStatusPill comanda direto (troca
  // otimista, desfeita se o pedido dele falhar) -- as chamadas de acertar e
  // reabrir estão naquele componente.
  function setTransactionSettled(transactionId: string, nextSettled: boolean) {
    setTransactions(
      (current) => current?.map((row) => (row.id === transactionId ? { ...row, isSettled: nextSettled } : row)) ?? current
    );
  }

  // Quantos lançamentos do mês tem cada forma (os filtros mostram o número).
  const paymentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const tx of transactions ?? []) {
      if (tx.securedCardId || tx.loanId || tx.transferKind) continue;
      const key = tx.paymentMethod ?? "none";
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [transactions]);

  const visibleTransactions = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return (transactions ?? []).filter((tx) => {
      if (selectedCategoryId) {
        const matchesCategory = selectedCategoryId === "none" ? tx.categoryId === null : tx.categoryId === selectedCategoryId;
        if (!matchesCategory) return false;
      }
      if (typeFilter && tx.transactionType !== typeFilter) return false;
      if (paymentFilter && (tx.paymentMethod ?? "none") !== paymentFilter) return false;
      if (accountFilter && tx.accountType !== accountFilter) return false;
      if (normalizedQuery && !tx.description.toLowerCase().includes(normalizedQuery)) return false;
      return true;
    });
  }, [transactions, selectedCategoryId, searchQuery, typeFilter, paymentFilter, accountFilter]);
  const hasActiveFilter =
    selectedCategoryId !== null ||
    typeFilter !== null ||
    paymentFilter !== null ||
    accountFilter !== null ||
    searchQuery.trim() !== "";
  const groups = useMemo(() => buildGroups(visibleTransactions, groupBy), [visibleTransactions, groupBy]);
  const visibleTotals = useMemo(() => makeGroup("all", "", null, visibleTransactions), [visibleTransactions]);
  // Padrão: com filtro ligado, os resultados são poucos e a ideia é lê-los --
  // tudo aberto. Sem filtro, só os 3 dias mais recentes começam abertos, e as
  // visões por categoria e por forma de pagamento começam fechadas, pra o que
  // se vê primeiro serem os subtotais.
  function isGroupOpen(group: TxGroup, index: number): boolean {
    const override = groupOverrides[`${groupBy}:${group.key}`];
    if (override !== undefined) return override;
    return hasActiveFilter || (groupBy === "day" && index < 3);
  }
  function toggleGroup(group: TxGroup, index: number) {
    setGroupOverrides((current) => ({ ...current, [`${groupBy}:${group.key}`]: !isGroupOpen(group, index) }));
  }
  function setAllGroups(open: boolean) {
    setGroupOverrides(Object.fromEntries(groups.map((group) => [`${groupBy}:${group.key}`, open])));
  }
  const selectedCategoryLabel = selectedCategoryId
    ? summary?.byCategory.find((row) => (row.categoryId ?? "none") === selectedCategoryId)
    : null;
  // Guardar/resgatar no cartão garantido não é receita nem gasto, mas tirou
  // (ou devolveu) dinheiro da conta -- fica separado, pra Entrada e Saída
  // baterem com as categorias e o Saldo continuar fechando.
  const { incomeTotal, expenseTotal, savedInCards, lentOut } = useMemo(() => {
    let income = 0;
    let expense = 0;
    let saved = 0;
    let lent = 0;
    for (const tx of transactions ?? []) {
      const amount = Number(tx.amount);
      // Entre as suas contas: o dinheiro continua seu, fica fora dos totais.
      if (tx.transferKind === "accounts") continue;
      if (tx.securedCardId || tx.transferKind === "goal") saved += tx.transactionType === "expense" ? amount : -amount;
      else if (tx.loanId) lent += tx.transactionType === "expense" ? amount : -amount;
      else if (tx.transactionType === "income") income += amount;
      else expense += amount;
    }
    return { incomeTotal: income, expenseTotal: expense, savedInCards: saved, lentOut: lent };
  }, [transactions]);
  const monthBalance = incomeTotal - expenseTotal - savedInCards - lentOut;
  // Quanto cada pessoa pagou do que saiu no mês (sem transferências).
  const peopleSpend = useMemo(() => {
    const byPayer = new Map<string, number>();
    for (const tx of transactions ?? []) {
      if (tx.transactionType !== "expense" || tx.loanId || tx.securedCardId || tx.transferKind) continue;
      byPayer.set(tx.payerId, (byPayer.get(tx.payerId) ?? 0) + Number(tx.amount));
    }
    return [...byPayer.entries()]
      .map(([id, total]) => ({ id, total, name: id === user?.id ? "Você" : (memberNames[id] ?? "Alguém do grupo") }))
      .sort((a, b) => b.total - a.total);
  }, [transactions, memberNames, user?.id]);
  const pieSlices = useMemo(
    () =>
      (summary?.byCategory ?? []).map((row) => ({
        id: row.categoryId ?? "none",
        label: row.categoryName ?? "Sem categoria",
        emoji: row.categoryEmoji,
        value: Number(row.total),
        color: categoryColor(row.categoryId),
      })),
    [summary]
  );

  const insight = useMemo(() => {
    if (!summary || expenseTotal <= 0) return null;
    const parts: string[] = [];
    if (prevExpenseTotal && prevExpenseTotal > 0) {
      const change = Math.round(((expenseTotal - prevExpenseTotal) / prevExpenseTotal) * 100);
      const prevName = monthLongName(previousMonthParam(month));
      if (change === 0) parts.push(`Você gastou o mesmo que em ${prevName}.`);
      else parts.push(`Você gastou ${Math.abs(change)}% ${change < 0 ? "menos" : "mais"} que em ${prevName}.`);
    }
    const top = summary.byCategory.slice().sort((a, b) => Number(b.total) - Number(a.total))[0];
    if (top && Number(top.total) > 0) {
      parts.push(`${top.categoryName ?? "Sem categoria"} pesa ${Math.round((Number(top.total) / expenseTotal) * 100)}% das saídas.`);
    }
    return parts.length > 0 ? parts.join(" ") : null;
  }, [summary, expenseTotal, prevExpenseTotal, month]);

  function renderTransactionRow(tx: TransactionListRow) {
    return (
        <li
          key={tx.id}
          className={`transaction-row${leavingIds.has(tx.id) ? " is-leaving" : ""}${selecting ? " is-selecting" : ""}${
            selectedIds.has(tx.id) ? " is-selected" : ""
          }`}
        >
          {selecting && (
            <input
              type="checkbox"
              className="transaction-check"
              checked={selectedIds.has(tx.id)}
              disabled={isLocked(tx)}
              title={isLocked(tx) ? linkedHint(tx) || "Esse só dá pra desfazer pela tela que criou" : undefined}
              onChange={() => toggleSelected(tx)}
              aria-label={`Selecionar ${tx.description}`}
            />
          )}
          <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
          <div className="transaction-info">
            <span className="transaction-desc">
              <span className="text-truncate">{tx.description}</span>
              {tx.isPrivate && <span className="badge private-badge">privado</span>}
              {tx.recurringGroupId && <span className="badge recurring-badge" title="Recorrente">Mensal</span>}
            </span>
            <span className="transaction-meta">
              <span className="text-truncate">
                {tx.categoryName ?? "Sem categoria"}
                {tx.paymentMethod && ` · ${paymentMethodLabel(tx.paymentMethod)}`}
              </span>
              {tx.splitType === "equal" && (
                <SplitStatusPill
                  token={token}
                  transactionId={tx.id}
                  totalAmount={Number(tx.amount)}
                  isSettled={tx.isSettled}
                  onOptimisticChange={(next) => setTransactionSettled(tx.id, next)}
                  onSettled={() => load(month)}
                  onError={(message) => setError(message)}
                />
              )}
            </span>
          </div>
          <span className={`transaction-amount ${tx.transactionType}`}>
            {tx.transactionType === "income" ? "+" : "-"}
            {formatCurrency(Number(tx.amount))}
          </span>
          {canDeleteSecuredTransfer(tx) && (
            <div className="transaction-row-actions">
              <button type="button" className="btn-icon" title="Excluir" onClick={() => handleDelete(tx)}>
                <Icon name="trash" />
              </button>
            </div>
          )}
          {!isReadOnlyRow(tx) && (
            <div className="transaction-row-actions">
              <button type="button" className="btn-icon" title="Editar" onClick={() => setEditingTx(tx)}>
                <Icon name="pencil" />
              </button>
              <RowActionsMenu
                actions={[
                  ...(tx.recurringGroupId
                    ? [
                        {
                          key: "edit-recurring",
                          label: "Editar valor da recorrência",
                          icon: "pencil" as const,
                          onClick: () => setEditingRecurringTx(tx),
                        },
                        {
                          key: "cancel-recurring",
                          label: "Cancelar recorrência",
                          icon: "repeatOff" as const,
                          onClick: () => handleCancelRecurring(tx),
                        },
                      ]
                    : []),
                  {
                    key: "repeat",
                    label: "Repetir (lançar de novo hoje)",
                    icon: "repeat" as const,
                    onClick: () => navigate(repeatHref(tx)),
                  },
                  ...(!canDeleteFromStatement(tx)
                    ? [
                        {
                          key: "how-to-undo",
                          label: "Como excluir",
                          icon: "info" as const,
                          onClick: () => showToast(linkedHint(tx), { variant: "info" }),
                        },
                      ]
                    : [
                        {
                          key: "delete",
                          label: "Excluir",
                          icon: "trash" as const,
                          danger: true,
                          onClick: () => handleDelete(tx),
                        },
                      ]),
                ]}
              />
            </div>
          )}
        </li>
    );
  }

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack">
        {isLoading && <p className="refresh-note">Atualizando...</p>}
        <div className="ui-page-head">
          <div>
            <h1>Análises</h1>
            <p>Entenda seus gastos, suas receitas e como o mês está indo.</p>
          </div>
          <div className="ui-page-head-actions">
            <MonthPicker value={month} onChange={setMonth} />
            <ExportMenu
              monthLabel={monthLongName(month)}
              busy={isExporting}
              disabled={!transactions || transactions.length === 0}
              onPdf={handlePdf}
              onCsvMonth={handleExport}
              onCsvAll={handleExportAll}
              onShare={handleShare}
            />
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setIsImportOpen(true)}>
              <Icon name="upload" />
              Importar
            </button>
          </div>
        </div>

        <section className="ui-kpis" aria-label="Números do mês">
          <Kpi icon="download" tone="good" label="Receitas" value={formatCurrency(incomeTotal)} />
          <Kpi icon="upload" tone="bad" label="Despesas" value={formatCurrency(expenseTotal)}>
            {prevExpenseTotal ? (
              <Delta value={((expenseTotal - prevExpenseTotal) / prevExpenseTotal) * 100} goodWhenUp={false} suffix={`vs ${monthLongName(previousMonthParam(month))}`} />
            ) : null}
          </Kpi>
          <Kpi icon="coin" label={`Saldo de ${monthLongName(month)}`} value={formatCurrency(monthBalance)}>
            <small className="ui-muted">
              Pessoal + conjunta
              {savedInCards > 0 && `, ${formatCurrency(savedInCards)} guardados`}
              {lentOut > 0 && `, ${formatCurrency(lentOut)} emprestados`}
            </small>
          </Kpi>
          {yearSummary && (
            <Kpi icon="chart" tone="violet" label={`Saldo de ${yearSummary.year}`} value={formatCurrency(Number(yearSummary.totalIncome) - Number(yearSummary.totalExpense))} />
          )}
        </section>

        <div className="ui-grid cols-12-8">
          <IncomeExpenseBars
            highlight={month}
            points={(yearSummary?.months ?? [])
              .filter((point) => point.month <= month)
              .slice(-6)
              .map((point) => ({ month: point.month, income: Number(point.income), expense: Number(point.expense) }))}
          />
          <CategoryDonutCard
            rows={(summary?.byCategory ?? []).map((row) => ({ name: row.categoryName ?? "Sem categoria", total: Number(row.total) }))}
            total={Number(summary?.total ?? 0)}
          />
        </div>

        {insight && (
          <p className="report-insight">
            <Icon name="spark" />
            <span>{insight}</span>
          </p>
        )}

        <div className="ui-grid cols-2">
        <PeopleSpendCard people={peopleSpend} />
        <div className="card">
          <p className="card-title">Por categoria</p>
          {summary && summary.byCategory.length === 0 ? (
            <p className="empty-state">Nenhuma despesa neste mês.</p>
          ) : (
            <CategoryBars slices={pieSlices} selectedId={selectedCategoryId} onSelect={setSelectedCategoryId} />
          )}
        </div>
        </div>

        <div className="card">
          <div className="section-header">
            <p className="card-title">
              Extrato
              {selectedCategoryLabel && ` · ${selectedCategoryLabel.categoryName ?? "Sem categoria"}`}
            </p>
            {hasActiveFilter && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setSelectedCategoryId(null);
                  setTypeFilter(null);
                  setPaymentFilter(null);
                  setAccountFilter(null);
                  setSearchQuery("");
                }}
              >
                × Limpar filtros
              </button>
            )}
          </div>
          {transactions && transactions.length > 0 && (
            <div className="report-toolbar">
              <input
                type="search"
                placeholder="Buscar por descrição..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Buscar lançamentos por descrição"
              />
              <div className="segmented">
                {(
                  [
                    ["day", "Por dia"],
                    ["category", "Por categoria"],
                    ["payment", "Por pagamento"],
                  ] as [GroupMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`segmented-option${groupBy === mode ? " active" : ""}`}
                    onClick={() => {
                      setGroupBy(mode);
                      setGroupOverrides({});
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="chip-row">
                <button
                  type="button"
                  className={`filter-chip${typeFilter === "expense" ? " active" : ""}`}
                  onClick={() => setTypeFilter((c) => (c === "expense" ? null : "expense"))}
                >
                  Despesas
                </button>
                <button
                  type="button"
                  className={`filter-chip${typeFilter === "income" ? " active" : ""}`}
                  onClick={() => setTypeFilter((c) => (c === "income" ? null : "income"))}
                >
                  Receitas
                </button>
                <span className="filter-chip-sep" aria-hidden="true" />
                {PAYMENT_METHOD_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`filter-chip${paymentFilter === option.value ? " active" : ""}`}
                    onClick={() => setPaymentFilter((c) => (c === option.value ? null : option.value))}
                  >
                    {option.label}
                    {paymentCounts[option.value] ? <span className="filter-chip-count">{paymentCounts[option.value]}</span> : null}
                  </button>
                ))}
                <button
                  type="button"
                  className={`filter-chip${paymentFilter === "none" ? " active" : ""}`}
                  onClick={() => setPaymentFilter((c) => (c === "none" ? null : "none"))}
                >
                  Sem forma informada
                  {paymentCounts.none ? <span className="filter-chip-count">{paymentCounts.none}</span> : null}
                </button>
                {(paymentCounts.none ?? 0) > 0 && (
                  <button type="button" className="link-button" onClick={() => setIsNoPaymentOpen(true)}>
                    Organizar
                  </button>
                )}
                <span className="filter-chip-sep" aria-hidden="true" />
                <button
                  type="button"
                  className={`filter-chip${accountFilter === "personal" ? " active" : ""}`}
                  onClick={() => setAccountFilter((c) => (c === "personal" ? null : "personal"))}
                >
                  Pessoal
                </button>
                <button
                  type="button"
                  className={`filter-chip${accountFilter === "joint" ? " active" : ""}`}
                  onClick={() => setAccountFilter((c) => (c === "joint" ? null : "joint"))}
                >
                  Conjunta
                </button>
              </div>
              <div className="report-summary-line">
                <span>
                  {visibleTotals.items.length} lançamento{visibleTotals.items.length === 1 ? "" : "s"}
                  {visibleTotals.expense > 0 && <> · saiu <strong>{formatCurrency(visibleTotals.expense)}</strong></>}
                  {visibleTotals.income > 0 && (
                    <> · entrou <strong className="income-text">{formatCurrency(visibleTotals.income)}</strong></>
                  )}
                </span>
                <span className="report-summary-actions">
                  <button type="button" className="link-button" onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
                    {selecting ? "Cancelar seleção" : "Selecionar"}
                  </button>
                </span>
                {groups.length > 1 && (
                  <span className="report-summary-actions">
                    <button type="button" className="link-button" onClick={() => setAllGroups(true)}>
                      Expandir tudo
                    </button>
                    <button type="button" className="link-button" onClick={() => setAllGroups(false)}>
                      Recolher tudo
                    </button>
                  </span>
                )}
              </div>
            </div>
          )}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          {transactions && transactions.length > 0 && visibleTransactions.length === 0 && (
            <p className="empty-state">Nada encontrado com esses filtros.</p>
          )}
          {transactions && transactions.length === 0 && (
            <EmptyState
              art="chart"
              action={
                <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate("/transactions/new")}>
                  Lançar um gasto
                </button>
              }
            >
              Nada lançado neste mês.
            </EmptyState>
          )}
          <ul className="transaction-list">
            {groups.map((group, index) => {
              const open = isGroupOpen(group, index);
              return (
                <Fragment key={`${groupBy}:${group.key}`}>
                  <li className="report-group">
                    <button
                      type="button"
                      className="report-group-header"
                      onClick={() => toggleGroup(group, index)}
                      aria-expanded={open}
                    >
                      <span className="report-group-chevron">{open ? "▾" : "▸"}</span>
                      <span className="report-group-label">
                        {group.icon && `${group.icon} `}
                        {group.label}
                      </span>
                      <span className="report-group-count">{group.items.length}</span>
                      <span className="report-group-total">
                        {group.expense > 0 && <span>−{formatCurrency(group.expense)}</span>}
                        {group.income > 0 && <span className="income-text">+{formatCurrency(group.income)}</span>}
                      </span>
                    </button>
                    {groupBy === "day" && (
                      <button
                        type="button"
                        className="link-button report-group-select"
                        onClick={() => selectGroup(group.items)}
                        aria-label={`${isGroupSelected(group.items) ? "Desmarcar" : "Selecionar"} os lançamentos de ${group.label}`}
                      >
                        {isGroupSelected(group.items) ? "Desmarcar" : "Selecionar"}
                      </button>
                    )}
                  </li>
                  {open && group.items.map((tx) => renderTransactionRow(tx))}
                </Fragment>
              );
            })}
          </ul>
        </div>

        <div className="card">
          <div className="section-header">
            <button
              type="button"
              className="report-group-header report-card-toggle"
              onClick={() => setShowYearly((open) => !open)}
              aria-expanded={showYearly}
            >
              <span className="report-group-chevron">{showYearly ? "▾" : "▸"}</span>
              <span className="card-title">Visão anual</span>
            </button>
            {showYearly && (
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <button type="button" className="btn-icon" onClick={() => setSelectedYear((y) => y - 1)} title="Ano anterior">
                  ◀
                </button>
                <strong>{selectedYear}</strong>
                <button type="button" className="btn-icon" onClick={() => setSelectedYear((y) => y + 1)} title="Próximo ano">
                  ▶
                </button>
              </div>
            )}
          </div>
          {showYearly && yearSummary && (() => {
            const saldos = yearSummary.months.map((point) => ({
              month: point.month,
              value: Number(point.income) - Number(point.expense),
            }));
            const yearTotal = Number(yearSummary.totalIncome) - Number(yearSummary.totalExpense);
            const maxAbs = Math.max(...saldos.map((row) => Math.abs(row.value)), 1);
            return (
              <>
                <p className="yearly-headline">
                  <span>Sobrou no ano</span>
                  <strong className={yearTotal < 0 ? "danger-text" : ""}>{formatCurrency(yearTotal)}</strong>
                </p>
                <p className="card-subtitle">
                  {formatCurrency(Number(yearSummary.totalIncome))} de entrada,{" "}
                  {formatCurrency(Number(yearSummary.totalExpense))} de saída.
                </p>
                <ul className="yearly-columns" aria-label={`Saldo de cada mês de ${selectedYear}`}>
                  {saldos.map((row) => (
                    <li
                      key={row.month}
                      className={`yearly-column${row.month === month ? " is-current" : ""}${row.value < 0 ? " is-negative" : ""}`}
                    >
                      <span className="yearly-column-track">
                        <span
                          className="yearly-column-bar"
                          style={{ height: `${Math.max(2, (Math.abs(row.value) / maxAbs) * 100)}%` }}
                          title={`${monthLongName(row.month)}: ${formatCurrency(row.value)}`}
                        />
                      </span>
                      <span className="yearly-column-label">
                        {monthLongName(row.month).slice(0, 3)}
                        <span className="visually-hidden"> {formatCurrency(row.value)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            );
          })()}
        </div>
      </div>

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
        <NoPaymentModal month={month} onClose={() => setIsNoPaymentOpen(false)} onSaved={() => load(month, { silent: true })} />
      )}
      {isImportOpen && <ImportStatementModal onClose={() => setIsImportOpen(false)} onImported={() => load(month, { silent: true })} />}

      {editingTx && (
        <EditTransactionModal
          transaction={editingTx}
          onClose={() => setEditingTx(null)}
          onSaved={() => load(month)}
        />
      )}
      {editingRecurringTx && (
        <EditRecurringModal
          transaction={editingRecurringTx}
          onClose={() => setEditingRecurringTx(null)}
          onSaved={() => load(month)}
        />
      )}
    </AppLayout>
  );
}
