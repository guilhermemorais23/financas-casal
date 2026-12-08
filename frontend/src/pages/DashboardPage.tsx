import { flowClass } from "../utils/flow";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { AnimatedNumber } from "../components/AnimatedNumber";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { DashboardSkeleton } from "../components/Skeleton";
import { Icon } from "../components/Icon";
import { CircularProgress } from "../components/CircularProgress";
import { EditRecurringModal } from "../components/EditRecurringModal";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { ImportStatementModal } from "../components/ImportStatementModal";
import { UncategorizedModal } from "../components/UncategorizedModal";
import { MonthPicker } from "../components/MonthPicker";
import { MonthCloseCard } from "../components/MonthCloseCard";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { RecentDaysCard, type RecentDaysSummary } from "../components/RecentDaysCard";
import { repeatHref } from "../utils/quickEntry";
import { SplitStatusPill } from "../components/SplitStatusPill";
import { SplitSummary } from "../components/SplitSummary";
import { AppLayout } from "../layouts/AppLayout";
import { personColor } from "../utils/categoryColor";
import {
  currentMonthParam,
  formatCurrency,
  groupByDay,
  monthLongName,
  parseLocalDate,
  percentChange,
  previousMonthParam,
} from "../utils/format";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { DATA_CHANGED_EVENT, whenWritesSettled } from "../utils/pendingWrites";
import { INBOX_CHANGED_EVENT } from "../components/NotificationBell";
import { paymentMethodLabel, type PaymentMethod } from "../utils/paymentMethod";
import { initialOf } from "../utils/initial";
import {
  canDeleteFromStatement,
  canDeleteSecuredTransfer,
  canMoveAccount,
  deleteConfirmBody,
  isReadOnlyRow,
  moveConfirm,
  type LinkKind,
} from "../utils/linkedTransaction";
import { BillRemindersCard } from "../components/BillReminders";
import { InOutMonthsChart } from "../components/PainelCharts";
import { minimumMonthlySaving } from "../utils/goals";
import { EmptyState } from "../components/EmptyState";
import { CategoryIcon } from "../components/CategoryIcon";
import { FirstStepsCard, type Checklist } from "../components/FirstStepsCard";
import { CardTiles } from "../components/CardTiles";
import { CashflowCard, CategoryDonutCard, CoupleBand, Delta, GoalsMiniCard, InsightsCard, Kpi, type Insight } from "../components/DashboardV2";
import { useModules } from "../hooks/useModules";
import type { ModuleKey } from "../utils/preferences";

// Um ponto por dia do mês, como o GET /dashboard devolve em dailyTrend.
interface DailyTrendPoint {
  day: string;
  income: string;
  expense: string;
}

interface AccountWithBalance {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
  ownerUserId: string | null;
  balance: number;
}

interface MemberRow {
  id: string;
  displayName: string;
}

interface GroupResponse {
  accounts: AccountWithBalance[];
  members: MemberRow[];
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

interface DebtRow {
  id: string;
  name: string;
  totalAmount: string;
  installmentsCount: number;
  paidAmount: number;
  remainingAmount: number;
  remainingCount: number;
}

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

interface PayerSummaryRow {
  payerId: string;
  total: string;
}

interface JointSummaryResponse {
  byPayer: PayerSummaryRow[];
}

interface BalanceRow {
  fromUserId: string;
  toUserId: string;
  amount: number;
}

interface BalanceResponse {
  balances: BalanceRow[];
}

interface BudgetResponse {
  budget: { capAmount: string } | null;
  spent: number;
}

interface CategoryBudgetRow {
  categoryId: string;
  capAmount: string | null;
}

interface GoalHighlight {
  id: string;
  name: string;
  emoji: string | null;
  currentAmount: string;
  targetAmount: string;
}

interface NextInvoice {
  cardName: string;
  dueDate: string;
  total: string;
  limit: string | null;
  limitUsed: string | null;
  // Ausente em resposta antiga em cache: trata como "open".
  status?: "open" | "paid" | "empty";
}


interface MonthlyTrendPoint {
  month: string;
  income: number;
  expense: number;
  net: number;
}

interface MonthTotals {
  income: number;
  expense: number;
  // Dinheiro líquido que foi pra cartões com limite garantido neste mês --
  // saiu da conta sem ser gasto (ver getMonthlyTrendForUser).
  savedInCards?: number;
  // Quanto saiu emprestado pelos Empréstimos no mês -- mesmo tratamento.
  lentOut?: number;
  // Compras no crédito do mês (só saem do saldo quando a fatura é paga) e
  // o que foi pago de fatura no mês.
  onCard?: number;
  cardPaid?: number;
}

interface DashboardResponse {
  group: GroupResponse;
  recent: TransactionListRow[];
  debts: DebtRow[];
  summary: SummaryResponse;
  jointSummary: JointSummaryResponse;
  balance: BalanceResponse;
  budget: BudgetResponse;
  categoryBudgets: CategoryBudgetRow[];
  dailyTrend: DailyTrendPoint[];
  personalMonthTotals: MonthTotals;
  personalPrevMonthTotals: MonthTotals;
  goalHighlight: GoalHighlight | null;
  nextInvoice: NextInvoice | null;
  // Opcional: respostas em cache de uma versão antiga não têm.
  savedInSecuredCards?: number;
  owedOnCards?: number;
  loansSummary?: { outstanding: string; overdue: string; overdueCount: number };
  // "Eu devo": o que você pegou emprestado com pessoas e ainda vai devolver.
  owedSummary?: { outstanding: string; overdue: string; overdueCount: number };
  // Opcional: respostas em cache de uma versão antiga não têm.
  upcoming?: UpcomingItem[];
  // "Últimos 7 dias" -- null fora do mês atual (opcional: cache antigo não tem).
  recentDays?: RecentDaysSummary | null;
  trend6m: MonthlyTrendPoint[];
  alerts: AlertRow[];
  // Painel novo (opcional: cache de versão antiga não tem).
  heroDaily?: { day: string; balance: number }[];
  cardsSummary?: PainelCard[];
  goalsSummary?: PainelGoal[];
  savedInGoals?: number;
  // "Primeiros passos" -- null quando a pessoa dispensou ou já acabou faz
  // tempo (opcional: cache antigo não tem).
  checklist?: Checklist | null;
}

interface PainelCard {
  id: string;
  name: string;
  limit: string | null;
  limitUsed: string | null;
  limitType: "normal" | "secured";
  statementTotal: string;
  statementIsPaid: boolean;
  dueDate: string;
}

interface PainelGoal {
  id: string;
  name: string;
  currentAmount: string;
  targetAmount: string;
  deadline: string | null;
  itemsCount: number;
}

interface PainelData {
  heroDaily: { day: string; balance: number }[];
  trend6m: MonthlyTrendPoint[];
  cards: PainelCard[];
  goals: PainelGoal[];
  savedInGoals: number;
}

const EMPTY_PAINEL: PainelData = { heroDaily: [], trend6m: [], cards: [], goals: [], savedInGoals: 0 };

function painelFrom(data: DashboardResponse): PainelData {
  return {
    heroDaily: data.heroDaily ?? [],
    trend6m: data.trend6m ?? [],
    cards: data.cardsSummary ?? [],
    goals: data.goalsSummary ?? [],
    savedInGoals: data.savedInGoals ?? 0,
  };
}

interface UpcomingItem {
  id: string;
  kind: "card" | "debt" | "recurring" | "loan";
  direction: "pay" | "receive";
  title: string;
  detail: string;
  amount: number;
  dueDate: string;
  daysUntil: number;
  link: string;
  // Conta fixa sem valor certo: amount é a estimativa (0 = sem valor).
  amountMode?: "estimate" | "unknown";
}

interface AlertRow {
  id: string;
  severity: "info" | "warning" | "critical";
  message: string;
}

function daysUntil(dateStr: string): number {
  const date = parseLocalDate(dateStr);
  const today = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((startOfDay(date) - startOfDay(today)) / 86_400_000);
}

function dueLabel(days: number): string {
  if (days < 0) return `venceu há ${Math.abs(days)} dia${Math.abs(days) > 1 ? "s" : ""}`;
  if (days === 0) return "vence hoje";
  if (days === 1) return "vence amanhã";
  return `vence em ${days} dias`;
}

const MONEY_COLORS = ["var(--coffee-500)", "var(--olive-500)", "var(--coffee-300)", "var(--baseline)"];

const MONTH_SHORT = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

// De qual função é cada coisa que vence (some com a função desligada).
const UPCOMING_MODULE: Record<UpcomingItem["kind"], ModuleKey> = {
  card: "cards",
  debt: "debts",
  recurring: "payables",
  loan: "loans",
};

// "Ver mais do mês" aberto ou fechado, lembrado por pessoa neste aparelho.
const moreKey = (userId: string | undefined) => `par:painel-mais:${userId ?? "anon"}`;
const checklistDismissedKey = (userId: string | undefined) => `par:primeiros-passos-fechado:${userId ?? "anon"}`;

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // só conveniência
  }
}

function upcomingWhen(item: UpcomingItem): string {
  const d = item.daysUntil;
  if (item.direction === "receive") {
    if (d < 0) return `Atrasado ${-d} ${-d === 1 ? "dia" : "dias"}`;
    if (d === 0) return "Prazo hoje";
    return d === 1 ? "Prazo amanhã" : `Prazo em ${d} dias`;
  }
  if (d < 0) return `Venceu há ${-d} ${-d === 1 ? "dia" : "dias"}`;
  if (d === 0) return "Vence hoje";
  return d === 1 ? "Vence amanhã" : `Vence em ${d} dias`;
}

// "Bom dia" / "Boa tarde" / "Boa noite" pela hora do aparelho.
function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
}

export function DashboardPage() {
  const navigate = useNavigate();
  const { user, token } = useAuth();
  const confirm = useConfirm();
  const { showToast } = useToast();
  // Fica na URL (e não só no estado da tela) pra que o menu lateral do
  // AppLayout -- que busca os próprios widgets de "gasto do mês" -- leia o
  // mesmo mês escolhido, em vez de sempre usar o mês atual, o que confundia
  // quando se olhava outro mês aqui.
  const [searchParams, setSearchParams] = useSearchParams();
  const month = searchParams.get("month") ?? currentMonthParam();
  function setMonth(nextMonth: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("month", nextMonth);
      return next;
    });
  }

  const staticKey = (name: string) => `dashboard:${name}:${user?.id ?? "anon"}`;
  const monthKey = (name: string) => `dashboard:${name}:${month}:${user?.id ?? "anon"}`;

  const [group, setGroup] = useState<GroupResponse | null>(() => readCache(staticKey("group")));
  const [personalMonthTotals, setPersonalMonthTotals] = useState<MonthTotals>(
    () => readCache(monthKey("personalMonthTotals")) ?? { income: 0, expense: 0 }
  );
  const [personalPrevMonthTotals, setPersonalPrevMonthTotals] = useState<MonthTotals>(
    () => readCache(monthKey("personalPrevMonthTotals")) ?? { income: 0, expense: 0 }
  );
  const [painel, setPainel] = useState<PainelData>(() => readCache<PainelData>(monthKey("painel")) ?? EMPTY_PAINEL);
  const [recent, setRecent] = useState<TransactionListRow[]>(
    () => (readCache<TransactionListRow[]>(monthKey("recent")) ?? []).filter((row) => !isDeferredPending(`tx:${row.id}`))
  );
  const [, setDailyTrend] = useState<DailyTrendPoint[]>(() => readCache(monthKey("dailyTrend")) ?? []);
  const [debts, setDebts] = useState<DebtRow[]>(() => readCache(staticKey("debts")) ?? []);
  const [summary, setSummary] = useState<SummaryResponse | null>(() => readCache(monthKey("summary")));
  const [jointSummary, setJointSummary] = useState<JointSummaryResponse | null>(() =>
    readCache(monthKey("jointSummary"))
  );
  // De sempre, não por mês (ver dashboard.service.ts) -- guardado na chave
  // fixa, igual grupo e dívidas.
  const [balance, setBalance] = useState<BalanceResponse | null>(() => readCache(staticKey("balance")));
  const [budget, setBudget] = useState<BudgetResponse | null>(() => readCache(monthKey("budget")));
  const [categoryBudgets, setCategoryBudgets] = useState<CategoryBudgetRow[]>(
    () => readCache(monthKey("categoryBudgets")) ?? []
  );
  // Nenhum dos dois depende do mês escolhido (o vencimento de uma meta ou de
  // um cartão não muda conforme o mês que se olha) -- chave fixa, mesmo motivo
  // de dívidas e saldo acima.
  const [, setGoalHighlight] = useState<GoalHighlight | null>(() =>
    readCache(staticKey("goalHighlight"))
  );
  const [, setNextInvoice] = useState<NextInvoice | null>(() => readCache(staticKey("nextInvoice")));
  const [savedInSecuredCards, setSavedInSecuredCards] = useState<number>(
    () => readCache(staticKey("savedInSecuredCards")) ?? 0
  );
  const [owedOnCards, setOwedOnCards] = useState<number>(() => readCache(staticKey("owedOnCards")) ?? 0);
  const [upcoming, setUpcoming] = useState<UpcomingItem[]>(() => readCache(staticKey("upcoming")) ?? []);
  const [owedToPeople, setOwedToPeople] = useState<number>(() => readCache(staticKey("owedToPeople")) ?? 0);
  const [loansOutstanding, setLoansOutstanding] = useState<number>(
    () => readCache(staticKey("loansOutstanding")) ?? 0
  );
  const [alerts, setAlerts] = useState<AlertRow[]>(() => readCache(monthKey("alerts")) ?? []);
  const [recentDays, setRecentDays] = useState<RecentDaysSummary | null>(() => readCache(monthKey("recentDays")));
  const [checklist, setChecklist] = useState<Checklist | null>(() => readCache(staticKey("checklist")));
  // Dispensada aqui: some na hora e não volta por um cache antigo enquanto o
  // servidor não para de mandar.
  const [checklistDismissed, setChecklistDismissed] = useState(() => readFlag(checklistDismissedKey(user?.id)));
  const [showMoreOfMonth, setShowMoreOfMonth] = useState(() => readFlag(moreKey(user?.id)));
  const moduleOn = useModules();
  const showBills = moduleOn("cards") || moduleOn("payables") || moduleOn("debts") || moduleOn("loans");
  const [isLoading, setIsLoading] = useState(!group);
  const [error, setError] = useState<string | null>(null);
  const [editingTx, setEditingTx] = useState<TransactionListRow | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isUncatOpen, setIsUncatOpen] = useState(false);
  const nudges = useDashboardNudges(token, month, isImportOpen || isUncatOpen);
  // A notificação do Pluggy abre o Painel com ?importar=banco.
  useEffect(() => {
    const importar = searchParams.get("importar");
    if (importar !== "banco" && importar !== "extrato") return;
    setIsImportOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("importar");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  const firstImport = useFirstImportPrompt(user?.id, token, month === currentMonthParam() && !isLoading && recent.length === 0);
  const [editingRecurringTx, setEditingRecurringTx] = useState<TransactionListRow | null>(null);
  // Linhas fazendo a animação de saída (ver .is-leaving no index.css) antes de
  // sair de verdade da lista `recent`.
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set());

  // warmCacheOnly=true: um mês que não está na tela (a pessoa trocou no meio do
  // carregamento) -- grava o cache como um carregamento normal, mas nunca mexe
  // no estado da tela (nada deve mudar visivelmente só porque uma busca
  // antecipada em segundo plano terminou).
  function applyDashboard(selectedMonth: string, data: DashboardResponse, warmCacheOnly: boolean) {
    const sKey = (name: string) => `dashboard:${name}:${user?.id ?? "anon"}`;
    const mKey = (name: string) => `dashboard:${name}:${selectedMonth}:${user?.id ?? "anon"}`;

    if (!warmCacheOnly) {
      setPainel(painelFrom(data));
      setGroup(data.group);
      setPersonalMonthTotals(data.personalMonthTotals);
      setPersonalPrevMonthTotals(data.personalPrevMonthTotals);
      setRecent(data.recent.filter((row) => !isDeferredPending(`tx:${row.id}`)));
      setDebts(data.debts);
      setSummary(data.summary);
      setJointSummary(data.jointSummary);
      setBalance(data.balance);
      setBudget(data.budget);
      setCategoryBudgets(data.categoryBudgets);
      setDailyTrend(data.dailyTrend);
      setGoalHighlight(data.goalHighlight);
      setNextInvoice(data.nextInvoice);
      setSavedInSecuredCards(data.savedInSecuredCards ?? 0);
      setOwedOnCards(data.owedOnCards ?? 0);
      setLoansOutstanding(Number(data.loansSummary?.outstanding ?? 0));
      setOwedToPeople(Number(data.owedSummary?.outstanding ?? 0));
      setUpcoming(data.upcoming ?? []);
      // ?? []: uma resposta guardada por uma versão antiga do app não tem
      // `alerts`.
      setAlerts(data.alerts ?? []);
      setRecentDays(data.recentDays ?? null);
      setChecklist(data.checklist ?? null);
    }

    writeCache(sKey("group"), data.group);
    writeCache(sKey("debts"), data.debts);
    writeCache(sKey("balance"), data.balance);
    writeCache(sKey("goalHighlight"), data.goalHighlight);
    writeCache(sKey("nextInvoice"), data.nextInvoice);
    writeCache(sKey("savedInSecuredCards"), data.savedInSecuredCards ?? 0);
    writeCache(sKey("owedOnCards"), data.owedOnCards ?? 0);
    writeCache(sKey("loansOutstanding"), Number(data.loansSummary?.outstanding ?? 0));
    writeCache(sKey("owedToPeople"), Number(data.owedSummary?.outstanding ?? 0));
    writeCache(sKey("upcoming"), data.upcoming ?? []);
    writeCache(mKey("personalMonthTotals"), data.personalMonthTotals);
    writeCache(mKey("personalPrevMonthTotals"), data.personalPrevMonthTotals);
    writeCache(mKey("recent"), data.recent);
    writeCache(mKey("summary"), data.summary);
    writeCache(mKey("jointSummary"), data.jointSummary);
    writeCache(mKey("budget"), data.budget);
    writeCache(mKey("categoryBudgets"), data.categoryBudgets);
    writeCache(mKey("dailyTrend"), data.dailyTrend);
    writeCache(mKey("alerts"), data.alerts ?? []);
    writeCache(mKey("recentDays"), data.recentDays ?? null);
    writeCache(sKey("checklist"), data.checklist ?? null);
    writeCache(mKey("painel"), painelFrom(data));
    // A resposta inteira, numa chave só -- deixa o load() abaixo conferir "já
    // temos este mês?" com um readCache só, em vez de adivinhar por um campo. É
    // isso que faz a busca antecipada valer a pena: sem isto, a busca dos meses
    // vizinhos gravava um cache que o load() nunca consultava, e trocar pra um
    // mês já buscado ainda pagava uma ida e volta inteira à toa.
    writeCache(mKey("full"), data);
  }

  // Um pedido só, em vez dos 7 separados que isto fazia (grupo, recentes,
  // dívidas, resumo, orçamento, orçamento por categoria, tendência diária, mais
  // 2 pros lançamentos pessoais deste mês e do anterior) -- cada um pagava a
  // sua ida e volta E a sua conferência de token do Firebase no backend, além
  // das leituras do Firestore (que já rodavam em paralelo no servidor de
  // qualquer jeito). O GET /api/dashboard junta as mesmas leituras numa
  // resposta só.
  // Guarda qual mês está *de fato* escolhido agora, lido dentro dos callbacks
  // assíncronos do load() -- o estado (`month`) não é confiável ali, porque a
  // continuação de uma resposta lenta roda depois de atualizações de estado
  // mais novas. Sem isto, trocar rápido de mês deixava a resposta de um pedido
  // mais velho e lento chegar por último e sobrescrever os dados já desenhados
  // de um mês mais novo (e desligar o isLoading do mês que ainda está
  // carregando).
  const activeMonthRef = useRef(month);
  activeMonthRef.current = month;

  // skipCache=true é o que todo recarregamento depois de uma alteração usa:
  // desenhar antes a foto *anterior* do cache desfaria na tela, por um
  // instante, a mudança que o servidor acabou de confirmar (uma divisão
  // acertada voltando pra "em aberto", um lançamento apagado reaparecendo) até
  // a busca nova corrigir. Uma simples troca de mês continua querendo o cache
  // primeiro -- é pra isso que serve a busca antecipada dos meses vizinhos.
  async function load(selectedMonth: string, options?: { skipCache?: boolean; silent?: boolean }) {
    setError(null);
    const sameGroup = sameGroupGuard();
    const mKeyLocal = (name: string) => `dashboard:${name}:${selectedMonth}:${user?.id ?? "anon"}`;
    const cached = options?.skipCache ? null : readCache<DashboardResponse>(mKeyLocal("full"));

    if (cached) {
      // Já aquecido (uma visita anterior, ou a busca antecipada do mês vizinho
      // abaixo) -- desenha na hora, sem estado de carregando, e busca de novo por
      // baixo, em silêncio, pra pegar o que mudou desde então.
      applyDashboard(selectedMonth, cached, false);
    } else if (selectedMonth === activeMonthRef.current && !options?.silent) {
      setIsLoading(true);
    }

    try {
      // Uma gravação otimista ainda a caminho (um lançamento recém-salvo) tem que
      // chegar antes, senão este GET pode responder sem ela e apagar o que o cache
      // já mostrava.
      await whenWritesSettled();
      const data = await apiRequest<DashboardResponse>(`/dashboard?month=${selectedMonth}`, { token });
      // Trocou de grupo no meio do caminho: nem tela nem cache (ver sameGroupGuard).
      if (!sameGroup()) return;
      // A pessoa pode ter trocado de mês enquanto isto estava a caminho -- a
      // resposta de um mês abandonado é descartada, em vez de sobrescrever o que
      // está na tela agora. Ainda vale guardar no cache (ver writeCache abaixo,
      // via applyDashboard), só não desenhar.
      const isStillActive = selectedMonth === activeMonthRef.current;
      applyDashboard(selectedMonth, data, !isStillActive);

      // Sem pré-carregar os meses vizinhos: cada Painel custa centenas de
      // leituras do Firestore e o plano grátis tem 50 mil por dia -- com os
      // vizinhos, abrir o app lia 3 Painéis e o login começou a cair quando
      // o app foi divulgado. Trocar de mês agora busca na hora (e fica no
      // cache do navegador e do servidor depois disso).
    } catch (err) {
      // Um mês que já estava no cache continua mostrando esses dados -- não tem por
      // que trocar por uma faixa de erro só porque uma atualização em segundo
      // plano falhou calada (a mesma regra "falha quieta" do prefetchMonth).
      // Também não mostra pra um mês de onde a pessoa já saiu.
      if (!cached && selectedMonth === activeMonthRef.current) {
        setError(err instanceof ApiError ? err.message : "Não foi possível carregar o painel");
      }
    } finally {
      if (selectedMonth === activeMonthRef.current) {
        setIsLoading(false);
      }
    }
  }

  useEffect(() => {
    load(month);
  }, [token, month]);

  // Uma gravação otimista que falhou pede a toda tela que busque a verdade de
  // novo.
  useEffect(() => {
    const refetch = () => void load(month, { skipCache: true, silent: true });
    window.addEventListener(DATA_CHANGED_EVENT, refetch);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, refetch);
  }, [token, month]);

  function toggleMoreOfMonth() {
    setShowMoreOfMonth((open) => {
      writeFlag(moreKey(user?.id), !open);
      return !open;
    });
  }

  // "Dispensar" (ou "Fechar" depois de tudo feito): some na hora; o servidor
  // confirma por trás.
  function handleDismissChecklist() {
    setChecklistDismissed(true);
    writeFlag(checklistDismissedKey(user?.id), true);
    void apiRequest("/onboarding/checklist/dismiss", { method: "POST", token }).catch(() => {
      // Sem rede: a marca local segura neste aparelho.
    });
  }

  // Atualização local imediata de uma linha removida: a linha faz a animação
  // de saída, depois sai de `recent`, e os totais do mês e a fatia da
  // categoria em que ela entrava diminuem na hora. O servidor confirma em
  // segundo plano (ver quem chama) -- nada aqui espera a rede.
  function removeLocally(tx: TransactionListRow) {
    const amount = Number(tx.amount);
    const sign = tx.transactionType === "expense" ? "expense" : "income";
    const account = group?.accounts.find((a) => a.id === tx.accountId);
    setLeavingIds((current) => new Set(current).add(tx.id));
    window.setTimeout(() => {
      setRecent((current) => current.filter((row) => row.id !== tx.id));
      setLeavingIds((current) => {
        const next = new Set(current);
        next.delete(tx.id);
        return next;
      });
    }, 280);
    if (account?.type === "personal") {
      setPersonalMonthTotals((current) => ({ ...current, [sign]: Math.max(0, current[sign] - amount) }));
    }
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

  function restoreSnapshot(snapshot: {
    recent: TransactionListRow[];
    personalMonthTotals: MonthTotals;
    summary: SummaryResponse | null;
  }) {
    setRecent(snapshot.recent);
    setPersonalMonthTotals(snapshot.personalMonthTotals);
    setSummary(snapshot.summary);
  }

  // Apagar com Desfazer: o pedido só é enviado quando o tempo de desfazer
  // acaba (ver utils/deferredDelete.ts), então desfazer nunca precisa recriar
  // nada no servidor.
  // Lançado na conta errada: passa entre a sua conta pessoal e a Nossa Conta
  // sem apagar (o guardado de um cartão garantido leva o cartão junto). Só
  // com alguém no grupo -- sozinho, a Nossa Conta não aparece.
  function moveActions(tx: TransactionListRow) {
    if (!canMoveBetweenAccounts || !canMoveAccount(tx)) return [];
    return [
      {
        key: "move",
        label: tx.accountType === "joint" ? "Passar pra minha conta" : "Passar pro grupo",
        icon: "user" as const,
        onClick: () => handleMove(tx),
      },
    ];
  }

  async function handleMove(tx: TransactionListRow) {
    const to = tx.accountType === "joint" ? "personal" : "joint";
    if (!(await confirm({ ...moveConfirm(tx, to), tone: "primary" }))) return;
    setError(null);
    try {
      await apiRequest(`/transactions/${tx.id}/account`, { method: "PATCH", token, body: { to } });
      showToast(to === "personal" ? "Passou pra sua conta" : "Passou pro grupo");
      await load(month, { skipCache: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível mudar a conta");
    }
  }

  async function handleDelete(tx: TransactionListRow) {
    const confirmed = await confirm({
      title: `Excluir “${tx.description}”?`,
      body: deleteConfirmBody(tx),
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;

    setError(null);
    const snapshot = { recent, personalMonthTotals, summary };
    const key = `tx:${tx.id}`;
    const targetMonth = month;
    removeLocally(tx);
    scheduleDeferred(key, async () => {
      try {
        await apiRequest(`/transactions/${tx.id}`, { method: "DELETE", token });
        await load(targetMonth, { skipCache: true, silent: true });
      } catch (err) {
        restoreSnapshot(snapshot);
        setError(err instanceof ApiError ? err.message : "Não foi possível excluir");
      }
    });
    showToast(`“${tx.description}” excluído`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) restoreSnapshot(snapshot);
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
    const snapshot = { recent, personalMonthTotals, summary };
    removeLocally(tx);
    try {
      await apiRequest(`/transactions/${tx.id}/recurring`, { method: "DELETE", token });
      showToast("Recorrência cancelada");
      await load(month, { skipCache: true, silent: true });
    } catch (err) {
      restoreSnapshot(snapshot);
      setError(err instanceof ApiError ? err.message : "Não foi possível cancelar a recorrência");
    }
  }

  // Atualização local da lista que o SplitStatusPill comanda direto (troca
  // otimista, desfeita se o pedido dele falhar) -- as chamadas de acertar e
  // reabrir estão naquele componente.
  function setRecentSettled(transactionId: string, nextSettled: boolean) {
    setRecent((current) => current.map((row) => (row.id === transactionId ? { ...row, isSettled: nextSettled } : row)));
  }

  // Os valores calculados abaixo têm que ficar acima de qualquer `return`
  // condicional -- são hooks (useMemo), e hook não pode ser chamado
  // condicionalmente. Conta simples (percentChange, conta do orçamento) fica
  // como const comum; o trabalho pesado com listas (filtrar e somar até 100
  // linhas, reagrupar por dia) é memorizado, pra abrir ou fechar uma janela
  // (editingTx) não refazer tudo à toa -- nenhuma dessas mudanças de estado
  // afeta estes dados.
  const income = personalMonthTotals.income;
  const expense = personalMonthTotals.expense;
  const savedInCards = personalMonthTotals.savedInCards ?? 0;
  const lentOut = personalMonthTotals.lentOut ?? 0;
  const onCard = personalMonthTotals.onCard ?? 0;
  const cardPaid = personalMonthTotals.cardPaid ?? 0;
  const prevIncome = personalPrevMonthTotals.income;
  const prevExpense = personalPrevMonthTotals.expense;
  const incomeDelta = percentChange(income, prevIncome);
  const expenseDelta = percentChange(expense, prevExpense);
  const prevMonthName = monthLongName(previousMonthParam(month));
  const monthLabel = `${monthLongName(month)} de ${month.slice(0, 4)}`;

  const { activeDebts, totalDebtRemaining } = useMemo(() => {
    const active = debts.filter((debt) => debt.remainingAmount > 0);
    return { activeDebts: active, totalDebtRemaining: active.reduce((sum, debt) => sum + debt.remainingAmount, 0) };
  }, [debts]);

  const uncategorizedShare = useMemo(() => {
    const rows = summary?.byCategory ?? [];
    const total = rows.reduce((sum, row) => sum + Number(row.total), 0);
    const uncategorized = Number(rows.find((row) => row.categoryId === null)?.total ?? 0);
    return total > 0 ? uncategorized / total : 0;
  }, [summary]);

  const categoryRows = useMemo(() => (summary?.byCategory ?? []).slice(0, 6), [summary]);
  const categoryMax = Math.max(1, ...categoryRows.map((row) => Number(row.total)));

  // "Seu dinheiro hoje": o que está nas contas que esta pessoa pode ver (a dela
  // + a Nossa Conta -- o backend nunca manda o saldo pessoal de mais ninguém)
  // mais o que está guardado em cartões com limite garantido.
  const visibleAccounts = group?.accounts ?? [];
  const accountsTotal = visibleAccounts.reduce((sum, account) => sum + account.balance, 0);
  // Guardado em metas também é seu (saiu da conta, ou já estava guardado).
  const moneyTotal = accountsTotal + savedInSecuredCards + painel.savedInGoals;
  // Barra de "Onde está seu dinheiro": uma fatia por linha positiva, na
  // ordem da lista, e a bolinha de cada linha usa a mesma cor. Linha
  // negativa (conta no vermelho, o que você deve) fica fora da barra e ganha
  // bolinha vermelha.
  const moneySlices = [
    ...visibleAccounts.map((account) => ({ key: `acc-${account.id}`, value: account.balance })),
    { key: "goals", value: painel.savedInGoals },
    { key: "cards", value: savedInSecuredCards },
    { key: "loans", value: loansOutstanding },
  ].filter((slice) => slice.value > 0);
  const sliceTotal = moneySlices.reduce((sum, slice) => sum + slice.value, 0);
  const sliceColor = (key: string) => {
    const index = moneySlices.findIndex((slice) => slice.key === key);
    return index < 0 ? "var(--status-critical)" : MONEY_COLORS[index % MONEY_COLORS.length];
  };


  // "Dá pra gastar por dia": só pro mês que está sendo vivido -- olhando um mês
  // passado, "até o fim do mês" não quer dizer nada.
  // Compra no crédito vai pra fatura: não tira do saldo agora. Pagar a
  // fatura é que tira.
  const monthLeft = income - expense + onCard - cardPaid - savedInCards - lentOut;
  const dailyAllowance = useMemo(() => {
    if (month !== currentMonthParam()) return null;
    const today = new Date();
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const daysLeft = daysInMonth - today.getDate() + 1;
    return monthLeft / daysLeft;
  }, [month, monthLeft]);

  const categoryCapById = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of categoryBudgets) {
      if (row.capAmount !== null) map.set(row.categoryId, Number(row.capAmount));
    }
    return map;
  }, [categoryBudgets]);

  const cap = budget?.budget ? Number(budget.budget.capAmount) : null;
  const spent = budget?.spent ?? 0;
  const budgetRawPercent = cap ? (spent / cap) * 100 : 0;
  const budgetPercent = Math.min(100, budgetRawPercent);
  const budgetSeverity = budgetRawPercent >= 100 ? "over" : budgetRawPercent >= 80 ? "warning" : "";

  const recentGroups = useMemo(() => groupByDay(recent), [recent]);
  const visibleUpcoming = upcoming.filter((item) => moduleOn(UPCOMING_MODULE[item.kind] ?? "payables"));

  const jointAccount = group?.accounts.find((account) => account.type === "joint");
  const canMoveBetweenAccounts = Boolean(jointAccount) && (group?.members.length ?? 0) > 1;
  // Ordem fixa: você primeiro, depois os outros ordenados pelo id -- a mesma
  // regra da ParPage, pra cor de cada pessoa não ficar trocando entre as duas
  // telas.
  const orderedMembers = useMemo(() => {
    if (!group || !user) return [];
    const others = group.members.filter((member) => member.id !== user.id).sort((a, b) => a.id.localeCompare(b.id));
    return [{ id: user.id, displayName: "Você" }, ...others];
  }, [group, user]);
  const jointSpentByUser = (memberId: string) =>
    Number(jointSummary?.byPayer.find((row) => row.payerId === memberId)?.total ?? 0);
  const memberName = (memberId: string) =>
    memberId === user?.id ? "Você" : (group?.members.find((member) => member.id === memberId)?.displayName ?? "Alguém do grupo");
  // "Quem pagou o quê": quanto cada um pagou da conta conjunta no mês.
  const payers = orderedMembers.map((member, index) => ({
    ...member,
    total: jointSpentByUser(member.id),
    color: personColor(index),
  }));
  const lastDayOfMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  // O que mudou no mês, em frases curtas (card "Insights do mês").
  const insights: Insight[] = [];
  if (expenseDelta !== null && prevExpense > 0 && Math.abs(expenseDelta) >= 1) {
    insights.push(
      expenseDelta < 0
        ? { tone: "good", icon: "trend", title: `Você gastou ${Math.round(-expenseDelta)}% a menos que em ${prevMonthName}.`, detail: "Continue assim." }
        : { tone: "bad", icon: "trend", title: `Você gastou ${Math.round(expenseDelta)}% a mais que em ${prevMonthName}.`, detail: "Vale olhar as categorias." }
    );
  }
  const topGoal = [...painel.goals].sort((a, b) => Number(b.currentAmount) / Number(b.targetAmount || 1) - Number(a.currentAmount) / Number(a.targetAmount || 1))[0];
  if (topGoal && moduleOn("goals")) {
    const percent = Math.min(100, Math.round((Number(topGoal.currentAmount) / Number(topGoal.targetAmount || 1)) * 100));
    insights.push({ tone: "violet", icon: "target", title: `A meta ${topGoal.name} está ${percent}% concluída.` });
  }
  for (const alert of alerts.slice(0, 2)) {
    insights.push({ tone: alert.severity === "critical" ? "bad" : "warn", icon: "alert", title: alert.message });
  }

  if (error && !group) {
    return (
      <AppLayout wide>
        <p className="alert" role="alert">
          {error}
        </p>
      </AppLayout>
    );
  }

  if (!group) {
    return (
      <AppLayout wide>
        <DashboardSkeleton />
      </AppLayout>
    );
  }

  return (
    <AppLayout wide>
      <div className="dashboard painel">
        <div className="painel-top">
          <div className="dashboard-greeting">
            <h1>{greeting()}, {user?.displayName?.split(" ")[0]}!</h1>
            <p className="card-subtitle">Aqui está como anda o seu dinheiro em {monthLabel}.</p>
          </div>
          <MonthPicker value={month} onChange={setMonth} isLoading={isLoading} />
        </div>

        {/* Só aparece enquanto isLoading -- um mês que não estava no cache
            está sendo buscado de verdade. Um mês que já estava no cache nunca
            liga o isLoading, então trocar entre meses vistos há pouco nunca
            mostra isto. */}
        <div className={`top-progress${isLoading ? " is-loading" : ""}`} aria-hidden="true">
          <div className="top-progress-fill" />
        </div>

        <div className={`dashboard-content${isLoading ? " is-loading" : ""}`} aria-busy={isLoading}>
          {/* 1. Os números do mês. O primeiro (azul) é o saldo do mês: o mais
              importante. Logo abaixo dele, "Pode gastar hoje". */}
          <section className="ui-kpis" aria-label="Resumo do mês">
            <div className="ui-kpi is-hero">
              <div className="ui-kpi-text">
                <span className="ui-kpi-label">Saldo de {monthLongName(month)}</span>
                <span className="ui-kpi-value">
                  <AnimatedNumber value={monthLeft} countUp />
                </span>
                {dailyAllowance !== null && (
                  <span className="ui-hero-daily">
                    <span>Pode gastar hoje</span>
                    <strong>
                      <AnimatedNumber value={Math.max(0, dailyAllowance)} countUp />
                    </strong>
                    {dailyAllowance > 0 && <small>por dia, até o dia {lastDayOfMonth}</small>}
                  </span>
                )}
                {onCard > 0 && (
                  <small className="ui-hero-note">
                    <strong>{formatCurrency(onCard)}</strong> no cartão este mês. Sai do saldo quando você pagar a fatura.
                  </small>
                )}
                {dailyAllowance !== null && dailyAllowance <= 0 && income > 0 && (
                  <small className="ui-hero-note">Você já gastou mais do que entrou este mês.</small>
                )}
                {totalDebtRemaining + owedOnCards + owedToPeople > 0 && (
                  <small className="ui-hero-note">
                    Contando o que você deve:{" "}
                    <strong>{formatCurrency(moneyTotal + loansOutstanding - totalDebtRemaining - owedOnCards - owedToPeople)}</strong>
                  </small>
                )}
              </div>
            </div>
            <Kpi icon="download" tone="good" label="Entrou no mês" value={formatCurrency(income)}>
              <Delta value={incomeDelta} suffix={`vs ${prevMonthName}`} />
            </Kpi>
            <Kpi icon="upload" tone="bad" label="Saiu no mês" value={formatCurrency(expense)}>
              <Delta value={expenseDelta} goodWhenUp={false} suffix={`vs ${prevMonthName}`} />
            </Kpi>
            <Kpi icon="bank" label="Na conta hoje" value={formatCurrency(moneyTotal)}>
              <small className="ui-muted">
                {savedInCards > 0 ? `${formatCurrency(savedInCards)} guardado este mês` : "Contas, metas e cartões"}
              </small>
            </Kpi>
          </section>
          {moduleOn("loans") && (loansOutstanding > 0 || lentOut !== 0) && (
            <p className="ui-muted" style={{ margin: "-0.25rem 0 0" }}>
              {lentOut > 0
                ? `${formatCurrency(lentOut)} emprestados este mês. Vai voltar pra você.`
                : lentOut < 0
                ? `${formatCurrency(-lentOut)} de empréstimos voltaram pra você este mês.`
                : `${formatCurrency(loansOutstanding)} emprestados ainda vão voltar pra você.`}
            </p>
          )}

          {checklist && !checklistDismissed && (
            <div className="ui-grid">
              <FirstStepsCard checklist={checklist} onDismiss={handleDismissChecklist} />
            </div>
          )}

          {/* Os cartões, do jeito de cartãozinho, logo no começo (com a cor escolhida). */}
          {moduleOn("cards") && month === currentMonthParam() && <CardTiles />}

          {/* 2. Entradas e saídas dos últimos meses | categorias do mês */}
          <div className="ui-grid cols-12-8">
            <CashflowCard points={painel.trend6m} />
            <CategoryDonutCard
              rows={(summary?.byCategory ?? []).map((row) => ({ name: row.categoryName ?? "Sem categoria", total: Number(row.total) }))}
              total={Number(summary?.total ?? 0)}
            />
          </div>

          {isUncatOpen && (
            <UncategorizedModal
              month={month}
              onClose={() => setIsUncatOpen(false)}
              onSaved={() => load(month, { skipCache: true, silent: true })}
            />
          )}
          {isImportOpen && (
            <ImportStatementModal onClose={() => setIsImportOpen(false)} onImported={() => load(month, { skipCache: true, silent: true })} />
          )}

          {/* 3. O que precisa de atenção (vence, banco, sem categoria). No PC,
              "Primeiros passos" fica do lado, pra não sobrar um vazio à direita. */}
          <div className="ui-grid cols-3">
          <section className="card painel-attention" aria-label="Precisa de atenção">
            <div className="section-header">
              <p className="card-title">Precisa de atenção</p>
              {showBills && (
                <Link to="/contas" className="link">
                  Ver tudo
                </Link>
              )}
            </div>
            {month === currentMonthParam() && <BillRemindersCard onChanged={() => load(month, { skipCache: true, silent: true })} />}
            <ul className="painel-att-list">
              {nudges.bankTotal > 0 && (
                <li>
                  <button type="button" className="painel-att-row" onClick={() => setIsImportOpen(true)}>
                    <span className="painel-att-badge" aria-hidden="true">
                      <Icon name="bank" />
                    </span>
                    <span className="painel-att-text">
                      <strong>
                        {nudges.bankTotal} {nudges.bankTotal === 1 ? "lançamento novo" : "lançamentos novos"} do banco
                      </strong>
                      <small>{nudges.banks.join(", ")} · revisar e importar</small>
                    </span>
                    <Icon name="chevron" className="icon painel-att-chevron" />
                  </button>
                </li>
              )}
              {nudges.uncategorized > 0 && (
                <li>
                  <button type="button" className="painel-att-row" onClick={() => setIsUncatOpen(true)}>
                    <span className="painel-att-badge warn" aria-hidden="true">
                      <Icon name="alert" />
                    </span>
                    <span className="painel-att-text">
                      <strong>
                        {nudges.uncategorized} {nudges.uncategorized === 1 ? "gasto sem categoria" : "gastos sem categoria"}
                      </strong>
                      <small>ficam fora dos relatórios · organizar</small>
                    </span>
                    <Icon name="chevron" className="icon painel-att-chevron" />
                  </button>
                </li>
              )}
              {alerts.map((alert) => (
                <li key={alert.id}>
                  <div className={`painel-att-row is-static severity-${alert.severity}`}>
                    <span className={`painel-att-badge${alert.severity === "critical" ? " bad" : " warn"}`} aria-hidden="true">
                      <Icon name="alert" />
                    </span>
                    <span className="painel-att-text">
                      <strong>{alert.message}</strong>
                    </span>
                  </div>
                </li>
              ))}
              {visibleUpcoming.map((item) => (
                <li key={item.id}>
                  <Link to={item.link} className={`painel-att-row${item.daysUntil < 0 ? " overdue" : ""}`}>
                    <span className={`painel-att-date${item.daysUntil < 0 ? " bad" : item.daysUntil <= 3 ? " warn" : ""}`}>
                      <strong>{item.dueDate.slice(8, 10)}</strong>
                      <small>{MONTH_SHORT[Number(item.dueDate.slice(5, 7)) - 1]}</small>
                    </span>
                    <span className="painel-att-text">
                      <strong className="text-truncate">{item.title}</strong>
                      <small>
                        {upcomingWhen(item)} · {item.detail}
                      </small>
                    </span>
                    <span className={`painel-att-amount ${item.direction}${item.amountMode ? ` ${item.amountMode}` : ""}`}>
                      {item.direction === "receive" ? "+" : ""}
                      {item.amountMode === "unknown" && item.amount === 0
                        ? "sem valor"
                        : `${item.amountMode ? "≈ " : ""}${formatCurrency(item.amount)}`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {nudges.bankTotal === 0 && nudges.uncategorized === 0 && alerts.length === 0 && visibleUpcoming.length === 0 && (
              <p className="empty-state">Tudo em dia. Nada vence nos próximos 7 dias.</p>
            )}
          </section>
          {moduleOn("goals") && <GoalsMiniCard goals={painel.goals} />}
          <InsightsCard insights={insights} />
          </div>

          {payers.length > 1 && (
            <CoupleBand shared={payers.reduce((sum, payer) => sum + payer.total, 0)} payers={payers} />
          )}

          {firstImport.show && (
            <div className="card first-import">
              <span className="first-import-icon" aria-hidden="true">
                <Icon name="upload" />
              </span>
              <div className="first-import-text">
                <p className="card-title">Comece pelo extrato do banco</p>
                <p className="card-subtitle">Mande o extrato e o PAR. monta o seu mês.</p>
                <div className="first-import-actions">
                  <button type="button" className="btn btn-primary" onClick={() => setIsImportOpen(true)}>
                    Importar extrato
                  </button>
                  <button type="button" className="btn btn-outline" onClick={firstImport.dismiss}>
                    Prefiro lançar na mão
                  </button>
                </div>
              </div>
            </div>
          )}
          {month === currentMonthParam() && user && <MonthCloseCard token={token} />}

          <div className="ui-grid cols-2">
          {recentDays && <RecentDaysCard data={recentDays} />}
          <section className="card" aria-label="Últimos lançamentos">
            <div className="section-header">
              <p className="card-title">Últimos lançamentos</p>
              {moduleOn("reports") && (
                <Link to="/reports" className="link">
                  Extrato
                </Link>
              )}
            </div>
            {recent.length === 0 ? (
              <EmptyState
                art="receipt"
                action={
                  <Link to="/transactions/new" className="btn btn-primary btn-sm">
                    Lançar um gasto
                  </Link>
                }
              >
                Nada lançado neste mês ainda.
              </EmptyState>
            ) : (
              <ul className="transaction-list">
                {recentGroups.map((dayGroup) => (
                  <Fragment key={dayGroup.label}>
                    <li className="date-group-header">{dayGroup.label}</li>
                    {dayGroup.items.map((tx) => (
                      <li key={tx.id} className={`transaction-row${flowClass(tx)}${leavingIds.has(tx.id) ? " is-leaving" : ""}`}>
                        <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
                        <div className="transaction-info">
                          <span className="transaction-desc">
                            <span className="text-truncate">{tx.description}</span>
                            {tx.recurringGroupId && (
                              <span className="badge recurring-badge" title="Recorrente">
                                Mensal
                              </span>
                            )}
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
                                onOptimisticChange={(next) => setRecentSettled(tx.id, next)}
                                onSettled={() => load(month, { skipCache: true })}
                                onError={(message) => setError(message)}
                              />
                            )}
                          </span>
                        </div>
                        <span className={`transaction-amount ${tx.transactionType}`}>
                          {tx.transactionType === "income" ? "+" : "-"}
                          {formatCurrency(Number(tx.amount))}
                        </span>
                        {(!isReadOnlyRow(tx) || moveActions(tx).length > 0 || canDeleteSecuredTransfer(tx)) && (
                          <div className="transaction-row-actions">
                            {!isReadOnlyRow(tx) && (
                              <button type="button" className="btn-icon" title="Editar" onClick={() => setEditingTx(tx)}>
                                <Icon name="pencil" />
                              </button>
                            )}
                            <RowActionsMenu
                              actions={[
                                ...moveActions(tx),
                                ...(canDeleteSecuredTransfer(tx)
                                  ? [
                                      {
                                        key: "delete",
                                        label: "Excluir",
                                        icon: "trash" as const,
                                        danger: true,
                                        onClick: () => handleDelete(tx),
                                      },
                                    ]
                                  : []),
                                ...(isReadOnlyRow(tx) ? [] : [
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
                                  ? []
                                  : [
                                      {
                                        key: "delete",
                                        label: "Excluir",
                                        icon: "trash" as const,
                                        danger: true,
                                        onClick: () => handleDelete(tx),
                                      },
                                    ]),
                                ]),
                              ]}
                            />
                          </div>
                        )}
                      </li>
                    ))}
                  </Fragment>
                ))}
              </ul>
            )}
          </section>

          </div>

          {/* O resto do mês fica recolhido: abre e fecha, e o app lembra. */}
          <button
            type="button"
            className="painel-more-toggle"
            aria-expanded={showMoreOfMonth}
            onClick={toggleMoreOfMonth}
          >
            {showMoreOfMonth ? "Ver menos" : "Ver mais do mês"}
            <Icon name="chevron" />
          </button>

          {showMoreOfMonth && (
            <>
          <div className="painel-grid painel-split">
            <section className="card money-card" aria-label="Onde está seu dinheiro">
              <p className="card-title">Onde está seu dinheiro</p>
              <p className="money-card-total">
                <AnimatedNumber value={moneyTotal} countUp />
              </p>
              {sliceTotal > 0 && (
                <div className="money-bar" role="img" aria-label="Como o dinheiro está dividido">
                  {moneySlices.map((slice) => (
                    <span key={slice.key} style={{ width: `${(slice.value / sliceTotal) * 100}%`, background: sliceColor(slice.key) }} />
                  ))}
                </div>
              )}
              <ul className="money-card-list">
                {visibleAccounts.map((account) => (
                  <li key={account.id}>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor(`acc-${account.id}`) }} aria-hidden="true" />
                      {account.name}
                    </span>
                    <strong className={account.balance < 0 ? "danger-text" : ""}>{formatCurrency(account.balance)}</strong>
                  </li>
                ))}
                {moduleOn("goals") && painel.savedInGoals > 0 && (
                  <li>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor("goals") }} aria-hidden="true" />
                      <Link to="/goals" className="link">
                        Guardado em metas
                      </Link>
                    </span>
                    <strong>{formatCurrency(painel.savedInGoals)}</strong>
                  </li>
                )}
                {moduleOn("cards") && savedInSecuredCards > 0 && (
                  <li>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor("cards") }} aria-hidden="true" />
                      <Link to="/cards" className="link">
                        Guardado em cartões
                      </Link>
                    </span>
                    <strong>{formatCurrency(savedInSecuredCards)}</strong>
                  </li>
                )}
                {moduleOn("loans") && loansOutstanding > 0 && (
                  <li>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor("loans") }} aria-hidden="true" />
                      <Link to="/loans" className="link">
                        Vão te pagar
                      </Link>
                    </span>
                    <strong>{formatCurrency(loansOutstanding)}</strong>
                  </li>
                )}
                {moduleOn("loans") && owedToPeople > 0 && (
                  <li>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor("owe") }} aria-hidden="true" />
                      <Link to="/loans?lado=devo" className="link">
                        Você deve pra pessoas
                      </Link>
                    </span>
                    <strong className="owe-text">−{formatCurrency(owedToPeople)}</strong>
                  </li>
                )}
                {moduleOn("debts") && totalDebtRemaining > 0 && (
                  <li>
                    <span>
                      <span className="money-dot" style={{ background: sliceColor("debts") }} aria-hidden="true" />
                      <Link to="/a-pagar?aba=dividas" className="link">
                        Dívidas em aberto
                      </Link>
                    </span>
                    <strong className="owe-text">−{formatCurrency(totalDebtRemaining)}</strong>
                  </li>
                )}
              </ul>
              {/* O outro lado: tira dívidas e faturas/parcelas de cartão em
                  aberto, pra o número não mostrar só o que vai entrar. */}
              {totalDebtRemaining + owedOnCards + owedToPeople > 0 && (
                <p className="money-card-future money-card-owed">
                  Depois de pagar o que deve:{" "}
                  <strong
                    className={
                      moneyTotal + loansOutstanding - totalDebtRemaining - owedOnCards - owedToPeople < 0 ? "danger-text" : ""
                    }
                  >
                    {formatCurrency(moneyTotal + loansOutstanding - totalDebtRemaining - owedOnCards - owedToPeople)}
                  </strong>
                </p>
              )}
              <p className="card-subtitle">Tudo o que foi lançado até hoje.</p>
            </section>

            <div className="painel-side">
            {moduleOn("cards") && (
            <section className="card painel-cards" aria-label="Cartões">
              <div className="section-header">
                <p className="card-title">Cartões</p>
                <Link to="/cards" className="link">
                  Ver cartões
                </Link>
              </div>
              {painel.cards.length === 0 ? (
                <p className="empty-state">
                  Nenhum cartão ainda.{" "}
                  <Link to="/cards" className="link">
                    Cadastrar
                  </Link>
                </p>
              ) : (
                <ul className="painel-card-list">
                  {painel.cards.map((card) => {
                    const limit = card.limit !== null ? Number(card.limit) : null;
                    const used = card.limitUsed !== null ? Number(card.limitUsed) : null;
                    const percent = limit && used !== null ? (used / limit) * 100 : 0;
                    const tone = percent >= 100 ? "over" : percent >= 80 ? "warning" : "ok";
                    return (
                      <li key={card.id}>
                        <div className="painel-card-top">
                          {/* Toca no nome e abre a fatura do cartão (CardStatementPage). */}
                          <Link to={`/cards/${card.id}/fatura`} className="painel-card-link painel-card-name">
                            <strong>{card.name}</strong>
                          </Link>
                          {limit !== null && used !== null ? (
                            <span className={`painel-card-state ${tone}`}>{Math.round(percent)}% do limite</span>
                          ) : (
                            <Link to="/cards" className="link">
                              Cadastrar limite
                            </Link>
                          )}
                        </div>
                        {limit !== null && used !== null && (
                          <div className="progress-track card-limit-track" role="img" aria-label={`${card.name}: ${Math.round(percent)}% do limite usado`}>
                            <div className={`progress-fill ${tone === "ok" ? "" : tone}`} style={{ width: `${Math.min(100, percent)}%` }} />
                          </div>
                        )}
                        <div className="painel-card-sub">
                          {limit !== null && used !== null ? (
                            <>
                              <span>
                                {formatCurrency(used)} de {formatCurrency(limit)}
                              </span>
                              <span>{used >= limit ? `passou ${formatCurrency(used - limit)}` : `sobram ${formatCurrency(limit - used)}`}</span>
                            </>
                          ) : (
                            <span>
                              {card.statementIsPaid
                                ? "Fatura paga"
                                : Number(card.statementTotal) > 0
                                ? `Fatura de ${formatCurrency(Number(card.statementTotal))} · ${dueLabel(daysUntil(card.dueDate))}`
                                : "Sem compras na fatura atual"}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            )}

            <section className={`card budget-card${cap ? "" : " is-empty"}`} aria-label="Orçamento do mês">
              <div className="budget-header">
                <p className="card-title">Orçamento do mês</p>
                <Link to="/account#orcamento" className="link">
                  {cap ? "Ajustar" : "Definir teto"}
                </Link>
              </div>
              {cap ? (
                <div className="budget-ring-row">
                  <CircularProgress
                    percent={budgetPercent}
                    size={92}
                    strokeWidth={9}
                    trackColor="var(--tan-track)"
                    color={
                      budgetSeverity === "over"
                        ? "var(--status-critical)"
                        : budgetSeverity === "warning"
                          ? "var(--status-warning)"
                          : "var(--color-primary)"
                    }
                  >
                    <span className="budget-ring-percent">{Math.round(budgetRawPercent)}%</span>
                  </CircularProgress>
                  <div className="budget-ring-details">
                    <span className="budget-amounts">
                      {formatCurrency(spent)} de {formatCurrency(cap)}
                    </span>
                    <p className={`budget-status ${budgetSeverity || "good"}`}>
                      {budgetSeverity === "over"
                        ? "Passou do orçamento"
                        : budgetSeverity === "warning"
                          ? "Perto do limite"
                          : "Tudo sob controle"}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="empty-state">Diga quanto quer gastar no mês e acompanhe aqui.</p>
              )}
            </section>
            </div>
          </div>

          <div className="painel-grid painel-2">
            <section className="card" aria-label="Pra onde foi o dinheiro">
              <div className="section-header">
                <p className="card-title">Pra onde foi o dinheiro</p>
                {moduleOn("reports") && (
                  <Link to="/reports" className="link">
                    Relatório
                  </Link>
                )}
              </div>
              {uncategorizedShare >= 0.5 && (
                <p className="report-insight">
                  <Icon name="spark" />
                  <span>
                    {Math.round(uncategorizedShare * 100)}% dos gastos estão sem categoria.{" "}
                    <button type="button" className="link-button" onClick={() => setIsUncatOpen(true)}>
                      Organizar
                    </button>{" "}
                    pra ver pra onde o dinheiro vai.
                  </span>
                </p>
              )}
              {categoryRows.length === 0 ? (
                <p className="empty-state">Nenhum gasto neste mês.</p>
              ) : (
                <ul className="painel-cat-list">
                  {categoryRows.map((row) => {
                    const value = Number(row.total);
                    const categoryCap = row.categoryId ? categoryCapById.get(row.categoryId) : undefined;
                    const capPercent = categoryCap ? (value / categoryCap) * 100 : 0;
                    const capTone = capPercent >= 100 ? "over" : capPercent >= 80 ? "warning" : "";
                    return (
                      <li key={row.categoryId ?? "none"}>
                        <span className="painel-cat-name">{row.categoryName ?? "Sem categoria"}</span>
                        <span className="painel-cat-track" aria-hidden="true">
                          <span style={{ width: `${Math.max(2, (value / categoryMax) * 100)}%` }} />
                        </span>
                        <span className="painel-cat-value">{formatCurrency(value)}</span>
                        {categoryCap !== undefined && (
                          <span className={`painel-cat-cap ${capTone}`}>
                            {Math.round(capPercent)}% do teto de {formatCurrency(categoryCap)}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section className="card" aria-label="Entrou e saiu nos últimos 6 meses">
              <div className="section-header">
                <p className="card-title">Entrou e saiu</p>
                <span className="card-subtitle">últimos 6 meses</span>
              </div>
              <div className="painel-legend">
                <span>
                  <i style={{ background: "var(--series-1)" }} />
                  Entrou
                </span>
                <span>
                  <i style={{ background: "var(--series-2)" }} />
                  Saiu
                </span>
              </div>
              {painel.trend6m.length > 0 ? (
                <InOutMonthsChart months={painel.trend6m.map((point) => ({ month: point.month, income: point.income, expense: point.expense }))} />
              ) : (
                <p className="empty-state">Sem lançamentos nos últimos meses.</p>
              )}
            </section>
          </div>

          {moduleOn("goals") && (
          <section className="card" aria-label="Metas">
            <div className="section-header">
              <p className="card-title">Metas</p>
              <Link to="/goals" className="link">
                Ver metas
              </Link>
            </div>
            {painel.goals.length === 0 ? (
              <p className="empty-state">
                Nenhuma meta em andamento.{" "}
                <Link to="/goals" className="link">
                  Criar uma
                </Link>
              </p>
            ) : (
              <ul className="painel-goal-list">
                {painel.goals.map((goal) => {
                  const current = Number(goal.currentAmount);
                  const target = Number(goal.targetAmount);
                  const monthly = minimumMonthlySaving(target, current, goal.deadline);
                  return (
                    <li key={goal.id}>
                      <Link to="/goals" className="painel-goal">
                        <span className="painel-goal-icon">{initialOf(goal.name)}</span>
                        <span className="painel-goal-body">
                          <span className="painel-goal-top">
                            <strong>{goal.name}</strong>
                            <span>
                              {formatCurrency(current)} de {formatCurrency(target)}
                            </span>
                          </span>
                          <span className="progress-track thin">
                            <span className="progress-fill" style={{ width: `${target > 0 ? Math.min(100, (current / target) * 100) : 0}%` }} />
                          </span>
                          {monthly && (
                            <small>
                              Guarde {formatCurrency(monthly.perMonth)}/mês pra chegar no prazo
                              {goal.itemsCount > 0 ? ` · ${goal.itemsCount} submetas` : ""}
                            </small>
                          )}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          )}

          {/* Casal: quem pagou o quê da conta conjunta (detalhe na tela Par). */}
          {jointAccount && orderedMembers.length > 1 && (
            <SplitSummary
              payers={payers}
              accountName={jointAccount.name}
              currentUserId={user?.id}
              memberName={memberName}
              settlements={balance?.balances}
              settleHref="/par"
            />
          )}

          {moduleOn("debts") && activeDebts.length > 0 && (
            <section className="card" aria-label="Dívidas">
              <div className="section-header">
                <p className="card-title">Dívidas</p>
                <Link to="/a-pagar?aba=dividas" className="link">
                  Ver tudo
                </Link>
              </div>
              <ul className="category-breakdown">
                {activeDebts.slice(0, 3).map((debt) => {
                  const percent = Math.round((debt.paidAmount / Number(debt.totalAmount)) * 100);
                  return (
                    <li key={debt.id}>
                      <div className="category-row-header">
                        <span>{debt.name}</span>
                        <span className="value">{formatCurrency(debt.remainingAmount)}</span>
                      </div>
                      <div className="progress-track thin">
                        <div className="progress-fill" style={{ width: `${percent}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
            </>
          )}
        </div>
      </div>

      {editingTx && (
        <EditTransactionModal
          transaction={editingTx}
          onClose={() => setEditingTx(null)}
          onSaved={() => load(month, { skipCache: true })}
        />
      )}
      {editingRecurringTx && (
        <EditRecurringModal
          transaction={editingRecurringTx}
          onClose={() => setEditingRecurringTx(null)}
          onSaved={() => load(month, { skipCache: true })}
        />
      )}
    </AppLayout>
  );
}

// Conta nova (nenhum lançamento, nunca): o Painel abre sugerindo trazer o
// extrato, que é o jeito mais rápido de o app ter os números do casal. Só
// consulta o servidor quando o mês atual está vazio, e "Prefiro lançar na
// mão" esconde de vez (por pessoa, neste aparelho).
function useFirstImportPrompt(userId: string | undefined, token: string | null, monthIsEmpty: boolean) {
  const key = userId ? `par:first-import-dismissed:${userId}` : null;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return key ? localStorage.getItem(key) === "1" : true;
    } catch {
      return false;
    }
  });
  const [neverLogged, setNeverLogged] = useState(false);

  useEffect(() => {
    if (!monthIsEmpty || dismissed || !token) {
      setNeverLogged(false);
      return;
    }
    let active = true;
    apiRequest<unknown[]>("/transactions?limit=1", { token })
      .then((rows) => active && setNeverLogged(rows.length === 0))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [monthIsEmpty, dismissed, token]);

  return {
    show: monthIsEmpty && neverLogged && !dismissed,
    dismiss: () => {
      setDismissed(true);
      try {
        if (key) localStorage.setItem(key, "1");
      } catch {
        // só conveniência
      }
    },
  };
}

// Avisos curtos no topo do Painel: lançamentos que o banco conectado mandou
// e ainda não foram importados, e gastos do mês sem categoria. Recarrega
// quando uma das janelas (importar / organizar) fecha.
function useDashboardNudges(token: string | null, month: string, paused: boolean) {
  const [bank, setBank] = useState<{ total: number; banks: string[] }>({ total: 0, banks: [] });
  const [uncategorized, setUncategorized] = useState(0);
  useEffect(() => {
    if (!token || paused) return;
    apiRequest<{ total: number; banks: string[]; imported?: number }>("/open-finance/pending", { token })
      .then((res) => {
        setBank(res);
        // Ao abrir, o PAR. foi buscar no banco e entrou coisa nova: atualiza o
        // saldo e o sininho.
        if (res.imported) {
          window.dispatchEvent(new Event(DATA_CHANGED_EVENT));
          window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
        }
      })
      .catch(() => setBank({ total: 0, banks: [] }));
    apiRequest<{ count: number }>(`/transactions/uncategorized?month=${month}`, { token })
      .then((res) => setUncategorized(res.count))
      .catch(() => setUncategorized(0));
  }, [token, month, paused]);
  return { bankTotal: bank.total, banks: bank.banks, uncategorized };
}
