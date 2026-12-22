// ============================================================================
// ANÁLISES: pra onde foi o dinheiro do mês e como está o ano
// ============================================================================
// Só gráficos e comparação: a lista de lançamentos (busca, filtros, excluir
// vários) fica em Transações. Conta tudo que a pessoa enxerga, da conta dela e
// da conjunta. Tocar numa categoria abre os gastos dela.
// Dados: /transactions/summary (este mês e o anterior), /transactions?month= e
// /transactions/summary/year.
// ============================================================================
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiDownload, apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ArcHero } from "../components/ArcHero";
import { CategoryIcon } from "../components/CategoryIcon";
import { CategorySheet } from "../components/CategorySheet";
import type { DonutSlice } from "../components/DashboardV2";
import { EmptyState } from "../components/EmptyState";
import { ExportMenu } from "../components/ExportMenu";
import { Icon } from "../components/Icon";
import { MonthBars } from "../components/MonthBars";
import { MonthPicker } from "../components/MonthPicker";
import { useToast } from "../components/ToastProvider";
import { UncategorizedModal } from "../components/UncategorizedModal";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { categoryColor } from "../utils/categoryColor";
import { isDeferredPending } from "../utils/deferredDelete";
import { currentMonthParam, formatCurrency, monthLongName, previousMonthParam } from "../utils/format";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { DATA_CHANGED_EVENT, whenWritesSettled } from "../utils/pendingWrites";
import { printMonthReport } from "../utils/printReport";

interface SummaryResponse {
  total: string;
  byCategory: { categoryId: string | null; categoryName: string | null; categoryEmoji: string | null; total: string }[];
}

interface YearlySummaryResponse {
  year: number;
  months: { month: string; income: string; expense: string }[];
  totalIncome: string;
  totalExpense: string;
}

interface TransactionListRow {
  id: string;
  description: string;
  amount: string;
  transactionType: "expense" | "income";
  occurredAt: string;
  categoryName: string | null;
  // Guardar/resgatar de um cartão com limite garantido.
  securedCardId?: string | null;
  loanId?: string | null;
  // Dinheiro guardado numa meta ou entre as suas contas: transferência.
  transferKind?: "goal" | "accounts" | null;
  payerId: string;
}

// Quantas categorias aparecem antes do "Ver todas".
const SHOWN = 6;
const PEOPLE_COLORS = ["#2563eb", "#8b5cf6", "#14b8a6", "#f59e0b"];

export function ReportsPage() {
  const { user, token } = useAuth();
  const isDesktop = useIsDesktop();
  const [memberNames, setMemberNames] = useState<Record<string, string>>({});
  useEffect(() => {
    apiRequest<{ members: { id: string; displayName: string }[] }>("/groups/me", { token })
      .then((group) => setMemberNames(Object.fromEntries(group.members.map((m) => [m.id, m.displayName]))))
      .catch(() => setMemberNames({}));
  }, [token]);
  const memberName = (id: string) => (id === user?.id ? "Você" : (memberNames[id] ?? "Alguém do grupo"));
  const { showToast } = useToast();
  const [isExporting, setIsExporting] = useState(false);
  const cacheKey = (name: string, forMonth: string) => `reports:${name}:${forMonth}:${user?.id ?? "anon"}`;

  // O mês fica no endereço: dá pra voltar pra ele e o menu lateral acompanha.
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
  const [transactions, setTransactions] = useState<TransactionListRow[] | null>(() => readCache(cacheKey("transactions", month)));
  const [isLoading, setIsLoading] = useState(!summary);
  const [error, setError] = useState<string | null>(null);
  const [previous, setPrevious] = useState<SummaryResponse | null>(null);
  const [slice, setSlice] = useState<DonutSlice | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [isUncatOpen, setIsUncatOpen] = useState(false);

  const [selectedYear, setSelectedYear] = useState(() => Number(month.slice(0, 4)));
  const [yearSummary, setYearSummary] = useState<YearlySummaryResponse | null>(() =>
    readCache(`reports:year:${selectedYear}:${user?.id ?? "anon"}`)
  );
  // Trocou pra um mês de outro ano: o ano acompanha.
  useEffect(() => setSelectedYear(Number(month.slice(0, 4))), [month]);

  useEffect(() => {
    const yearCacheKey = `reports:year:${selectedYear}:${user?.id ?? "anon"}`;
    setYearSummary(readCache<YearlySummaryResponse>(yearCacheKey));
    const sameGroup = sameGroupGuard();
    let active = true;
    apiRequest<YearlySummaryResponse>(`/transactions/summary/year?year=${selectedYear}&scope=visible`, { token })
      .then((res) => {
        if (!sameGroup()) return;
        writeCache(yearCacheKey, res);
        if (active) setYearSummary(res);
      })
      .catch(() => {
        // Falhou: fica o que estava guardado, sem faixa de erro.
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, selectedYear]);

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
    let active = true;
    setPrevious(null);
    apiRequest<SummaryResponse>(`/transactions/summary?month=${previousMonthParam(month)}&scope=visible`, { token })
      .then((res) => active && setPrevious(res))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [token, month]);

  useEffect(() => {
    const refetch = () => void load(month, { silent: true });
    window.addEventListener(DATA_CHANGED_EVENT, refetch);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, refetch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, month]);

  useEffect(() => {
    void load(month);
    setShowAll(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      .map(([id, total]) => ({ id, total, name: memberName(id) }))
      .sort((a, b) => b.total - a.total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, memberNames, user?.id]);

  const monthName = monthLongName(month).toLowerCase();
  const previousName = monthLongName(previousMonthParam(month)).toLowerCase();
  const previousTotal = Number(previous?.total ?? 0);
  const change = previousTotal > 0 && expenseTotal > 0 ? Math.round(((expenseTotal - previousTotal) / previousTotal) * 100) : null;
  const spentTotal = Number(summary?.total ?? 0);
  const categories = useMemo(
    () => (summary?.byCategory ?? []).map((row) => ({ ...row, value: Number(row.total) })).sort((a, b) => b.value - a.value),
    [summary]
  );

  // "R$ 120 a mais que em nov": só quando a diferença diz alguma coisa.
  function versusPrevious(categoryId: string | null, value: number): string | null {
    if (!previous || previousTotal <= 0) return null;
    const short = previousName.slice(0, 3);
    const before = Number(previous.byCategory.find((row) => row.categoryId === categoryId)?.total ?? 0);
    if (before === 0) return `não teve em ${short}`;
    const diff = value - before;
    if (Math.abs(diff) < Math.max(1, before * 0.02)) return `igual a ${short}`;
    return `${formatCurrency(Math.abs(diff))} a ${diff > 0 ? "mais" : "menos"} que em ${short}`;
  }

  const exportMenu = (
    <ExportMenu
      monthLabel={monthName}
      busy={isExporting}
      disabled={!transactions || transactions.length === 0}
      onPdf={handlePdf}
      onCsvMonth={handleExport}
      onCsvAll={handleExportAll}
      onShare={handleShare}
    />
  );

  const hero = (
    <ArcHero
      title={`Gastos de ${monthName}`}
      value={expenseTotal}
      note={incomeTotal > 0 ? `${Math.round((expenseTotal / incomeTotal) * 100)}% do que entrou` : "Nada entrou neste mês"}
      share={incomeTotal > 0 ? expenseTotal / incomeTotal : 0}
      figures={[
        { label: "Entrou", value: incomeTotal },
        // Guardar e emprestar não é gasto, mas tira dinheiro da conta: sem
        // mostrar, a conta entre os outros números não fecharia.
        ...(savedInCards + lentOut > 0 ? [{ label: lentOut > 0 ? "Guardou e emprestou" : "Guardou", value: savedInCards + lentOut }] : []),
        monthBalance < 0 ? { label: "Faltou", value: -monthBalance } : { label: "Sobrou", value: monthBalance },
      ]}
      top={
        <>
          <MonthPicker value={month} onChange={setMonth} />
          {exportMenu}
        </>
      }
    >
      {change !== null && (
        <p className="arc-hero-pill">
          <Icon name="chart" />
          <span>
            {change === 0 ? (
              `O mesmo que em ${previousName}`
            ) : (
              <>
                <b>
                  {Math.abs(change)}% {change < 0 ? "a menos" : "a mais"}
                </b>{" "}
                que em {previousName}
              </>
            )}
          </span>
        </p>
      )}
    </ArcHero>
  );

  const categoriesBlock = (
    <section className="ui-sec" aria-label="Pra onde foi">
      <div className="ui-sec-head">
        <h2>Pra onde foi</h2>
        <Link to={`/transacoes?month=${month}`}>Ver os lançamentos</Link>
      </div>
      <div className="card">
        {summary && categories.length === 0 ? (
          <EmptyState art="chart">Nenhum gasto neste mês.</EmptyState>
        ) : !summary && isLoading ? (
          <p className="ui-muted">Carregando…</p>
        ) : (
          <ul className="ui-rows analise-cats">
            {(showAll ? categories : categories.slice(0, SHOWN)).map((row) => {
              const name = row.categoryName ?? "Sem categoria";
              const color = categoryColor(row.categoryId);
              const versus = versusPrevious(row.categoryId, row.value);
              return (
                <li key={row.categoryId ?? "none"}>
                  <button
                    type="button"
                    className="ui-row"
                    onClick={() => setSlice({ name, total: row.value, color, names: [name] })}
                  >
                    <CategoryIcon categoryId={row.categoryId} name={row.categoryName} emoji={row.categoryEmoji} />
                    <span className="uso-cartao">
                      <span className="uso-cartao-top">
                        <strong>{name}</strong>
                        <span className="analise-valor">{formatCurrency(row.value)}</span>
                      </span>
                      <span className="uso-cartao-bar" aria-hidden="true">
                        <i style={{ width: `${spentTotal > 0 ? (row.value / spentTotal) * 100 : 0}%`, background: color }} />
                      </span>
                      <small>
                        {spentTotal > 0 ? Math.round((row.value / spentTotal) * 100) : 0}% do total{versus && `, ${versus}`}
                      </small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {categories.length > SHOWN && (
          <button type="button" className="ui-more" onClick={() => setShowAll((open) => !open)}>
            {showAll ? "Ver menos" : `Ver todas (${categories.length})`}
          </button>
        )}
      </div>
    </section>
  );

  const peopleTotal = peopleSpend.reduce((sum, person) => sum + person.total, 0);
  const peopleBlock = peopleSpend.length > 1 && (
    <section className="ui-sec" aria-label="Quem pagou">
      <div className="ui-sec-head">
        <h2>Quem pagou</h2>
      </div>
      <ul className="card analise-pessoas">
        {peopleSpend.map((person, i) => (
          <li key={person.id}>
            <span className="uso-cartao-top">
              <strong>{person.name}</strong>
              <span className="analise-valor">{formatCurrency(person.total)}</span>
            </span>
            <span className="uso-cartao-bar" aria-hidden="true">
              <i style={{ width: `${(person.total / peopleTotal) * 100}%`, background: PEOPLE_COLORS[i % PEOPLE_COLORS.length] }} />
            </span>
            <small>{Math.round((person.total / peopleTotal) * 100)}% do que foi pago</small>
          </li>
        ))}
      </ul>
    </section>
  );

  const currentMonth = currentMonthParam();
  const yearPoints = (yearSummary?.months ?? [])
    // Fora os meses que ainda não chegaram e os de antes de começar a usar.
    .filter((point, i, all) => {
      const hasMoney = (p: typeof point) => Number(p.income) > 0 || Number(p.expense) > 0;
      return hasMoney(point) || (point.month <= currentMonth && all.slice(0, i).some(hasMoney));
    })
    .map((point) => ({ month: point.month, income: Number(point.income), net: Number(point.income) - Number(point.expense) }));
  const yearNet = Number(yearSummary?.totalIncome ?? 0) - Number(yearSummary?.totalExpense ?? 0);
  const yearBlock = (
    <section className="ui-sec" aria-label="Mês a mês">
      <div className="ui-sec-head">
        <h2>Mês a mês</h2>
        <div className="analise-ano">
          <button type="button" onClick={() => setSelectedYear((year) => year - 1)} aria-label="Ano anterior">
            <Icon name="chevron" />
          </button>
          <strong>{selectedYear}</strong>
          <button type="button" onClick={() => setSelectedYear((year) => year + 1)} aria-label="Próximo ano">
            <Icon name="chevron" />
          </button>
        </div>
      </div>
      <div className="card analise-meses">
        {yearPoints.length === 0 ? (
          <p className="ui-muted">Nada lançado em {selectedYear}.</p>
        ) : (
          <>
            <MonthBars key={`${selectedYear}:${month}`} points={yearPoints} initial={month} />
            <p className="analise-ano-total">
              <span>{yearNet < 0 ? "Faltou" : "Sobrou"} no ano</span>
              <b>{formatCurrency(Math.abs(yearNet))}</b>
            </p>
          </>
        )}
      </div>
    </section>
  );

  const alert = error && (
    <p className="alert" role="alert">
      {error}
    </p>
  );

  return (
    <AppLayout wide>
      {isDesktop ? (
        <div className="page-stack ui-stack tela-pc" aria-busy={isLoading}>
          <header className="painel-pc-head">
            <h1>Análises</h1>
            <div>
              {exportMenu}
              <MonthPicker value={month} onChange={setMonth} />
            </div>
          </header>
          {hero}
          {alert}
          <div className="painel-pc-cols">
            <div>{categoriesBlock}</div>
            <div>
              {yearBlock}
              {peopleBlock}
            </div>
          </div>
        </div>
      ) : (
        <div className="page-stack ui-stack" aria-busy={isLoading}>
          {hero}
          {alert}
          {categoriesBlock}
          {yearBlock}
          {peopleBlock}
        </div>
      )}

      {slice && (
        <CategorySheet
          slice={slice}
          share={spentTotal > 0 ? slice.total / spentTotal : 0}
          month={month}
          payerName={memberName}
          onOrganize={() => {
            setSlice(null);
            setIsUncatOpen(true);
          }}
          onClose={() => setSlice(null)}
        />
      )}
      {isUncatOpen && (
        <UncategorizedModal month={month} onClose={() => setIsUncatOpen(false)} onSaved={() => void load(month, { silent: true })} />
      )}
    </AppLayout>
  );
}
