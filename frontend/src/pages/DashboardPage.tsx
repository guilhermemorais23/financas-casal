import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { BudgetLine } from "../components/BudgetLine";
import { CategorySheet } from "../components/CategorySheet";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { DashboardSkeleton } from "../components/Skeleton";
import { Icon, type IconName } from "../components/Icon";
import { DayNotice, type Notice } from "../components/DayNotice";
import { EditRecurringModal } from "../components/EditRecurringModal";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { ImportStatementModal } from "../components/ImportStatementModal";
import { UncategorizedModal } from "../components/UncategorizedModal";
import { MonthPicker } from "../components/MonthPicker";
import { MonthCloseCard } from "../components/MonthCloseCard";
import { DailyPoints, MoneySheet, type DayBalance } from "../components/MoneySheet";
import { MonthBars } from "../components/MonthBars";
import { Sheet } from "../components/Sheet";
import { repeatHref } from "../utils/quickEntry";
import { SplitStatusPill } from "../components/SplitStatusPill";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, monthLongName, parseLocalDate } from "../utils/format";
import { bankName } from "../utils/bankName";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { DATA_CHANGED_EVENT, whenWritesSettled } from "../utils/pendingWrites";
import { INBOX_CHANGED_EVENT } from "../components/NotificationBell";
import { paymentMethodLabel, type PaymentMethod } from "../utils/paymentMethod";
import {
  canDeleteFromStatement,
  canDeleteSecuredTransfer,
  canMoveAccount,
  deleteConfirmBody,
  isReadOnlyRow,
  moveConfirm,
  type LinkKind,
} from "../utils/linkedTransaction";
import { BillReminderSheets, type BillReminder } from "../components/BillReminders";
import { EmptyState } from "../components/EmptyState";
import { CategoryIcon } from "../components/CategoryIcon";
import { FreeHero } from "../components/FreeHero";
import { MoneyCards } from "../components/MoneyCards";
import { SpendSummary } from "../components/SpendSummary";
import { FirstStepsCard, type Checklist } from "../components/FirstStepsCard";
import { CARD_COLOR_STYLES, guessColor, type CardColor } from "../components/CardTiles";
import { CardUsage, type CardSummary } from "../components/CardUsage";
import { CategoryDonutCard, type DonutSlice } from "../components/DashboardV2";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { HiddenValuesContext } from "../hooks/useMoney";
import { useModules } from "../hooks/useModules";
import type { ModuleKey } from "../utils/preferences";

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
  remainingAmount: number;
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
  balance: BalanceResponse;
  budget: BudgetResponse;
  personalMonthTotals: MonthTotals;
  // Opcional: respostas em cache de uma versão antiga não têm.
  savedInSecuredCards?: number;
  owedOnCards?: number;
  // "Eu devo": o que você pegou emprestado com pessoas e ainda vai devolver.
  owedSummary?: { outstanding: string; overdue: string; overdueCount: number };
  // Opcional: respostas em cache de uma versão antiga não têm.
  upcoming?: UpcomingItem[];
  trend6m: MonthlyTrendPoint[];
  alerts: AlertRow[];
  // Painel novo (opcional: cache de versão antiga não tem).
  accountsDaily?: DayBalance[];
  savedInGoals?: number;
  cardsSummary?: CardSummary[];
  // "Primeiros passos" -- null quando a pessoa dispensou ou já acabou faz
  // tempo (opcional: cache antigo não tem).
  checklist?: Checklist | null;
  // O que ainda sai da conta pessoal até o fim do mês, por tipo (null em outro
  // mês; opcional: cache antigo não tem).
  leftToPay?: LeftToPay | null;
}

interface PainelData {
  accountsDaily: DayBalance[];
  trend6m: MonthlyTrendPoint[];
  savedInGoals: number;
  cards: CardSummary[];
  leftToPay?: LeftToPay | null;
}

const EMPTY_PAINEL: PainelData = { accountsDaily: [], trend6m: [], savedInGoals: 0, cards: [] };

function painelFrom(data: DashboardResponse): PainelData {
  return {
    accountsDaily: data.accountsDaily ?? [],
    trend6m: data.trend6m ?? [],
    savedInGoals: data.savedInGoals ?? 0,
    cards: data.cardsSummary ?? [],
    leftToPay: data.leftToPay ?? null,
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
  billId?: string;
  color?: CardColor | null;
}

type LeftToPay = Record<UpcomingItem["kind"], number>;

interface AlertRow {
  id: string;
  severity: "info" | "warning" | "critical";
  message: string;
}

// De qual função é cada coisa que vence (some com a função desligada).
const UPCOMING_MODULE: Record<UpcomingItem["kind"], ModuleKey> = {
  card: "cards",
  debt: "debts",
  recurring: "payables",
  loan: "loans",
};

// "Esconder valores", lembrado por pessoa neste aparelho.
const hiddenKey = (userId: string | undefined) => `par:painel-valores-escondidos:${userId ?? "anon"}`;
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

const KIND_ICON: Record<UpcomingItem["kind"], IconName> = { card: "card", debt: "file", recurring: "repeat", loan: "coin" };

const dayMonth = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });

const shortDate = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

// Quantos aparecem no Painel; o resto está em Contas e no extrato. No PC as
// listas têm mais altura ao lado dos gráficos.
const SHOWN = 3;
const SHOWN_DESKTOP = 5;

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
  const [painel, setPainel] = useState<PainelData>(() => readCache<PainelData>(monthKey("painel")) ?? EMPTY_PAINEL);
  const [recent, setRecent] = useState<TransactionListRow[]>(
    () => (readCache<TransactionListRow[]>(monthKey("recent")) ?? []).filter((row) => !isDeferredPending(`tx:${row.id}`))
  );
  const [debts, setDebts] = useState<DebtRow[]>(() => readCache(staticKey("debts")) ?? []);
  const [summary, setSummary] = useState<SummaryResponse | null>(() => readCache(monthKey("summary")));
  // De sempre, não por mês (ver dashboard.service.ts) -- guardado na chave
  // fixa, igual grupo e dívidas.
  const [balance, setBalance] = useState<BalanceResponse | null>(() => readCache(staticKey("balance")));
  const [budget, setBudget] = useState<BudgetResponse | null>(() => readCache(monthKey("budget")));
  const [savedInSecuredCards, setSavedInSecuredCards] = useState<number>(
    () => readCache(staticKey("savedInSecuredCards")) ?? 0
  );
  const [owedOnCards, setOwedOnCards] = useState<number>(() => readCache(staticKey("owedOnCards")) ?? 0);
  const [upcoming, setUpcoming] = useState<UpcomingItem[]>(() => readCache(staticKey("upcoming")) ?? []);
  const [owedToPeople, setOwedToPeople] = useState<number>(() => readCache(staticKey("owedToPeople")) ?? 0);
  const [alerts, setAlerts] = useState<AlertRow[]>(() => readCache(monthKey("alerts")) ?? []);
  const [checklist, setChecklist] = useState<Checklist | null>(() => readCache(staticKey("checklist")));
  // Dispensada aqui: some na hora e não volta por um cache antigo enquanto o
  // servidor não para de mandar.
  const [checklistDismissed, setChecklistDismissed] = useState(() => readFlag(checklistDismissedKey(user?.id)));
  const [hidden, setHidden] = useState(() => readFlag(hiddenKey(user?.id)));
  // As folhas que abrem por cima do Painel.
  const [openTxId, setOpenTxId] = useState<string | null>(null);
  const [slice, setSlice] = useState<DonutSlice | null>(null);
  const [isMoneyOpen, setIsMoneyOpen] = useState(false);
  const [showNotices, setShowNotices] = useState(false);
  const [spendTab, setSpendTab] = useState<"categories" | "months">("categories");
  const [reminders, setReminders] = useState<BillReminder[]>([]);
  const moduleOn = useModules();
  const isDesktop = useIsDesktop();
  const shown = isDesktop ? SHOWN_DESKTOP : SHOWN;
  const showBills = moduleOn("cards") || moduleOn("payables") || moduleOn("debts") || moduleOn("loans");
  const [isLoading, setIsLoading] = useState(!group);
  const [error, setError] = useState<string | null>(null);
  const [editingTx, setEditingTx] = useState<TransactionListRow | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isUncatOpen, setIsUncatOpen] = useState(false);
  const nudges = useDashboardNudges(token, month, isImportOpen || isUncatOpen || editingTx !== null);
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
      setRecent(data.recent.filter((row) => !isDeferredPending(`tx:${row.id}`)));
      setDebts(data.debts);
      setSummary(data.summary);
      setBalance(data.balance);
      setBudget(data.budget);
      setSavedInSecuredCards(data.savedInSecuredCards ?? 0);
      setOwedOnCards(data.owedOnCards ?? 0);
      setOwedToPeople(Number(data.owedSummary?.outstanding ?? 0));
      setUpcoming(data.upcoming ?? []);
      // ?? []: uma resposta guardada por uma versão antiga do app não tem
      // `alerts`.
      setAlerts(data.alerts ?? []);
      setChecklist(data.checklist ?? null);
    }

    writeCache(sKey("group"), data.group);
    writeCache(sKey("debts"), data.debts);
    writeCache(sKey("balance"), data.balance);
    writeCache(sKey("savedInSecuredCards"), data.savedInSecuredCards ?? 0);
    writeCache(sKey("owedOnCards"), data.owedOnCards ?? 0);
    writeCache(sKey("owedToPeople"), Number(data.owedSummary?.outstanding ?? 0));
    writeCache(sKey("upcoming"), data.upcoming ?? []);
    writeCache(mKey("personalMonthTotals"), data.personalMonthTotals);
    writeCache(mKey("recent"), data.recent);
    writeCache(mKey("summary"), data.summary);
    writeCache(mKey("budget"), data.budget);
    writeCache(mKey("alerts"), data.alerts ?? []);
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

  function toggleHidden() {
    setHidden((current) => {
      writeFlag(hiddenKey(user?.id), !current);
      return !current;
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

  // "Sobra": o que entrou menos o que saiu da conta. Compra no crédito vai pra
  // fatura e não tira do saldo agora; pagar a fatura é que tira.
  const { savedInCards = 0, lentOut = 0, onCard = 0, cardPaid = 0, income, expense } = personalMonthTotals;
  const monthLeft = income - expense + onCard - cardPaid - savedInCards - lentOut;
  // Empréstimo que voltou ou meta resgatada podem deixar a saída negativa:
  // esse dinheiro entrou.
  const cameIn = Math.max(income, monthLeft);
  const wentOut = cameIn - monthLeft;
  const isNow = month === currentMonthParam();
  const monthName = monthLongName(month).toLowerCase();
  const lastDayOfMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const daysLeft = lastDayOfMonth - new Date().getDate() + 1;
  // "Livre para gastar": a sobra menos o que ainda vence este mês (o de função
  // desligada não aparece em lugar nenhum, então também não desconta).
  const toPay = (Object.entries(painel.leftToPay ?? {}) as [UpcomingItem["kind"], number][])
    .filter(([kind]) => moduleOn(UPCOMING_MODULE[kind]))
    .reduce((sum, [, amount]) => sum + amount, 0);
  const free = monthLeft - toPay;

  // "Quanto você tem": as contas que esta pessoa pode ver (a dela e a Nossa
  // Conta) mais o guardado em metas e em cartões com limite garantido.
  const accounts = group?.accounts ?? [];
  const accountsTotal = accounts.reduce((sum, account) => sum + account.balance, 0);
  const owed = debts.reduce((sum, debt) => sum + Math.max(0, debt.remainingAmount), 0) + owedOnCards + owedToPeople;

  const categories = useMemo(
    () => (summary?.byCategory ?? []).map((row) => ({ name: row.categoryName ?? "Sem categoria", total: Number(row.total) })),
    [summary]
  );
  const spentTotal = Number(summary?.total ?? 0);

  const cap = budget?.budget ? Number(budget.budget.capAmount) : null;
  const spent = budget?.spent ?? 0;
  const budgetPercent = cap ? Math.round((spent / cap) * 100) : 0;

  const visibleUpcoming = upcoming.filter((item) => moduleOn(UPCOMING_MODULE[item.kind] ?? "payables"));
  const jointAccount = accounts.find((account) => account.type === "joint");
  const canMoveBetweenAccounts = Boolean(jointAccount) && (group?.members.length ?? 0) > 1;
  const together = (group?.members.length ?? 0) > 2 ? "do grupo" : "do casal";
  const memberName = (memberId: string) =>
    memberId === user?.id ? "você" : (group?.members.find((member) => member.id === memberId)?.displayName ?? "alguém do grupo");
  const openTx = recent.find((tx) => tx.id === openTxId) ?? null;
  const money = hidden ? () => "R$ ••••" : formatCurrency;

  // Acertos em que esta pessoa paga ou recebe.
  const settleRows = (balance?.balances ?? []).filter((row) => row.fromUserId === user?.id || row.toUserId === user?.id);

  // Adiada no "Me lembre mais tarde": fica quieta até lá.
  const isSnoozed = (item: UpcomingItem) => Boolean(item.billId) && !reminders.some((reminder) => reminder.billId === item.billId);
  // Conta sem valor certo: abre o "Já paguei", que pergunta quanto foi.
  const upcomingLink = (item: UpcomingItem) => (item.billId && !isSnoozed(item) ? `/dashboard?conta=${item.billId}&acao=pagar` : item.link);

  // O que falta revisar: novidades do banco e gastos sem categoria.
  function reviewNotices(): Notice[] {
    const review: Notice[] = [];
    if (nudges.bankTotal > 0) {
      review.push({
        id: "bank",
        tone: "warn",
        icon: "bank",
        text: `${nudges.bankTotal} ${nudges.bankTotal === 1 ? "lançamento novo" : "lançamentos novos"} do banco para revisar`,
        open: () => setIsImportOpen(true),
      });
    }
    if (nudges.uncategorized > 0) {
      review.push({
        id: "uncategorized",
        tone: "warn",
        icon: "tag",
        text: `${nudges.uncategorized} ${nudges.uncategorized === 1 ? "gasto" : "gastos"} sem categoria`,
        open: () => setIsUncatOpen(true),
      });
    }
    return review;
  }

  // Orçamento e gastos fora do comum.
  function limitNotices(): Notice[] {
    const limits: Notice[] = [];
    if (budgetPercent >= 80) {
      limits.push({
        id: "budget",
        tone: budgetPercent >= 100 ? "bad" : "warn",
        icon: "coin",
        text: budgetPercent >= 100 ? "Passou do orçamento do mês" : `${budgetPercent}% do orçamento do mês já foi`,
        open: () => navigate("/orcamento"),
      });
    }
    for (const alert of alerts) {
      if (budgetPercent >= 80 && alert.id.startsWith("budget")) continue;
      limits.push({
        id: alert.id,
        tone: alert.severity === "critical" ? "bad" : alert.severity === "warning" ? "warn" : "info",
        icon: "alert",
        text: hidden ? alert.message.replace(/R\$\s?[\d.,]*\d/g, "R$ ••••") : alert.message,
        open: () => navigate("/orcamento"),
      });
    }
    return limits;
  }

  // PC: os avisos do dia, do mais urgente pro menos: conta vencida, vence hoje ou
  // amanhã, o que falta revisar, acerto entre vocês e orçamento.
  function dayNotices(): Notice[] {
    const late: Notice[] = [];
    const soon: Notice[] = [];
    for (const item of visibleUpcoming) {
      if (item.daysUntil > 1) continue;
      if (isSnoozed(item)) continue;
      const isLate = item.daysUntil < 0;
      const amount = item.amount > 0 ? `, ${item.amountMode ? "≈ " : ""}${money(item.amount)}` : "";
      (isLate ? late : soon).push({
        id: item.id,
        tone: isLate ? "bad" : "warn",
        icon: KIND_ICON[item.kind],
        text:
          item.direction === "receive"
            ? `${item.title} te paga ${isLate ? "(prazo venceu)" : item.daysUntil === 0 ? "hoje" : "amanhã"}${amount}`
            : `${item.title} ${upcomingWhen(item).toLowerCase()}${amount}`,
        open: () => navigate(upcomingLink(item)),
      });
    }

    const settle = settleRows.map<Notice>((row) => ({
      id: `settle-${row.fromUserId}-${row.toUserId}`,
      tone: "info",
      icon: "users",
      text:
        row.fromUserId === user?.id
          ? `Você deve ${money(row.amount)} pra ${memberName(row.toUserId)}`
          : `${memberName(row.fromUserId)} te deve ${money(row.amount)}`,
      open: () => navigate("/par"),
    }));
    return [...late, ...soon, ...reviewNotices(), ...settle, ...limitNotices()];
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

  const leftTitle = `${month < currentMonthParam() ? "Sobrou" : "Sobra"} em ${monthName}`;
  const leftShare = cameIn > 0 ? monthLeft / cameIn : 0;
  const leftNote =
    cameIn <= 0
      ? `Nada entrou em ${monthName}`
      : monthLeft < 0
        ? "Saiu mais do que entrou"
        : `${Math.round(leftShare * 100)}% do que entrou`;

  function monthControls() {
    return (
      <>
        <MonthPicker value={month} onChange={setMonth} isLoading={isLoading} />
        <button
          type="button"
          className="painel-eye"
          aria-pressed={hidden}
          aria-label={hidden ? "Mostrar valores" : "Esconder valores"}
          onClick={toggleHidden}
        >
          <Icon name={hidden ? "eyeOff" : "eye"} />
        </button>
      </>
    );
  }

  function dailyPill() {
    if (!isNow) return null;
    if (cameIn <= 0) {
      return (
        <Link to="/transactions/new?tipo=receita" className="arc-hero-pill">
          <Icon name="plus" />
          <span>Lance o que entrou e veja quanto pode gastar</span>
          <Icon name="chevron" className="icon is-right" />
        </Link>
      );
    }
    return (
      <p className="arc-hero-pill">
        <Icon name="coin" />
        {monthLeft <= 0 ? (
          <span>Você já gastou tudo que entrou este mês</span>
        ) : free > 0 ? (
          <span>
            Dá <b>{money(free / daysLeft)}</b> {daysLeft === 1 ? "para hoje" : `por dia até o dia ${lastDayOfMonth}`}
          </span>
        ) : free < 0 ? (
          <span>
            Faltam <b>{money(-free)}</b> para pagar o que vence este mês
          </span>
        ) : (
          <span>O que sobrou já está reservado para as contas do mês</span>
        )}
      </p>
    );
  }

  // Celular: o topo azul com o que está livre pra gastar.
  function hero() {
    return (
      <FreeHero
        title={isNow ? `Livre para gastar em ${monthName}` : leftTitle}
        value={isNow ? free : monthLeft}
        cameIn={cameIn}
        gone={wentOut}
        toPay={isNow ? toPay : null}
        top={monthControls()}
      >
        {dailyPill()}
      </FreeHero>
    );
  }

  // PC: título e mês em cima; o mês num quadro azul e, ao lado, o dinheiro
  // nas contas dia a dia (num mês passado, os últimos 6 meses).
  function desktopTop() {
    return (
      <>
        <header className="painel-pc-head">
          <h1>Painel</h1>
          <div>{monthControls()}</div>
        </header>
        <div className="painel-pc-top">
          <section className="pc-hero painel-pc-month" aria-label={leftTitle}>
            <div className="pc-hero-main">
              <h2>{leftTitle}</h2>
              <strong>{money(monthLeft)}</strong>
              <span className="pc-hero-bar" aria-hidden="true">
                <i style={{ width: `${Math.max(0, Math.min(1, leftShare)) * 100}%` }} />
              </span>
              <p>{leftNote}</p>
            </div>
            <dl>
              <div>
                <dt>Entrou</dt>
                <dd>{money(cameIn)}</dd>
              </div>
              <div>
                <dt>Saiu da conta</dt>
                <dd>{money(wentOut)}</dd>
              </div>
              {isNow && (
                <div>
                  <dt>Falta pagar</dt>
                  <dd>{money(toPay)}</dd>
                </div>
              )}
            </dl>
            {dailyPill()}
          </section>
          {isNow ? (
            <section className="card painel-pc-money" aria-label="Quanto você tem">
              <button type="button" className="ui-more" onClick={() => setIsMoneyOpen(true)}>
                Onde está
              </button>
              {painel.accountsDaily.length > 0 ? (
                <DailyPoints points={painel.accountsDaily} wide />
              ) : (
                <p>
                  <small className="ui-muted">Nas contas hoje</small>
                  <strong className="ui-detail-value">{money(accountsTotal)}</strong>
                </p>
              )}
            </section>
          ) : (
            <section className="card" aria-label="Últimos 6 meses">
              <MonthBars key={month} points={painel.trend6m} />
            </section>
          )}
        </div>
      </>
    );
  }

  // tone: destaque de quem precisa de atenção já (lista Para resolver).
  function upcomingRow(item: UpcomingItem, tone?: "bad" | "warn") {
    const body = (
      <>
        {item.kind === "card" ? (
          <span className="ui-plastic" aria-hidden="true" style={{ background: CARD_COLOR_STYLES[item.color ?? guessColor(item.title)].background }} />
        ) : (
          <span className={`ui-chip-icon${tone ? ` is-${tone}` : ""}`} aria-hidden="true">
            <Icon name={KIND_ICON[item.kind]} />
          </span>
        )}
        <span className="ui-row-text">
          <strong>{item.title}</strong>
          <small className={item.daysUntil < 0 ? "is-late" : item.daysUntil <= 3 ? "is-soon" : undefined}>
            {upcomingWhen(item)}, {shortDate(item.dueDate)}
          </small>
        </span>
        <b className={item.direction === "receive" ? "is-income" : undefined}>
          {item.direction === "receive" ? "+" : ""}
          {item.amountMode === "unknown" && item.amount === 0 ? "sem valor" : `${item.amountMode ? "≈ " : ""}${money(item.amount)}`}
        </b>
      </>
    );
    return (
      <li key={item.id}>
        <Link to={tone ? upcomingLink(item) : item.link} className="ui-row">
          {body}
        </Link>
      </li>
    );
  }

  function signed(tx: TransactionListRow) {
    return `${tx.transactionType === "income" ? "+" : "-"}${money(Number(tx.amount))}`;
  }

  // Fecha a folha antes de pedir a confirmação ou abrir a edição.
  function act(action: () => void) {
    setOpenTxId(null);
    action();
  }

  function txActions(tx: TransactionListRow) {
    const readOnly = isReadOnlyRow(tx);
    const actions: { label: string; icon: IconName; danger?: boolean; run: () => void }[] = [];
    if (!readOnly) actions.push({ label: "Editar", icon: "pencil", run: () => setEditingTx(tx) });
    if (!readOnly && tx.recurringGroupId) {
      actions.push({ label: "Editar valor da recorrência", icon: "pencil", run: () => setEditingRecurringTx(tx) });
      actions.push({ label: "Cancelar recorrência", icon: "repeatOff", run: () => void handleCancelRecurring(tx) });
    }
    if (!readOnly) actions.push({ label: "Repetir hoje", icon: "repeat", run: () => navigate(repeatHref(tx)) });
    // Lançado na conta errada: passa entre a sua conta pessoal e a Nossa Conta
    // sem apagar. Só com alguém no grupo -- sozinho, a Nossa Conta não aparece.
    if (canMoveBetweenAccounts && canMoveAccount(tx)) {
      actions.push({ label: tx.accountType === "joint" ? "Passar pra minha conta" : "Passar pro grupo", icon: "user", run: () => void handleMove(tx) });
    }
    if ((!readOnly && canDeleteFromStatement(tx)) || canDeleteSecuredTransfer(tx)) {
      actions.push({ label: "Excluir", icon: "trash", danger: true, run: () => void handleDelete(tx) });
    }
    return actions;
  }

  const refresh = () => void load(month, { skipCache: true, silent: true });
  const notices = isNow && isDesktop ? dayNotices() : [];
  // A conta vencida que já está no aviso não se repete na lista.
  const nextBills = visibleUpcoming.filter((item) => !(item.daysUntil < 0 && item.id === notices[0]?.id));

  function noticeRow(notice: Notice) {
    return (
      <li key={notice.id}>
        <button type="button" className="ui-row" onClick={notice.open}>
          <span className={`ui-chip-icon is-${notice.tone}`} aria-hidden="true">
            <Icon name={notice.icon} />
          </span>
          <span className="ui-row-text">
            <strong>{notice.text}</strong>
          </span>
          <Icon name="chevron" className="icon is-right" />
        </button>
      </li>
    );
  }

  function settleRow(row: BalanceRow) {
    const owes = row.fromUserId === user?.id;
    const other = memberName(owes ? row.toUserId : row.fromUserId);
    return (
      <li key={`settle-${row.fromUserId}-${row.toUserId}`}>
        <Link to="/par" className="ui-row">
          <span className="ui-chip-icon" aria-hidden="true">
            <Icon name="users" />
          </span>
          <span className="ui-row-text">
            <strong>Acertar com {other}</strong>
            <small>Gastos {together}. {owes ? "Você deve" : `${other} te deve`}</small>
          </span>
          <b className={owes ? undefined : "is-income"}>
            {owes ? "" : "+"}
            {money(row.amount)}
          </b>
        </Link>
      </li>
    );
  }

  // Celular: tudo que pede uma ação numa lista só, do mais urgente pro menos.
  // O orçamento fica de fora porque já aparece em Seus gastos.
  function todoBlock() {
    if (!isNow) return null;
    const urgent = visibleUpcoming.filter((item) => item.daysUntil <= 1 && !isSnoozed(item));
    const later = visibleUpcoming.filter((item) => !urgent.includes(item));
    const rows = [
      ...urgent.map((item) => upcomingRow(item, item.daysUntil < 0 ? "bad" : "warn")),
      ...reviewNotices().map(noticeRow),
      ...later.map((item) => upcomingRow(item)),
      ...settleRows.map(settleRow),
      ...limitNotices()
        .filter((notice) => notice.id !== "budget")
        .map(noticeRow),
    ];
    return (
      <section className="ui-sec" aria-label="Para resolver">
        <div className="ui-sec-head">
          <h2>Para resolver</h2>
          {showBills && <Link to="/contas">Ver contas</Link>}
        </div>
        <div className="card">
          {rows.length === 0 ? (
            <p className="resolver-ok">
              <Icon name="check" />
              Tudo em dia. Nada para resolver hoje.
            </p>
          ) : (
            <ul className="ui-rows">{showNotices ? rows : rows.slice(0, SHOWN)}</ul>
          )}
          {rows.length > SHOWN && (
            <button type="button" className="ui-more" aria-expanded={showNotices} onClick={() => setShowNotices((open) => !open)}>
              {showNotices ? "Mostrar menos" : `Ver mais ${rows.length - SHOWN}`}
            </button>
          )}
        </div>
      </section>
    );
  }

  function billsBlock() {
    if (!isNow || !showBills) return null;
    return (
      <section className="ui-sec" aria-label="Próximas contas">
        <div className="ui-sec-head">
          <h2>Próximas contas</h2>
          <Link to="/contas">Ver todas</Link>
        </div>
        <div className="card">
          {nextBills.length === 0 ? (
            <p className="ui-muted">Nada {visibleUpcoming.length > 0 ? "mais " : ""}vence nos próximos 7 dias.</p>
          ) : (
            <ul className="ui-rows">{nextBills.slice(0, shown).map((item) => upcomingRow(item))}</ul>
          )}
        </div>
      </section>
    );
  }

  function recentBlock() {
    if (!isNow) return null;
    return (
      <section className="ui-sec" aria-label="Últimos lançamentos">
        <div className="ui-sec-head">
          <h2>Últimos lançamentos</h2>
          <Link to="/transacoes">Ver extrato</Link>
        </div>
        <div className="card">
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
            <ul className="ui-rows">
              {recent.slice(0, shown).map((tx) => (
                <li key={tx.id} className={leavingIds.has(tx.id) ? "is-leaving" : undefined}>
                  <button type="button" className="ui-row" onClick={() => setOpenTxId(tx.id)}>
                    <CategoryIcon categoryId={tx.categoryId} name={tx.categoryName} emoji={tx.categoryEmoji} />
                    <span className="ui-row-text">
                      <strong>{bankName(tx.description)}</strong>
                      <small>{dayMonth(tx.occurredAt)}</small>
                    </span>
                    <b className={tx.transactionType === "income" ? "is-income" : undefined}>{signed(tx)}</b>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }

  function categoriesChart() {
    return (
      <CategoryDonutCard bare rows={categories} total={spentTotal} onPick={setSlice}>
        {isNow && <BudgetLine cap={cap} spent={spent} />}
      </CategoryDonutCard>
    );
  }

  function phoneBlocks() {
    const joint = canMoveBetweenAccounts ? (jointAccount?.balance ?? 0) : null;
    return (
      <div className="painel-blocks">
        {/* O limite é o de hoje: num mês passado não faria sentido. */}
        {isNow && (
          <MoneyCards
            total={accountsTotal}
            own={accountsTotal - (joint ?? 0)}
            joint={joint}
            together={together}
            cards={moduleOn("cards") ? (painel.cards ?? []) : []}
            onOpenMoney={() => setIsMoneyOpen(true)}
          />
        )}
        <section className="ui-sec painel-spend" aria-label="Seus gastos">
          <div className="ui-sec-head">
            <h2>Seus gastos</h2>
            <button type="button" onClick={() => setSpendTab(spendTab === "months" ? "categories" : "months")}>
              {spendTab === "months" ? "Por categoria" : "Últimos 6 meses"}
            </button>
          </div>
          <div className="card">
            {spendTab === "months" ? (
              <MonthBars key={month} points={painel.trend6m} />
            ) : (
              <SpendSummary key={month} rows={categories} total={spentTotal} budget={isNow ? { cap, spent } : null} onPick={setSlice} />
            )}
          </div>
        </section>
        {recentBlock()}
      </div>
    );
  }

  // PC: gráficos à esquerda, listas à direita, sem abas pra trocar.
  function desktopBlocks() {
    return (
      <div className={`painel-pc-cols${isNow ? "" : " is-past"}`}>
        <div>
          <section className="ui-sec" aria-label="Seus gastos">
            <div className="ui-sec-head">
              <h2>Seus gastos</h2>
            </div>
            <div className="card">{categoriesChart()}</div>
          </section>
          {isNow && (
            <section className="ui-sec" aria-label="Últimos 6 meses">
              <div className="ui-sec-head">
                <h2>Últimos 6 meses</h2>
              </div>
              <div className="card">
                <MonthBars key={month} points={painel.trend6m} />
              </div>
            </section>
          )}
        </div>
        {isNow && (
          <div>
            {billsBlock()}
            {recentBlock()}
          </div>
        )}
      </div>
    );
  }

  return (
    <AppLayout wide>
      <HiddenValuesContext.Provider value={hidden}>
        <div className="page-stack ui-stack painel-novo" aria-busy={isLoading}>
          {isDesktop ? desktopTop() : hero()}

          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}

          {/* O limite é o de hoje: num mês passado não faria sentido. O cache de
              uma versão antiga não tem os cartões. */}
          {isDesktop && isNow && moduleOn("cards") && <CardUsage cards={painel.cards ?? []} max={4} />}

          {isDesktop ? isNow && <DayNotice notices={notices} isOpen={showNotices} onToggle={() => setShowNotices((open) => !open)} /> : todoBlock()}

          {/* Só em momentos certos: conta nova e começo do mês. */}
          {checklist && !checklistDismissed && <FirstStepsCard checklist={checklist} onDismiss={handleDismissChecklist} />}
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
          {isNow && user && <MonthCloseCard token={token} />}

          {isDesktop ? desktopBlocks() : phoneBlocks()}
        </div>

        {isMoneyOpen && (
          <MoneySheet
            points={painel.accountsDaily}
            places={[
              ...accounts.map((account) => ({ name: account.type === "joint" ? account.name : "Sua conta", total: account.balance })),
              { name: "Metas", total: painel.savedInGoals },
              { name: "Guardado em cartões", total: savedInSecuredCards },
            ]}
            owed={owed}
            onClose={() => setIsMoneyOpen(false)}
          />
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
        {openTx && (
          <Sheet onClose={() => setOpenTxId(null)} labelledBy="tx-title">
            <div className="ui-detail">
              <h2 id="tx-title">{bankName(openTx.description)}</h2>
              <strong className="ui-detail-value">{signed(openTx)}</strong>
              <p className="ui-muted">
                {dayMonth(openTx.occurredAt)}, {openTx.categoryName ?? "sem categoria"}
                {openTx.paymentMethod && `, ${paymentMethodLabel(openTx.paymentMethod)}`}
                {openTx.recurringGroupId && ". Repete todo mês"}.
              </p>
              {openTx.splitType === "equal" && (
                <p className="ui-detail-split">
                  <span>Dividido entre vocês</span>
                  <SplitStatusPill
                    token={token}
                    transactionId={openTx.id}
                    totalAmount={Number(openTx.amount)}
                    isSettled={openTx.isSettled}
                    onOptimisticChange={(next) => setRecentSettled(openTx.id, next)}
                    onSettled={() => load(month, { skipCache: true })}
                    onError={(message) => {
                      // O aviso fica na tela, atrás da folha: fecha pra ele aparecer.
                      setOpenTxId(null);
                      setError(message);
                    }}
                  />
                </p>
              )}
              <div className="ui-actions">
                {txActions(openTx).map((action) => (
                  <button key={action.label} type="button" className={action.danger ? "is-danger" : undefined} onClick={() => act(action.run)}>
                    <Icon name={action.icon} /> {action.label}
                  </button>
                ))}
              </div>
            </div>
          </Sheet>
        )}
      </HiddenValuesContext.Provider>

      <BillReminderSheets onChanged={refresh} onLoaded={setReminders} />
      {isUncatOpen && <UncategorizedModal month={month} onClose={() => setIsUncatOpen(false)} onSaved={refresh} />}
      {isImportOpen && <ImportStatementModal onClose={() => setIsImportOpen(false)} onImported={refresh} />}
      {editingTx && (
        <EditTransactionModal transaction={editingTx} onClose={() => setEditingTx(null)} onSaved={() => load(month, { skipCache: true })} />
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
  }, [token, paused]);
  useEffect(() => {
    if (!token || paused) return;
    let alive = true;
    const count = () =>
      void apiRequest<{ count: number }>(`/transactions/uncategorized?month=${month}`, { token })
        .then((res) => alive && setUncategorized(res.count))
        .catch(() => alive && setUncategorized(0));
    count();
    // Pôs a categoria pelo sininho: o aviso some na hora.
    window.addEventListener(DATA_CHANGED_EVENT, count);
    return () => {
      alive = false;
      window.removeEventListener(DATA_CHANGED_EVENT, count);
    };
  }, [token, month, paused]);
  return { bankTotal: bank.total, banks: bank.banks, uncategorized };
}
