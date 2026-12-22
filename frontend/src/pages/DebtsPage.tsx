import { useEffect, useMemo, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { EditDebtModal } from "../components/EditDebtModal";
import { EditInstallmentModal } from "../components/EditInstallmentModal";
import { EmptyState } from "../components/EmptyState";
import { PayOffDebtSheet } from "../components/PayOffDebtSheet";
import { MoreOptions } from "../components/MoreOptions";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, monthYearLabel } from "../utils/format";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { Icon } from "../components/Icon";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { BillsTabs } from "../components/BillsTabs";
import { categoriesFor, type CategoryType } from "../utils/categories";
import { parseMoney } from "../utils/money";

interface CategoryRow {
  id: string;
  name: string;
  type?: CategoryType;
}

interface InstallmentRow {
  id: string;
  installmentNumber: number;
  amount: string;
  isPaid: boolean;
  referenceMonth: string;
  dueDate: string | null;
}

interface DebtRow {
  id: string;
  scope: "personal" | "joint";
  name: string;
  description: string | null;
  totalAmount: string;
  installmentsCount: number;
  startMonth: string;
  dueDay: number | null;
  // Categoria do gasto que entra no extrato a cada parcela paga.
  categoryId: string | null;
  installments: InstallmentRow[];
  paidAmount: number;
  remainingAmount: number;
  paidCount: number;
  remainingCount: number;
}

// `embedded`: dentro da aba "A pagar" (sem o próprio AppLayout e abas).
export function DebtsPage({ embedded = false }: { embedded?: boolean }) {
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const cacheKey = `debts:${user?.id ?? "anon"}`;

  const [debts, setDebts] = useState<DebtRow[] | null>(() => readCache(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [editingDebt, setEditingDebt] = useState<DebtRow | null>(null);
  const [payingOff, setPayingOff] = useState<DebtRow | null>(null);
  const [editingInstallment, setEditingInstallment] = useState<
    (InstallmentRow & { debtId: string; installmentsCount: number }) | null
  >(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [installmentsCount, setInstallmentsCount] = useState("2");
  const [scope, setScope] = useState<"personal" | "joint">("personal");
  const [startMonth, setStartMonth] = useState(currentMonthParam());
  const [dueDay, setDueDay] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function load() {
    try {
      const sameGroup = sameGroupGuard();
      const [result, categoriesRes] = await Promise.all([
        apiRequest<DebtRow[]>("/debts", { token }),
        // Categorias são extra: se falharem, as dívidas aparecem igual (sem o nome da categoria).
        apiRequest<CategoryRow[]>("/categories", { token }).catch(() => null),
      ]);
      if (!sameGroup()) return;
      setDebts(result);
      if (categoriesRes) setCategories(categoriesRes);
      writeCache(cacheKey, result);
    } catch (err) {
      // Deixa `debts` como estava (do cache ou null) -- as seções de "vazio" abaixo
      // só aparecem quando `debts` não é null, então uma falha ao carregar nunca é
      // confundida com "confirmado: nenhuma dívida".
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar as dívidas");
    }
  }

  useEffect(() => {
    load();
  }, [token]);

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsedTotal = parseMoney(totalAmount);
    const parsedCount = Number(installmentsCount);
    const parsedDueDay = dueDay ? Number(dueDay) : null;
    if (!name.trim() || !(parsedTotal > 0) || !(parsedCount >= 1) || !startMonth) {
      setError("Informe nome, valor total, o mês da primeira parcela e em quantas vezes.");
      return;
    }
    if (parsedDueDay !== null && (!Number.isInteger(parsedDueDay) || parsedDueDay < 1 || parsedDueDay > 31)) {
      setError("O dia de vencimento precisa ser entre 1 e 31.");
      return;
    }

    setIsSubmitting(true);
    try {
      await apiRequest("/debts", {
        method: "POST",
        token,
        body: {
          name: name.trim(),
          description: description.trim() || null,
          totalAmount: parsedTotal,
          installmentsCount: parsedCount,
          scope,
          startMonth,
          dueDay: parsedDueDay,
          categoryId: categoryId || null,
        },
      });
      setName("");
      setCategoryId("");
      setDescription("");
      setTotalAmount("");
      setIsCreateOpen(false);
      setInstallmentsCount("2");
      setStartMonth(currentMonthParam());
      setDueDay("");
      showToast(parsedCount === 1 ? "Conta salva em A pagar → Contas" : "Dívida cadastrada");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a dívida");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function toggleInstallment(debt: DebtRow, installment: InstallmentRow) {
    if (installment.isPaid) {
      const confirmed = await confirm({
        title: "Desfazer o pagamento?",
        body: "O lançamento gerado por essa parcela some do extrato.",
        confirmLabel: "Desfazer pagamento",
      });
      if (!confirmed) return;
    }

    try {
      await apiRequest(`/debts/${debt.id}/installments/${installment.id}`, {
        method: "PATCH",
        token,
        body: { isPaid: !installment.isPaid },
      });
      showToast(installment.isPaid ? "Parcela reaberta" : "Parcela paga", installment.isPaid ? { variant: "info" } : undefined);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível atualizar a parcela");
    }
  }

  async function handleDelete(debtId: string) {
    const confirmed = await confirm({
      title: "Excluir essa dívida?",
      body: "Isso também remove as parcelas e os lançamentos gerados por ela.",
      confirmLabel: "Excluir dívida",
    });
    if (!confirmed) return;

    try {
      await apiRequest(`/debts/${debtId}`, { method: "DELETE", token });
      showToast("Dívida excluída");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível remover a dívida");
    }
  }

  function renderDebtCard(debt: DebtRow) {
    const percent = Math.round((debt.paidAmount / Number(debt.totalAmount)) * 100);
    const categoryName = categories.find((c) => c.id === debt.categoryId)?.name;
    // "Moradia · Loja do centro": categoria antes da descrição, as duas opcionais.
    const subtitle = [categoryName, debt.description].filter(Boolean).join(" · ");
    return (
      <div key={debt.id} className="card debt-card">
        <div className="section-header">
          <p className="card-title">
            {debt.name}
          </p>
          <div className="transaction-row-actions">
            <button type="button" className="btn-icon" title="Editar dívida" onClick={() => setEditingDebt(debt)}>
              <Icon name="pencil" />
            </button>
            <button type="button" className="btn-icon" title="Remover dívida" onClick={() => handleDelete(debt.id)}>
              ✕
            </button>
          </div>
        </div>
        {subtitle && <p className="card-subtitle" style={{ marginBottom: "0.75rem" }}>{subtitle}</p>}

        <div className="progress-track">
          <div
            className={`progress-fill${debt.scope === "personal" ? " tone-accent" : ""}`}
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="goal-amounts">
          <span className="debt-mini-value">
            {formatCurrency(debt.paidAmount)} pago de {formatCurrency(Number(debt.totalAmount))}
          </span>
          <span className="debt-mini-remaining">
            faltam {formatCurrency(debt.remainingAmount)} · {debt.remainingCount} de {debt.installmentsCount} parcelas
          </span>
        </div>

        {debt.installmentsCount > 1 && (
          <div className="installment-grid">
            {debt.installments.map((installment) => (
              <button
                key={installment.id}
                type="button"
                className={`installment-chip${installment.isPaid ? " paid" : ""}`}
                title={
                  installment.isPaid
                    ? `Parcela ${installment.installmentNumber} · ${formatCurrency(Number(installment.amount))} · ${monthYearLabel(installment.referenceMonth)} · clique pra editar`
                    : `Parcela ${installment.installmentNumber} · ${formatCurrency(Number(installment.amount))} · conta em ${monthYearLabel(installment.referenceMonth)}${installment.dueDate ? ` · vence ${installment.dueDate.split("-").reverse().join("/")}` : ""}`
                }
                onClick={() =>
                  installment.isPaid
                    ? setEditingInstallment({ ...installment, debtId: debt.id, installmentsCount: debt.installmentsCount })
                    : toggleInstallment(debt, installment)
                }
              >
                {installment.isPaid ? "✓" : installment.installmentNumber}
              </button>
            ))}
          </div>
        )}

        {debt.installmentsCount > 1 && (
          <p className="field-hint" style={{ marginTop: "0.6rem", marginBottom: 0 }}>
            Toque numa parcela paga (✓) pra mudar o valor ou o mês.{" "}
            <button type="button" className="link-button" onClick={() => setPayingOff(debt)}>
              Paguei tudo de uma vez (com desconto)
            </button>
          </p>
        )}

        {debt.installmentsCount === 1 && (
          <label className="checkbox-field" style={{ marginTop: "0.75rem", marginBottom: 0 }}>
            <input
              type="checkbox"
              checked={debt.installments[0]?.isPaid ?? false}
              onChange={() => debt.installments[0] && toggleInstallment(debt, debt.installments[0])}
            />
            Já foi paga
          </label>
        )}
      </div>
    );
  }

  // Dívida de 1 parcela é conta "só esta vez": fica em A pagar → Contas.
  const jointDebts = useMemo(() => debts?.filter((d) => d.scope === "joint" && d.installmentsCount > 1) ?? [], [debts]);
  const personalDebts = useMemo(
    () => debts?.filter((d) => d.scope === "personal" && d.installmentsCount > 1) ?? [],
    [debts]
  );

  // Sem nenhuma dívida, o formulário é a tela; com alguma, as parcelas vêm
  // primeiro e o formulário abre pelo botão.
  const hasDebts = jointDebts.length + personalDebts.length > 0;
  const showCreate = isCreateOpen || (debts !== null && !hasDebts);

  const content = (
    <>
        {!showCreate && (
          <div className="page-title-row">
            <h1>Dívidas</h1>
            <button type="button" className="btn btn-primary btn-compact" onClick={() => setIsCreateOpen(true)}>
              Nova dívida
            </button>
          </div>
        )}
        {error && !showCreate && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {showCreate && (
        <div className="card form-card">
          <div className="section-header">
            <h1>Dívidas</h1>
            {hasDebts && (
              <button type="button" className="btn btn-ghost" onClick={() => setIsCreateOpen(false)}>
                Cancelar
              </button>
            )}
          </div>
          <p className="card-subtitle">Comprou parcelado? Anote aqui e acompanhe as parcelas.</p>
          <form onSubmit={handleCreate}>
            <div className="field">
              <label htmlFor="debt-name">O que você comprou?</label>
              <input
                id="debt-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: celular, sofá, financiamento"
                required
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="debt-total">Total com juros (R$)</label>
                <input
                  id="debt-total"
                  inputMode="decimal"
                  placeholder="0,00"
                  value={totalAmount}
                  onChange={(e) => setTotalAmount(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="debt-installments">Em quantas vezes</label>
                <input
                  id="debt-installments"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={installmentsCount}
                  onChange={(e) => setInstallmentsCount(e.target.value)}
                />
              </div>
            </div>
            {parseMoney(totalAmount) > 0 && Number(installmentsCount) >= 2 && (
              <p className="field-hint">≈ {formatCurrency(parseMoney(totalAmount) / Number(installmentsCount))} por mês.</p>
            )}
            {Number(installmentsCount) === 1 && (
              <p className="field-hint">De uma vez só, ela aparece em Contas → Só esta vez.</p>
            )}

            <div className="field-row">
              <div className="field">
                <label htmlFor="debt-start-month">Primeira parcela</label>
                <input
                  id="debt-start-month"
                  type="month"
                  value={startMonth}
                  onChange={(e) => setStartMonth(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="debt-due-day">Vence no dia</label>
                <input
                  id="debt-due-day"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={31}
                  placeholder="Ex.: 10"
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <span className="field-label">De quem é?</span>
              <div className="segmented">
                <button
                  type="button"
                  className={`segmented-option${scope === "personal" ? " active" : ""}`}
                  onClick={() => setScope("personal")}
                >
                  Pessoal
                </button>
                <button
                  type="button"
                  className={`segmented-option${scope === "joint" ? " active" : ""}`}
                  onClick={() => setScope("joint")}
                >
                  Do grupo
                </button>
              </div>
            </div>

            <MoreOptions summary={categories.find((category) => category.id === categoryId)?.name ?? "Categoria e observação"}>
              <div className="field">
                <label htmlFor="debt-category">Categoria (opcional)</label>
                <select id="debt-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Sem categoria</option>
                  {categoriesFor(categories, "expense").map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
                <p className="card-subtitle" style={{ marginBottom: 0 }}>
                  As parcelas pagas entram com ela.
                </p>
              </div>

              <div className="field">
                <label htmlFor="debt-description">Observação (opcional)</label>
                <input
                  id="debt-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </MoreOptions>

            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
              {isSubmitting ? "Salvando..." : "Adicionar dívida"}
            </button>
          </form>
        </div>
        )}

        <div>
          <p className="card-title" style={{ marginBottom: "0.75rem" }}>
            Dívidas do grupo
          </p>
          {debts === null ? null : jointDebts.length === 0 ? (
            <EmptyState art="check">Nenhuma dívida do grupo. Tudo em dia.</EmptyState>
          ) : (
            <div className="page-stack">{jointDebts.map(renderDebtCard)}</div>
          )}
        </div>

        <div>
          <p className="card-title" style={{ marginBottom: "0.75rem" }}>
            Suas dívidas pessoais
          </p>
          {debts === null ? null : personalDebts.length === 0 ? (
            <EmptyState art="check">Nenhuma dívida sua. Que bom!</EmptyState>
          ) : (
            <div className="page-stack">{personalDebts.map(renderDebtCard)}</div>
          )}
        </div>
    </>
  );

  return (
    <>
      {embedded ? (
        content
      ) : (
        <AppLayout>
          <div className="page-stack">
            <BillsTabs />
            {content}
          </div>
        </AppLayout>
      )}

      {editingDebt && (
        <EditDebtModal
          debt={editingDebt}
          categories={categoriesFor(categories, "expense")}
          onClose={() => setEditingDebt(null)}
          onSaved={load}
        />
      )}

      {payingOff && <PayOffDebtSheet debt={payingOff} onClose={() => setPayingOff(null)} onSaved={load} />}

      {editingInstallment && (
        <EditInstallmentModal
          installment={editingInstallment}
          onClose={() => setEditingInstallment(null)}
          onSaved={load}
        />
      )}
    </>
  );
}
