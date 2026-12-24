import { ensureCardModel } from "../cards/cardMirror";
import { getAlertsForUser, type AlertItem } from "../alerts/alerts.service";
import { getGroupForUser } from "../groups/groups.service";
import { listDebts } from "../debts/debts.service";
import { getCategoryBudgets, getCurrentBudget } from "../budgets/budgets.service";
import { listGoals } from "../goals/goals.service";
import { listCards, owedOnCardsCents, savedInSecuredCardsCents } from "../cards/cards.service";
import {
  getBalance,
  getDailySeriesForUser,
  getMonthlySummaryForUser,
  getMonthlyTrendForUser,
  getRecentDaysSummaryForUser,
  listTransactions,
} from "../transactions/transactions.service";
import { addMonths, currentMonthParam, dateForDayInMonth, parseMonthRange, todayInBrazil } from "../../utils/month";
import { getAccountChangesByDay } from "../transactions/transactions.repository";
import { requireGroupId } from "../groups/groups.service";
import { listLoans } from "../loans/loans.service";
import { listRecurringBillsForUser } from "../recurringBills/recurringBills.service";
import { getUpcomingForUser, leftToPayByKind } from "../upcoming/upcoming.service";
import { getChecklistForUser } from "../onboarding/checklist.service";
import { toCents } from "../../utils/money";

export interface GoalHighlight {
  id: string;
  name: string;
  emoji: string | null;
  currentAmount: string;
  targetAmount: string;
}

// A meta mais perto de terminar entre as que ainda não foram atingidas --
// é onde guardar dinheiro agora faz diferença, em vez de mostrar a mais nova
// ou uma qualquer.
// photoDataUrl fica de fora de propósito: é uma imagem em base64, e a
// resposta do Painel já junta mais de 10 coisas numa resposta só.
function pickGoalHighlight(goals: Awaited<ReturnType<typeof listGoals>>): GoalHighlight | null {
  const open = goals.filter((goal) => !goal.achievedAt);
  if (open.length === 0) return null;
  const best = open.reduce((closest, goal) => {
    const goalPercent = Number(goal.currentAmount) / Number(goal.targetAmount);
    const closestPercent = Number(closest.currentAmount) / Number(closest.targetAmount);
    return goalPercent > closestPercent ? goal : closest;
  });
  return {
    id: best.id,
    name: best.name,
    emoji: best.emoji,
    currentAmount: best.currentAmount,
    targetAmount: best.targetAmount,
  };
}

export interface NextInvoice {
  cardName: string;
  dueDate: string;
  total: string;
  limit: string | null;
  limitUsed: string | null;
  // open: tem fatura a pagar (a atual ou, se ela já foi paga, a próxima com
  // parcelas). paid / empty: nada a pagar agora -- o cartão continua no
  // Painel pra mostrar o limite.
  status: "open" | "paid" | "empty";
}

// A fatura a pagar mais próxima entre todos os cartões. Sem nenhuma em
// aberto, o cartão continua aparecendo (com o limite): antes o widget sumia
// do Painel logo depois de pagar a fatura ou quando o ciclo virava sem
// compras.
export function pickNextInvoice(cards: Awaited<ReturnType<typeof listCards>>): NextInvoice | null {
  if (cards.length === 0) return null;
  const options = cards.map((card) => {
    const statement = card.currentStatement;
    const base = { cardName: card.name, limit: card.limit, limitUsed: card.limitUsed };
    if (!statement.isPaid && Number(statement.total) > 0) {
      return { ...base, dueDate: statement.dueDate, total: statement.total, status: "open" as const };
    }
    // Atual paga (ou vazia), mas com parcelas de outro mês em aberto.
    const nextRelease = [...card.limitReleases]
      .filter((release) => release.month !== statement.month && Number(release.amount) > 0)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    if (nextRelease) {
      return { ...base, dueDate: nextRelease.dueDate, total: nextRelease.amount, status: "open" as const };
    }
    return { ...base, dueDate: statement.dueDate, total: "0.00", status: statement.isPaid ? ("paid" as const) : ("empty" as const) };
  });
  const open = options.filter((option) => option.status === "open").sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  // Nada em aberto: o cartão com limite (é o que mais interessa ver), senão o primeiro.
  return open[0] ?? options.find((option) => option.limit !== null) ?? options[0];
}

export { InvalidMonthError } from "../../utils/month";

// "Quanto você tem", dia a dia: o saldo das contas que a pessoa vê no fim de
// cada dia deste mês, até hoje. Parte do saldo de hoje e desfaz os
// lançamentos de trás pra frente, então o último ponto é sempre o número que
// o Painel mostra (inclusive com algo já lançado pra uma data que não chegou).
async function accountsBalanceByDay(userId: string, month: string, totalCents: number): Promise<{ day: string; balance: number }[]> {
  const groupId = await requireGroupId(userId);
  const changes = await getAccountChangesByDay(groupId, userId, `${month}-01`, `${addMonths(month, 1)}-01`);
  const points: { day: string; balance: number }[] = [];
  let balance = totalCents;
  for (let d = Number(todayInBrazil().slice(8, 10)); d >= 1; d--) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    points.unshift({ day, balance: balance / 100 });
    balance -= changes.get(day) ?? 0;
  }
  return points;
}

// Tudo que a DashboardPage precisa, numa chamada só. O frontend fazia 7
// pedidos separados (um por card/widget) -- cada um pagava a sua ida e volta
// E a sua conferência de token do Firebase, o que custa de verdade, mesmo
// com as leituras do Firestore já rodando em paralelo no navegador. Juntar
// no servidor transforma "N idas ao mesmo lugar" em 1, e as leituras abaixo
// continuam rodando ao mesmo tempo via Promise.all, como antes.
export async function getDashboardForUser(userId: string, monthParam?: string) {
  const groupResult = await getGroupForUser(userId);
  if (!groupResult) return null;
  // Cartões no modelo novo (compra no crédito como gasto) antes de somar o mês.
  await ensureCardModel(await requireGroupId(userId));

  // O parseMonthRange valida o monthParam e dá o padrão (o mês de hoje),
  // igualzinho a toda rota que recebe ?month= -- o periodMonth vem como
  // "YYYY-MM-01" e é cortado aqui pro "YYYY-MM" que as outras funções do
  // service (e o addMonths) esperam.
  const { periodMonth } = parseMonthRange(monthParam);
  const month = periodMonth.slice(0, 7);
  // Os alertas (ritmo do orçamento, picos por categoria, vencimentos chegando)
  // são sempre sobre *hoje*, não sobre o mês que o Painel está mostrando --
  // calcular isso olhando março não faz sentido, então só são buscados quando
  // `month` é o mês atual de verdade.
  const isCurrentMonth = month === currentMonthParam();

  const [recent, debts, summary, jointSummary, balance, budget, categoryBudgets, dailyTrend, goals, cards, trend6m, alerts, loans, upcoming, recentDays, checklist, bills] =
    await Promise.all([
      listTransactions(userId, 8, month),
      listDebts(userId),
      getMonthlySummaryForUser(userId, month, "visible"),
      // "joint": só o que saiu da "Nossa Conta" neste mês, por quem pagou --
      // alimenta o card compacto "Par" do Painel (o `summary` acima, que usa o
      // escopo "visible", mistura também os gastos pessoais de quem pediu, e isso
      // não é "quanto cada um pôs na conta conjunta").
      getMonthlySummaryForUser(userId, month, "joint"),
      // "Quem deve quem" acumulado de todos os gastos divididos igualmente desde
      // sempre (não só deste mês -- ainda não existe ação de "acertar as contas",
      // então vai somando como uma conta corrente até alguém pagar fora do app e
      // ajustar à mão). Existia no backend fazia tempo sem nenhuma tela mostrando.
      getBalance(userId),
      getCurrentBudget(userId, month),
      getCategoryBudgets(userId, month),
      getDailySeriesForUser(userId, month, "visible"),
      listGoals(userId),
      listCards(userId),
      // 6 meses terminando em `month` -- também traz o total de entrada e saída
      // pessoal deste mês e do anterior (ver getMonthlyTrendForUser), então o card
      // principal abaixo não precisa mais de duas buscas de 100 linhas só pra
      // somar dois números cada.
      getMonthlyTrendForUser(userId, month),
      isCurrentMonth ? getAlertsForUser(userId, { includeDue: false }) : Promise.resolve<AlertItem[]>([]),
      listLoans(userId),
      getUpcomingForUser(userId),
      // "Últimos 7 dias": como os alertas, é sobre hoje -- só no mês atual.
      isCurrentMonth ? getRecentDaysSummaryForUser(userId) : Promise.resolve(null),
      // "Primeiros passos": consultas de limit(1), baratas; null quando a
      // pessoa fechou ou já terminou faz tempo.
      getChecklistForUser(userId),
      // "Falta pagar": as mesmas contas fixas que o getUpcomingForUser já leu.
      isCurrentMonth ? listRecurringBillsForUser(userId) : Promise.resolve([]),
    ]);

  // A janela do trend6m sempre inclui os dois (monthsBack é 6 por padrão,
  // nunca é chamado aqui com menos de 2) -- o último item é o próprio `month`,
  // e o anterior a ele é o mês passado.
  const currentMonthTotals = trend6m[trend6m.length - 1];
  const prevMonthTotals = trend6m[trend6m.length - 2];

  // Dinheiro guardado em cartões com limite garantido -- saiu das contas
  // (guardar é transferência), mas continua sendo da pessoa, então o "Seu
  // dinheiro" do Painel soma de volta.
  const savedInSecuredCards = savedInSecuredCardsCents(cards);

  return {
    group: { accounts: groupResult.accounts, members: groupResult.members },
    savedInSecuredCards: savedInSecuredCards / 100,
    // Faturas e parcelas de cartão ainda em aberto -- o Painel tira isso (e
    // as dívidas) pra mostrar "depois de pagar o que deve".
    owedOnCards: owedOnCardsCents(cards) / 100,
    // Empréstimos: o que ainda vai voltar -- "Seu dinheiro" mostra isso como
    // "quando receber tudo" em cima do que está nas contas.
    loansSummary: loans.summary,
    // "Eu devo": o que você pegou emprestado e ainda vai devolver.
    owedSummary: loans.owedSummary,
    // "Vence logo": pagar e receber nos próximos 7 dias (e atrasados).
    upcoming,
    // "Falta pagar": o que ainda sai da conta pessoal até o fim do mês. O
    // Painel tira da sobra pra dizer quanto está livre pra gastar.
    leftToPay: isCurrentMonth
      ? leftToPayByKind({
          cards,
          debts,
          bills,
          loans: loans.loans,
          jointAccountIds: new Set(groupResult.accounts.filter((account) => account.type === "joint").map((account) => account.id)),
          today: todayInBrazil(),
          until: dateForDayInMonth(month, 31),
        })
      : null,
    recentDays,
    checklist,
    recent,
    debts,
    summary,
    jointSummary,
    balance,
    budget,
    categoryBudgets,
    dailyTrend,
    // Tudo que o número principal usa (ver monthLeft na DashboardPage):
    // sem onCard/cardPaid, a compra no crédito saía do saldo na hora.
    personalMonthTotals: {
      income: currentMonthTotals.income,
      expense: currentMonthTotals.expense,
      savedInCards: currentMonthTotals.savedInCards,
      lentOut: currentMonthTotals.lentOut,
      onCard: currentMonthTotals.onCard,
      cardPaid: currentMonthTotals.cardPaid,
    },
    personalPrevMonthTotals: { income: prevMonthTotals.income, expense: prevMonthTotals.expense },
    goalHighlight: pickGoalHighlight(goals),
    nextInvoice: pickNextInvoice(cards),
    accountsDaily: isCurrentMonth
      ? await accountsBalanceByDay(userId, month, groupResult.accounts.reduce((sum, account) => sum + toCents(account.balance), 0))
      : [],
    // Painel novo: todos os cartões com o limite, as metas (sem a foto) e o
    // total guardado nelas.
    cardsSummary: cards.map((card) => ({
      id: card.id,
      name: card.name,
      limit: card.limit,
      limitUsed: card.limitUsed,
      limitType: card.limitType,
      color: card.color,
      statementTotal: card.currentStatement.total,
      statementIsPaid: card.currentStatement.isPaid,
      dueDate: card.currentStatement.dueDate,
    })),
    goalsSummary: goals
      .filter((goal) => !goal.achievedAt)
      .slice(0, 4)
      .map((goal) => ({
        id: goal.id,
        name: goal.name,
        currentAmount: goal.currentAmount,
        targetAmount: goal.targetAmount,
        deadline: goal.deadline,
        itemsCount: goal.items?.length ?? 0,
      })),
    savedInGoals: goals.reduce((sum, goal) => sum + toCents(Number(goal.currentAmount)), 0) / 100,
    trend6m,
    alerts,
  };
}
