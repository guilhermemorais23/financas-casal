import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ArcHero } from "../components/ArcHero";
import { Icon, type IconName } from "../components/Icon";
import { Sheet } from "../components/Sheet";
import { PageSkeleton } from "../components/Skeleton";
import { useToast } from "../components/ToastProvider";
import { AppLayout } from "../layouts/AppLayout";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { formatCurrency, parseLocalDate } from "../utils/format";
import { PayBillSheet, type BillReminder } from "../components/BillReminders";
import { useModules } from "../hooks/useModules";
import { EmptyState } from "../components/EmptyState";
import type { ModuleKey } from "../utils/preferences";
import { CardPaySheet } from "../components/CardPaySheet";
import { CARD_COLOR_STYLES, guessColor, type CardColor } from "../components/CardTiles";

type BillKind = "card" | "debt" | "recurring";

interface BillItem {
  id: string;
  kind: BillKind;
  title: string;
  amount: number;
  dueDate: string | null;
  daysUntil: number | null;
  isPaid: boolean;
  pay:
    | { type: "card"; cardId: string; month: string }
    | { type: "debt"; debtId: string; installmentId: string }
    | { type: "recurring"; billId: string; month: string }
    | null;
  // Conta fixa: "fixed" lança sozinha; as outras esperam o valor real.
  amountMode?: "fixed" | "estimate" | "unknown";
  lastPaidAmount?: number | null;
  link: string;
  card?: { closingDay: number; limitFree: number | null; ownerUserId?: string | null; name?: string; color?: CardColor | null };
  debt?: { installmentNumber: number; installmentsCount: number; paidCount: number; remainingAmount: number };
}

interface BillLoan {
  id: string;
  direction: "lent" | "borrowed";
  personName: string;
  remaining: number;
  dueDate: string | null;
  isOverdue: boolean;
}

interface BillsOverview {
  today: string;
  items: BillItem[];
  loans: BillLoan[];
  summary: { toPay: number; overdueCount: number; dueSoonCount: number };
}

const KIND_ICON: Record<BillKind, IconName> = { card: "card", debt: "file", recurring: "repeat" };

// Quantas contas aparecem antes do "Ver mais".
const SHOWN_FIRST = 5;

const shortDate = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

function dueText(item: BillItem): { text: string; tone: "is-late" | "is-soon" | "" } {
  if (item.dueDate === null || item.daysUntil === null) return { text: "Sem dia de vencimento", tone: "" };
  const n = item.daysUntil;
  if (n < 0) return { text: `Venceu ${shortDate(item.dueDate)}`, tone: "is-late" };
  if (n === 0) return { text: "Vence hoje", tone: "is-soon" };
  if (n === 1) return { text: "Vence amanhã", tone: "is-soon" };
  if (n <= 7) return { text: `Vence em ${n} dias`, tone: "is-soon" };
  return { text: `Vence ${shortDate(item.dueDate)}`, tone: "" };
}

// Dívida de 1 parcela é a conta "só esta vez" (A pagar → Contas → Nova conta).
function isSingle(item: BillItem): boolean {
  return item.kind === "debt" && item.debt?.installmentsCount === 1;
}

function detailText(item: BillItem): string {
  if (item.kind === "card") {
    const free = item.card?.limitFree;
    return `Fecha dia ${item.card?.closingDay}${free !== null && free !== undefined ? ` · limite livre ${formatCurrency(free)}` : ""}`;
  }
  if (isSingle(item)) return "Só esta vez";
  if (item.kind === "debt" && item.debt) {
    const { installmentNumber, installmentsCount, remainingAmount } = item.debt;
    return `Parcela ${installmentNumber} de ${installmentsCount}${remainingAmount > 0 ? ` · faltam ${formatCurrency(remainingAmount)}` : ""}`;
  }
  if (item.amountMode === "estimate") return item.isPaid ? "Valor confirmado" : "Valor estimado · confirme quando pagar";
  if (item.amountMode === "unknown") return item.isPaid ? "Valor confirmado" : "Sem valor · informe quando pagar";
  return item.isPaid ? "Lançada sozinha no dia" : "Lança sozinha no dia";
}

function amountLabel(item: BillItem): string {
  if (!item.isPaid && item.amountMode === "unknown" && item.amount === 0) return "sem valor";
  return `${!item.isPaid && item.amountMode === "estimate" ? "≈ " : ""}${formatCurrency(item.amount)}`;
}

const sum = (items: BillItem[]) => items.reduce((total, item) => total + item.amount, 0);

// Contas, no desenho do Painel: em cima, quanto falta pagar e quanto disso é
// pra já; embaixo, uma lista só pelo que vence primeiro. Tocar numa conta abre
// os detalhes e o Pagar. Cartões, contas fixas, parceladas e empréstimos têm
// cada um a sua tela, no "Por tipo".
export function BillsPage() {
  const { token, user } = useAuth();
  const moduleOn = useModules();
  const { showToast } = useToast();
  const cacheKey = `bills:${user?.id}`;
  const [data, setData] = useState<BillsOverview | null>(() => readCache<BillsOverview>(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [showPaid, setShowPaid] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [payingBill, setPayingBill] = useState<BillReminder | null>(null);
  // Fatura de cartão: abre o pagar (tudo ou uma parte).
  const [payingCard, setPayingCard] = useState<BillItem | null>(null);

  const load = useCallback(async () => {
    try {
      const sameGroup = sameGroupGuard();
      const fresh = await apiRequest<BillsOverview>("/bills", { token });
      if (!sameGroup()) return;
      setData(fresh);
      writeCache(cacheKey, fresh);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra carregar as contas.");
    }
  }, [token, cacheKey]);

  useEffect(() => {
    void load();
  }, [load]);

  async function togglePaid(item: BillItem) {
    if (!item.pay) return;
    // Fatura em aberto: escolhe pagar tudo ou uma parte.
    if (item.pay.type === "card" && !item.isPaid) {
      setPayingCard(item);
      return;
    }
    // Sem valor certo: pergunta quanto foi (e não dá pra "despagar" por aqui).
    if (item.pay.type === "recurring") {
      if (item.isPaid || item.dueDate === null || item.daysUntil === null) return;
      setPayingBill({
        billId: item.pay.billId,
        title: item.title,
        month: item.pay.month,
        dueDate: item.dueDate,
        daysUntil: item.daysUntil,
        amountMode: item.amountMode === "estimate" ? "estimate" : "unknown",
        expectedAmount: item.amountMode === "estimate" ? item.amount : null,
        lastPaidAmount: item.lastPaidAmount ?? null,
      });
      return;
    }
    const isPaid = !item.isPaid;
    setBusyId(item.id);
    // Otimista: a linha muda na hora, o servidor confirma por trás.
    setData((current) =>
      current ? { ...current, items: current.items.map((i) => (i.id === item.id ? { ...i, isPaid } : i)) } : current
    );
    try {
      if (item.pay.type === "card") {
        await apiRequest(`/cards/${item.pay.cardId}/statements/${item.pay.month}`, { method: "PATCH", token, body: { isPaid } });
      } else if (item.pay.type === "debt") {
        await apiRequest(`/debts/${item.pay.debtId}/installments/${item.pay.installmentId}`, { method: "PATCH", token, body: { isPaid } });
      }
      showToast(isPaid ? `${item.title}: paga` : `${item.title}: voltou pra em aberto`, { variant: "success" });
    } catch (err) {
      showToast("Não deu pra marcar", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    } finally {
      setBusyId(null);
      void load();
    }
  }

  const view = useMemo(() => {
    if (!data) return null;
    const open = data.items
      .filter((item) => !item.isPaid)
      .sort((a, b) => (a.daysUntil ?? Infinity) - (b.daysUntil ?? Infinity) || a.title.localeCompare(b.title));
    const late = open.filter((item) => item.daysUntil !== null && item.daysUntil < 0);
    const week = open.filter((item) => item.daysUntil !== null && item.daysUntil >= 0 && item.daysUntil <= 7);
    const later = open.filter((item) => item.daysUntil === null || item.daysUntil > 7);
    return { open, late, week, later, paid: data.items.filter((item) => item.isPaid) };
  }, [data]);

  const opened = data?.items.find((item) => item.id === openId) ?? null;
  const loans = data?.loans ?? [];
  const nothing = !!data && data.items.length === 0 && loans.length === 0;

  function row(item: BillItem) {
    const due = dueText(item);
    return (
      <li key={item.id}>
        <button type="button" className="ui-row" onClick={() => setOpenId(item.id)}>
          {item.kind === "card" ? (
            <span className="ui-plastic" aria-hidden="true" style={{ background: CARD_COLOR_STYLES[item.card?.color ?? guessColor(item.title)].background }} />
          ) : (
            <span className="ui-chip-icon" aria-hidden="true">
              <Icon name={KIND_ICON[item.kind]} />
            </span>
          )}
          <span className="ui-row-text">
            <strong>{item.title}</strong>
            {item.isPaid ? <small>Paga</small> : <small className={`ui-due ${due.tone}`}>{due.text}</small>}
          </span>
          <b>{amountLabel(item)}</b>
        </button>
      </li>
    );
  }

  function hero() {
    if (!view) return null;
    const total = sum(view.open);
    const now = sum(view.late) + sum(view.week);
    const share = total > 0 ? now / total : 0;
    const next = view.open[0];
    const note =
      view.open.length === 0
        ? "Nada em aberto"
        : now === 0
          ? "Nada vence nos próximos 7 dias"
          : `${Math.round(share * 100)}% ${view.late.length > 0 ? "venceu ou vence" : "vence"} em 7 dias`;
    return (
      <ArcHero
        title="Falta pagar em 30 dias"
        value={total}
        note={note}
        share={share}
        figures={
          view.open.length === 0
            ? []
            : [
                ...(view.late.length > 0 ? [{ label: "Vencido", value: sum(view.late) }] : []),
                { label: "Até 7 dias", value: sum(view.week) },
                { label: "Depois", value: sum(view.later) },
              ]
        }
      >
        {next && (
          <button type="button" className="arc-hero-pill" onClick={() => setOpenId(next.id)}>
            <Icon name={KIND_ICON[next.kind]} />
            <span>
              <b>{next.title}</b> {dueText(next).text.toLowerCase()}
            </span>
            <Icon name="chevron" className="icon is-right" />
          </button>
        )}
      </ArcHero>
    );
  }

  // Um quadradinho por tipo, com o que está em aberto; tocar abre a tela dele.
  function types() {
    if (!view) return null;
    const cards = view.open.filter((item) => item.kind === "card");
    const bills = view.open.filter((item) => item.kind === "recurring" || isSingle(item));
    const debts = view.open.filter((item) => item.kind === "debt" && !isSingle(item));
    const owedToMe = loans.filter((loan) => loan.direction === "lent").reduce((total, loan) => total + loan.remaining, 0);
    const iOwe = loans.filter((loan) => loan.direction === "borrowed").reduce((total, loan) => total + loan.remaining, 0);
    const lateLoan = loans.some((loan) => loan.isOverdue);
    const amount = (items: BillItem[]) => (items.length > 0 ? formatCurrency(sum(items)) : "Nada em aberto");
    const tiles: { to: string; label: string; icon: IconName; lines: string[]; module: ModuleKey; late?: boolean }[] = [
      { to: "/cards", label: "Cartões", icon: "card", lines: [amount(cards)], module: "cards" },
      { to: "/a-pagar?aba=fixas", label: "Contas fixas", icon: "repeat", lines: [amount(bills)], module: "payables" },
      { to: "/a-pagar?aba=dividas", label: "Parceladas", icon: "file", lines: [amount(debts)], module: "debts" },
      {
        to: owedToMe === 0 && iOwe > 0 ? "/loans?lado=devo" : "/loans",
        label: "Empréstimos",
        icon: "coin",
        lines: [
          ...(owedToMe > 0 ? [`Te devem ${formatCurrency(owedToMe)}`] : []),
          ...(iOwe > 0 ? [`Você deve ${formatCurrency(iOwe)}`] : []),
          ...(loans.length === 0 ? ["Nada em aberto"] : []),
          ...(lateLoan ? ["Prazo passou"] : []),
        ],
        module: "loans",
        late: lateLoan,
      },
    ];
    const shown = tiles.filter((tile) => moduleOn(tile.module));
    if (shown.length === 0) return null;
    return (
      <section className="ui-sec" aria-label="Por tipo">
        <div className="ui-sec-head">
          <h2>Por tipo</h2>
        </div>
        <div className="ui-types">
          {shown.map((tile) => (
            <Link key={tile.to} to={tile.to} className="card ui-type">
              <span className="ui-chip-icon" aria-hidden="true">
                <Icon name={tile.icon} />
              </span>
              <strong>{tile.label}</strong>
              {tile.lines.map((line, index) => (
                <small key={line} className={tile.late && index === tile.lines.length - 1 ? "ui-due is-late" : undefined}>
                  {line}
                </small>
              ))}
            </Link>
          ))}
        </div>
      </section>
    );
  }

  const addLinks: { to: string; label: string; hint: string; icon: IconName; module: ModuleKey }[] = [
    { to: "/a-pagar?aba=fixas", label: "Conta", hint: "Aluguel, internet, luz", icon: "repeat", module: "payables" },
    { to: "/cards", label: "Cartão de crédito", hint: "A fatura entra aqui sozinha", icon: "card", module: "cards" },
    { to: "/a-pagar?aba=dividas", label: "Compra parcelada", hint: "Celular, sofá, financiamento", icon: "file", module: "debts" },
    { to: "/loans", label: "Empréstimo", hint: "Quem te deve ou pra quem você deve", icon: "coin", module: "loans" },
  ];

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack">
        {error && <p className="alert">{error}</p>}
        {!data || !view ? (
          !error && <PageSkeleton cards={3} />
        ) : (
          <>
            {hero()}

            <section className="ui-sec" aria-label="Próximas contas">
              <div className="ui-sec-head">
                <h2>Próximas contas</h2>
                <button type="button" onClick={() => setIsAdding(true)}>
                  <Icon name="plus" /> Nova
                </button>
              </div>
              <div className="card">
                {nothing ? (
                  <EmptyState
                    art="receipt"
                    action={
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => setIsAdding(true)}>
                        Adicionar uma conta
                      </button>
                    }
                  >
                    Nada pra pagar por aqui. Adicione o aluguel, a internet ou um cartão.
                  </EmptyState>
                ) : view.open.length === 0 ? (
                  <p className="ui-muted">Nada em aberto nos próximos 30 dias.</p>
                ) : (
                  <ul className="ui-rows">{(showAll ? view.open : view.open.slice(0, SHOWN_FIRST)).map(row)}</ul>
                )}
                {!showAll && view.open.length > SHOWN_FIRST && (
                  <button type="button" className="ui-more" onClick={() => setShowAll(true)}>
                    Ver mais {view.open.length - SHOWN_FIRST}
                  </button>
                )}
              </div>
              {view.paid.length > 0 && (
                <>
                  <button type="button" className="ui-more" aria-expanded={showPaid} onClick={() => setShowPaid((v) => !v)}>
                    {showPaid ? "Esconder" : "Ver"} pagas este mês ({view.paid.length})
                  </button>
                  {showPaid && (
                    <div className="card">
                      <ul className="ui-rows">{view.paid.map(row)}</ul>
                    </div>
                  )}
                </>
              )}
            </section>

            {types()}
          </>
        )}
      </div>

      {opened && (
        <Sheet onClose={() => setOpenId(null)} labelledBy="bill-title">
          <div className="ui-detail">
            <h2 id="bill-title">{opened.title}</h2>
            <strong className="ui-detail-value">{amountLabel(opened)}</strong>
            {!opened.isPaid && <p className={`ui-due ${dueText(opened).tone}`}>{dueText(opened).text}</p>}
            <p className="ui-muted">{detailText(opened)}</p>
            {opened.kind === "debt" && opened.debt && !isSingle(opened) && (
              <span className="ui-bar" role="img" aria-label={`${opened.debt.paidCount} de ${opened.debt.installmentsCount} parcelas pagas`}>
                <i style={{ width: `${(opened.debt.paidCount / opened.debt.installmentsCount) * 100}%` }} />
              </span>
            )}
            {opened.pay && !(opened.pay.type === "recurring" && opened.isPaid) && (
              <button
                type="button"
                className={`btn ${opened.isPaid ? "btn-outline" : "btn-primary"}`}
                disabled={busyId === opened.id}
                onClick={() => {
                  setOpenId(null);
                  void togglePaid(opened);
                }}
              >
                {opened.isPaid ? "Desmarcar como paga" : opened.kind === "card" ? "Pagar fatura" : "Marcar como paga"}
              </button>
            )}
            <Link to={opened.kind === "card" && opened.pay?.type === "card" ? `/cards/${opened.pay.cardId}/fatura?mes=${opened.pay.month}` : opened.link} className="ui-more">
              {opened.kind === "card"
                ? "Ver as compras da fatura"
                : isSingle(opened)
                  ? "Abrir em A pagar"
                  : opened.kind === "debt"
                    ? "Ver todas as parcelas"
                    : "Editar conta fixa"}
            </Link>
          </div>
        </Sheet>
      )}
      {isAdding && (
        <Sheet onClose={() => setIsAdding(false)} labelledBy="add-title">
          <div className="ui-detail">
            <h2 id="add-title">O que você quer adicionar?</h2>
            <ul className="ui-rows">
              {addLinks
                .filter((link) => moduleOn(link.module))
                .map((link) => (
                  <li key={link.to}>
                    <Link to={link.to} className="ui-row">
                      <span className="ui-chip-icon" aria-hidden="true">
                        <Icon name={link.icon} />
                      </span>
                      <span className="ui-row-text">
                        <strong>{link.label}</strong>
                        <small>{link.hint}</small>
                      </span>
                    </Link>
                  </li>
                ))}
            </ul>
          </div>
        </Sheet>
      )}
      {payingBill && <PayBillSheet reminder={payingBill} onClose={() => setPayingBill(null)} onDone={() => void load()} />}
      {payingCard && payingCard.pay?.type === "card" && (
        <CardPaySheet
          cardId={payingCard.pay.cardId}
          cardName={payingCard.card?.name ?? payingCard.title.replace(/^Fatura /, "")}
          month={payingCard.pay.month}
          remaining={payingCard.amount}
          defaultAccountOwner={payingCard.card?.ownerUserId ?? null}
          onClose={() => setPayingCard(null)}
          onPaid={() => void load()}
        />
      )}
    </AppLayout>
  );
}
