// FATURA DO CARTÃO -- tela própria, no estilo da fatura do banco.
// Endereço: /cards/:id/fatura (opcional ?mes=AAAA-MM). Abre pelo nome do
// cartão no Painel ou pelo "Ver fatura" em Cartões.
// Dados (rotas que já existiam, nada novo no backend):
//   - GET /api/cards                       -> nome, limite, limite usado, dia que fecha
//   - GET /api/cards/:id/statement?month=  -> total, vencimento, paga, compras
//   - PATCH /api/cards/:id/statements/:mes -> marcar como paga / reabrir
//   - GET /api/cards/:id/statements        -> todas as faturas, mês a mês (faixa de meses)
//   - POST/PATCH/DELETE /api/cards/:id/purchases -> lançar / editar / remover compra
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ArcHero } from "../components/ArcHero";
import { CategoryIcon } from "../components/CategoryIcon";
import { useConfirm } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/ToastProvider";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { categoriesFor, type CategoryType } from "../utils/categories";
import {
  formatCurrency,
  monthLongName,
  parseLocalDate,
  todayISO,
} from "../utils/format";
import { bankName } from "../utils/bankName";
import { CardPaySheet } from "../components/CardPaySheet";
import { parseMoney, toMoneyInput } from "../utils/money";

interface CardRow {
  id: string;
  name: string;
  closingDay: number;
  limit: string | null;
  limitUsed: string | null;
  ownerUserId?: string | null;
  currentStatement: { month: string };
}

interface PurchaseRow {
  id: string;
  description: string;
  amount: string;
  categoryId: string | null;
  buyerId: string;
  purchaseDate: string;
  installmentNumber: number;
  installmentsCount: number;
}

type StatementStatus = "empty" | "open" | "partial" | "paid" | "carried";

interface StatementDetail {
  month: string;
  dueDate: string;
  total: string;
  isPaid: boolean;
  purchases: PurchaseRow[];
  // Pagamentos em partes (o resto de uma fatura vencida vai pra próxima).
  status?: StatementStatus;
  carryIn?: string;
  paid?: string;
  remaining?: string;
  carriedOut?: string;
  payments?: { id: string; amount: string; paidAt: string }[];
}

const STATUS_LABEL: Record<StatementStatus, string> = {
  empty: "Sem compras",
  open: "Aberta",
  partial: "Paga em parte",
  paid: "Paga",
  carried: "Resto na próxima",
};

interface StatementMonthRow {
  month: string;
  dueDate: string;
  total: string;
  isPaid: boolean;
  status?: StatementStatus;
}

interface CategoryRow {
  id: string;
  name: string;
  emoji?: string | null;
  type?: CategoryType;
}

interface MemberRow {
  id: string;
  displayName: string;
}

// As mesmas opções de Cartões e da Nova despesa (o backend só aceita estas).
const INSTALLMENT_OPTIONS = [1, 2, 3, 4, 6, 12];

const shortDay = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

// "3 de novembro" -- sem o "Hoje"/"Ontem" do dayLabel de utils/format: numa
// fatura conta a data da compra.
function purchaseDayLabel(iso: string): string {
  return parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
}

function showChip(chip: HTMLButtonElement | null) {
  const strip = chip?.parentElement;
  if (chip && strip) strip.scrollLeft = chip.offsetLeft - (strip.clientWidth - chip.clientWidth) / 2;
}

export function CardStatementPage() {
  const { id: cardId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const isDesktop = useIsDesktop();

  const [card, setCard] = useState<CardRow | null>(null);
  const [statement, setStatement] = useState<StatementDetail | null>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [isPaying, setIsPaying] = useState(false);
  const [editing, setEditing] = useState<PurchaseRow | null>(null);
  // A compra tocada: a folha mostra os detalhes e o que dá pra fazer.
  const [open, setOpen] = useState<PurchaseRow | null>(null);
  const [statementMonths, setStatementMonths] = useState<StatementMonthRow[]>([]);

  // Mês da fatura: o da URL (?mes=) ou, sem ele, a fatura atual do cartão.
  const month = searchParams.get("mes") ?? card?.currentStatement.month ?? null;

  const loadCard = useCallback(async () => {
    const cards = await apiRequest<CardRow[]>("/cards", { token });
    const found = cards.find((c) => c.id === cardId) ?? null;
    setCard(found);
    if (!found) setError("Cartão não encontrado.");
    return found;
  }, [cardId, token]);

  // A fatura na tela agora: a resposta de uma fatura que a pessoa já deixou
  // pra trás (trocou de mês rápido) é descartada.
  const activeMonthRef = useRef(month);
  activeMonthRef.current = month;

  const loadStatement = useCallback(
    async (target: string) => {
      const isActive = () => target === activeMonthRef.current;
      setIsLoading(true);
      setError(null);
      try {
        const detail = await apiRequest<StatementDetail>(`/cards/${encodeURIComponent(cardId)}/statement?month=${encodeURIComponent(target)}`, { token });
        if (isActive()) setStatement(detail);
      } catch (err) {
        if (isActive()) setError(err instanceof ApiError ? err.message : "Não foi possível carregar a fatura");
      } finally {
        if (isActive()) setIsLoading(false);
      }
    },
    [cardId, token]
  );

  // Todas as faturas do cartão, uma por mês, pra faixa de meses no topo.
  const loadStatementMonths = useCallback(async () => {
    try {
      setStatementMonths(await apiRequest<StatementMonthRow[]>(`/cards/${encodeURIComponent(cardId)}/statements`, { token }));
    } catch {
      setStatementMonths([]);
    }
  }, [cardId, token]);

  useEffect(() => {
    void loadStatementMonths();
  }, [loadStatementMonths]);

  useEffect(() => {
    loadCard().catch((err) => setError(err instanceof ApiError ? err.message : "Não foi possível carregar o cartão"));
    apiRequest<CategoryRow[]>("/categories", { token })
      .then(setCategories)
      .catch(() => setCategories([]));
    apiRequest<{ members: MemberRow[] }>("/groups/me", { token })
      .then((group) => setMembers(group.members))
      .catch(() => setMembers([]));
  }, [loadCard, token]);

  useEffect(() => {
    if (month) void loadStatement(month);
  }, [month, loadStatement]);

  const memberName = (userId: string) =>
    userId === user?.id ? "Você" : (members.find((member) => member.id === userId)?.displayName ?? "Alguém do grupo");
  const categoryOf = (id: string | null) => categories.find((c) => c.id === id) ?? null;
  const categoryName = (id: string | null) => categoryOf(id)?.name ?? "Sem categoria";

  // Compras agrupadas por dia da compra, da mais recente pra mais antiga.
  const days = useMemo(() => {
    const groups = new Map<string, PurchaseRow[]>();
    for (const purchase of [...(statement?.purchases ?? [])].sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate))) {
      const list = groups.get(purchase.purchaseDate) ?? [];
      list.push(purchase);
      groups.set(purchase.purchaseDate, list);
    }
    return [...groups.entries()].map(([date, purchases]) => ({
      date,
      purchases,
      total: purchases.reduce((sum, p) => sum + Number(p.amount), 0),
    }));
  }, [statement]);

  // A faixa mostra as faturas com compra, a atual e a que está aberta na tela
  // (mesmo vazias).
  const monthChips = useMemo(() => {
    const list = [...statementMonths];
    for (const extra of [card?.currentStatement.month, month]) {
      if (extra && !list.some((s) => s.month === extra)) list.push({ month: extra, dueDate: "", total: "0", isPaid: false });
    }
    return list.sort((a, b) => b.month.localeCompare(a.month));
  }, [statementMonths, month, card]);

  async function refresh() {
    await Promise.all([loadCard(), loadStatementMonths(), month ? loadStatement(month) : Promise.resolve()]);
  }

  // Tira um pagamento: o lançamento dele some e o dinheiro volta pra conta.
  async function removePayment(paymentId: string, amount: string) {
    if (!month) return;
    const confirmed = await confirm({
      title: "Tirar esse pagamento?",
      body: `${formatCurrency(Number(amount))} volta pra conta e a fatura fica com esse valor em aberto de novo.`,
      confirmLabel: "Tirar pagamento",
    });
    if (!confirmed) return;
    try {
      await apiRequest(`/cards/${encodeURIComponent(cardId)}/statements/${encodeURIComponent(month)}/payments/${encodeURIComponent(paymentId)}`, {
        method: "DELETE",
        token,
      });
      showToast("Pagamento tirado", { variant: "info" });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível tirar o pagamento");
    }
  }

  async function removePurchase(purchase: PurchaseRow) {
    const confirmed = await confirm({
      title: "Excluir essa compra?",
      body: purchase.installmentsCount > 1 ? "Sai só esta parcela; as outras continuam nas próximas faturas." : "Ela sai da fatura.",
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;
    try {
      await apiRequest(`/cards/${encodeURIComponent(cardId)}/purchases/${purchase.id}`, { method: "DELETE", token });
      showToast("Compra excluída");
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível remover a compra");
    }
  }

  const limit = card?.limit !== null && card?.limit !== undefined ? Number(card.limit) : null;
  const used = card?.limitUsed !== null && card?.limitUsed !== undefined ? Number(card.limitUsed) : null;
  const usedShare = limit && used !== null ? used / limit : 0;
  const paid = Number(statement?.paid ?? 0);
  const remaining = statement ? Number(statement.remaining ?? (statement.isPaid ? 0 : statement.total)) : 0;
  const carryIn = Number(statement?.carryIn ?? 0);
  const payments = statement?.payments ?? [];

  const heroTitle = month ? `Fatura de ${monthLongName(month).toLowerCase()}` : "Fatura";
  const heroValue = remaining > 0 ? remaining : Number(statement?.total ?? 0);
  const heroNote = statement
    ? [
        statement.status === "empty" ? "Sem compras" : remaining > 0 ? `Vence ${shortDay(statement.dueDate)}` : STATUS_LABEL[statement.status ?? "paid"],
        limit !== null && used !== null ? `${Math.round(usedShare * 100)}% do limite usado` : card ? `fecha dia ${card.closingDay}` : "",
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  const heroFigures =
    limit !== null && used !== null
      ? [
          { label: "Limite usado", value: used },
          used > limit ? { label: "Passou do limite", value: used - limit } : { label: "Ainda dá pra usar", value: limit - used },
        ]
      : [];

  const payButton = remaining > 0 && (
    <button type="button" className="arc-hero-pill" onClick={() => setIsPaying(true)}>
      <Icon name="card" />
      <span>
        <b>{paid > 0 ? "Pagar o resto" : "Pagar fatura"}</b>
      </span>
      <Icon name="chevron" className="icon is-right" />
    </button>
  );

  const backLink = (
    <Link to="/cards" className="fatura-back">
      <Icon name="chevron" /> Cartões
    </Link>
  );

  // Uma fatura por mês: toca no mês pra ver só as compras dela.
  const strip = statementMonths.length > 0 && month && (
    <nav className="fatura-month-strip" aria-label="Faturas por mês">
      {monthChips.map((s) => (
        <button
          key={s.month}
          type="button"
          className={`fatura-month-chip${s.month === month ? " active" : ""}`}
          aria-current={s.month === month ? "true" : undefined}
          // Várias faturas: a que está aberta aparece sem precisar arrastar.
          ref={s.month === month ? showChip : undefined}
          onClick={() => setSearchParams({ mes: s.month }, { replace: true })}
        >
          <span className="fatura-month-chip-name">
            {monthLongName(s.month).slice(0, 3)}/{s.month.slice(2, 4)}
          </span>
          <span className="fatura-month-chip-total">{formatCurrency(Number(s.total))}</span>
          <span className={`fatura-month-chip-status${s.isPaid ? " paid" : ""}`}>
            {s.status === "partial"
              ? "Em parte"
              : s.isPaid
                ? "Paga"
                : s.month === card?.currentStatement.month
                  ? "Atual"
                  : s.month > (card?.currentStatement.month ?? "")
                    ? "Futura"
                    : "Aberta"}
          </span>
        </button>
      ))}
    </nav>
  );

  // Só quando tem o que dizer: resto da fatura anterior ou pagamento em parte.
  const paymentsBlock = statement && (carryIn > 0 || paid > 0) && (
    <section className="ui-sec" aria-label="Pagamentos">
      <div className="ui-sec-head">
        <h2>Pagamentos</h2>
      </div>
      <div className="card fatura-paid">
        {carryIn > 0 && <p>Inclui {formatCurrency(carryIn)} que faltou pagar da fatura anterior.</p>}
        {statement.status === "carried" && <p>{formatCurrency(Number(statement.carriedOut))} foi pra próxima fatura.</p>}
        {paid > 0 && payments.length === 0 && <p>Pago {formatCurrency(paid)}.</p>}
        {payments.length > 0 && (
          <ul>
            {payments.map((payment) => (
              <li key={payment.id}>
                <span>
                  {formatCurrency(Number(payment.amount))} em {shortDay(payment.paidAt)}
                </span>
                <button
                  type="button"
                  className="link-button"
                  aria-label={`Tirar o pagamento de ${formatCurrency(Number(payment.amount))}`}
                  onClick={() => void removePayment(payment.id, payment.amount)}
                >
                  Tirar
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );

  const list = (
    <section className="ui-sec" aria-label="Compras da fatura" aria-busy={isLoading}>
      <div className="ui-sec-head">
        <h2>Compras</h2>
        {statement && !statement.isPaid && (
          <button type="button" onClick={() => setIsAdding(true)}>
            <Icon name="plus" /> Lançar compra
          </button>
        )}
      </div>
      <div className="card tx-list">
        {!statement && isLoading && <p className="ui-muted fatura-empty">Carregando…</p>}
        {statement && days.length === 0 && <p className="ui-muted fatura-empty">Nenhuma compra nessa fatura.</p>}
        {days.map((day) => (
          <section key={day.date} aria-label={purchaseDayLabel(day.date)}>
            <h2>
              {purchaseDayLabel(day.date)}
              {day.purchases.length > 1 && <small>{formatCurrency(day.total)}</small>}
            </h2>
            <ul className="ui-rows">
              {day.purchases.map((purchase) => {
                const category = categoryOf(purchase.categoryId);
                const installment = purchase.installmentsCount > 1 ? `, parcela ${purchase.installmentNumber} de ${purchase.installmentsCount}` : "";
                const buyer = memberName(purchase.buyerId);
                return (
                  <li key={purchase.id}>
                    <button type="button" className="ui-row" onClick={() => setOpen(purchase)}>
                      <CategoryIcon categoryId={purchase.categoryId} name={category?.name ?? null} emoji={category?.emoji ?? null} />
                      <span className="ui-row-text">
                        <strong>{bankName(purchase.description)}</strong>
                        <small>
                          {categoryName(purchase.categoryId)}
                          {installment}
                          {!isDesktop && purchase.buyerId !== user?.id && `, ${buyer}`}
                        </small>
                      </span>
                      {isDesktop && <span className="tx-col">{buyer}</span>}
                      <b>{formatCurrency(Number(purchase.amount))}</b>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );

  const alert = error && (
    <p className="alert" role="alert">
      {error}
    </p>
  );

  return (
    <AppLayout wide={isDesktop}>
      {isDesktop ? (
        <div className="page-stack ui-stack tela-pc">
          <header className="fatura-pc-head">
            {backLink}
            <h1>{card?.name ?? "Fatura"}</h1>
          </header>
          {strip}
          {alert}
          <div className="tela-pc-cols">
            <div>{list}</div>
            <aside>
              {statement && month && (
                <section className="pc-hero painel-pc-month" aria-label="Resumo da fatura">
                  <div className="pc-hero-main">
                    <h2>{heroTitle}</h2>
                    <strong>{formatCurrency(heroValue)}</strong>
                    {limit !== null && (
                      <span className="pc-hero-bar" aria-hidden="true">
                        <i style={{ width: `${Math.min(1, usedShare) * 100}%` }} />
                      </span>
                    )}
                    <p>{heroNote}</p>
                  </div>
                  {heroFigures.length > 0 && (
                    <dl>
                      {heroFigures.map((figure) => (
                        <div key={figure.label}>
                          <dt>{figure.label}</dt>
                          <dd>{formatCurrency(figure.value)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {payButton}
                </section>
              )}
              {paymentsBlock}
            </aside>
          </div>
        </div>
      ) : (
        <div className="page-stack ui-stack">
          <ArcHero
            title={heroTitle}
            value={heroValue}
            note={heroNote}
            share={usedShare}
            figures={heroFigures}
            top={
              <>
                {backLink}
                <strong className="fatura-card-name">{card?.name}</strong>
              </>
            }
          >
            {payButton}
          </ArcHero>
          {strip}
          {alert}
          {paymentsBlock}
          {list}
        </div>
      )}

      {open && (
        <Sheet onClose={() => setOpen(null)} labelledBy="compra-title">
          <div className="ui-detail">
            <h2 id="compra-title">{bankName(open.description)}</h2>
            <strong className="ui-detail-value">{formatCurrency(Number(open.amount))}</strong>
            <dl className="tx-facts">
              <div>
                <dt>Quando</dt>
                <dd>{purchaseDayLabel(open.purchaseDate)}</dd>
              </div>
              <div>
                <dt>Categoria</dt>
                <dd>{categoryName(open.categoryId)}</dd>
              </div>
              <div>
                <dt>Quem comprou</dt>
                <dd>{memberName(open.buyerId)}</dd>
              </div>
              {open.installmentsCount > 1 && (
                <div>
                  <dt>Parcela</dt>
                  <dd>
                    {open.installmentNumber} de {open.installmentsCount}
                  </dd>
                </div>
              )}
            </dl>
            {statement?.isPaid ? (
              <p className="ui-muted">Essa fatura já foi paga. Pra mudar a compra, tire o pagamento antes.</p>
            ) : (
              <div className="ui-actions">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(null);
                    setEditing(open);
                  }}
                >
                  <Icon name="pencil" /> Editar
                </button>
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => {
                    setOpen(null);
                    void removePurchase(open);
                  }}
                >
                  <Icon name="trash" /> Excluir
                </button>
              </div>
            )}
          </div>
        </Sheet>
      )}

      {(isAdding || editing) && (
        <PurchaseSheet
          cardId={cardId}
          purchase={editing}
          categories={categoriesFor(categories, "expense")}
          members={members}
          onClose={() => {
            setIsAdding(false);
            setEditing(null);
          }}
          onSaved={async () => {
            showToast(editing ? "Compra atualizada" : "Compra lançada no cartão");
            setIsAdding(false);
            setEditing(null);
            await refresh();
          }}
        />
      )}
      {isPaying && statement && month && card && (
        <CardPaySheet
          cardId={cardId}
          cardName={card.name}
          month={month}
          remaining={Number(statement.remaining ?? statement.total)}
          defaultAccountOwner={card.ownerUserId ?? null}
          onClose={() => setIsPaying(false)}
          onPaid={() => void refresh()}
        />
      )}
    </AppLayout>
  );
}

// Mesma compra que dá pra lançar em Cartões: o que foi, valor, data,
// parcelas, categoria e quem comprou. Com `purchase`, edita essa compra:
// nome, categoria e quem comprou valem pra todas as parcelas em aberto; o
// valor é só o desta parcela; a data só muda na compra à vista (e pode
// levar a compra pra outra fatura).
function PurchaseSheet({
  cardId,
  purchase,
  categories,
  members,
  onClose,
  onSaved,
}: {
  cardId: string;
  purchase: PurchaseRow | null;
  categories: CategoryRow[];
  members: MemberRow[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { user, token } = useAuth();
  const isEdit = purchase !== null;
  const isInstallment = (purchase?.installmentsCount ?? 1) > 1;
  const [description, setDescription] = useState(purchase?.description ?? "");
  const [amount, setAmount] = useState(purchase ? toMoneyInput(Number(purchase.amount)) : "");
  const [purchaseDate, setPurchaseDate] = useState(purchase?.purchaseDate ?? todayISO());
  const [installments, setInstallments] = useState("1");
  const [categoryId, setCategoryId] = useState(purchase?.categoryId ?? "");
  const [buyerId, setBuyerId] = useState(purchase?.buyerId ?? user?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsedAmount = parseMoney(amount);
    if (!description.trim() || !(parsedAmount > 0) || !buyerId || !purchaseDate) {
      setError("Informe descrição, valor, quem comprou e a data.");
      return;
    }
    setIsSaving(true);
    try {
      const base = {
        description: description.trim(),
        amount: parsedAmount,
        categoryId: categoryId || null,
        buyerId,
        purchaseDate,
      };
      if (purchase) {
        await apiRequest(`/cards/${encodeURIComponent(cardId)}/purchases/${encodeURIComponent(purchase.id)}`, {
          method: "PATCH",
          token,
          body: base,
        });
      } else {
        await apiRequest(`/cards/${encodeURIComponent(cardId)}/purchases`, {
          method: "POST",
          token,
          body: { ...base, installments: Number(installments) },
        });
      }
      await onSaved();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? "A fatura desse mês já foi paga. Mude a data ou reabra a fatura."
          : err instanceof ApiError
            ? err.message
            : isEdit
              ? "Não foi possível salvar a compra"
              : "Não foi possível lançar a compra"
      );
      setIsSaving(false);
    }
  }

  return (
    <Sheet onClose={onClose} labelledBy="purchase-sheet-title">
      <h1 id="purchase-sheet-title">{isEdit ? "Editar compra" : "Lançar compra"}</h1>
      {isInstallment && purchase && (
        <p className="refresh-note">
          Parcela {purchase.installmentNumber}/{purchase.installmentsCount}. Nome, categoria e quem comprou mudam em todas as parcelas
          em aberto; o valor muda só nesta.
        </p>
      )}
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="purchase-description">O que foi</label>
          <input id="purchase-description" value={description} onChange={(e) => setDescription(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="purchase-amount">{isInstallment ? "Valor desta parcela (R$)" : "Valor (R$)"}</label>
          <input id="purchase-amount" inputMode="decimal" placeholder="0,00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="purchase-date">Data da compra</label>
          <input
            id="purchase-date"
            type="date"
            value={purchaseDate}
            onChange={(e) => setPurchaseDate(e.target.value)}
            disabled={isInstallment}
            required
          />
          {isEdit && !isInstallment && <p className="field-hint">Mudar a data pode passar a compra pra outra fatura.</p>}
        </div>
        {!isEdit && (
          <div className="field">
            <label htmlFor="purchase-installments">Parcelas</label>
            <select id="purchase-installments" value={installments} onChange={(e) => setInstallments(e.target.value)}>
              {INSTALLMENT_OPTIONS.map((count) => (
                <option key={count} value={count}>
                  {count === 1 ? "À vista" : `${count}x`}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="purchase-category">Categoria (opcional)</label>
          <select id="purchase-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Sem categoria</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </div>
        {members.length > 1 && (
          <div className="field">
            <label htmlFor="purchase-buyer">Quem comprou</label>
            <select id="purchase-buyer" value={buyerId} onChange={(e) => setBuyerId(e.target.value)}>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.id === user?.id ? "Você" : member.displayName}
                </option>
              ))}
            </select>
          </div>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={isSaving}>
          {isSaving ? "Salvando..." : isEdit ? "Salvar alterações" : "Lançar no cartão"}
        </button>
      </form>
    </Sheet>
  );
}
