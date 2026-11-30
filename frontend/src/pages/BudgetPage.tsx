// ============================================================================
// ORÇAMENTO: quanto dá pra gastar no mês e em cada categoria
// ============================================================================
// No topo, o limite do mês com a barra do quanto já foi e o que resta.
// Embaixo, um card por categoria: gasto de limite, "Perto do limite" a
// partir de 80% e "Passou do limite" acima de 100%. Tocar no card edita o
// limite dela. Os mesmos dados de antes (Conta e grupo > Orçamento):
// /budgets/current e /budgets/categories.
// ============================================================================
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { CategoryIcon } from "../components/CategoryIcon";
import { Kpi } from "../components/DashboardV2";
import { Icon } from "../components/Icon";
import { MonthPicker } from "../components/MonthPicker";
import { useToast } from "../components/ToastProvider";
import { AppLayout } from "../layouts/AppLayout";
import { currentMonthParam, formatCurrency, monthLongName } from "../utils/format";
import { parseMoney, toMoneyInput } from "../utils/money";

interface BudgetResponse {
  budget: { capAmount: string } | null;
  spent: number;
}

interface CategoryBudgetRow {
  categoryId: string;
  categoryName: string;
  categoryEmoji: string | null;
  capAmount: string | null;
  spent: number;
}

const tone = (percent: number) => (percent >= 100 ? "is-bad" : percent >= 80 ? "is-warn" : "");

export function BudgetPage() {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [month, setMonth] = useState(currentMonthParam);
  const [budget, setBudget] = useState<BudgetResponse | null>(null);
  const [rows, setRows] = useState<CategoryBudgetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  async function load() {
    try {
      const [current, categories] = await Promise.all([
        apiRequest<BudgetResponse>(`/budgets/current?month=${month}`, { token }),
        apiRequest<CategoryBudgetRow[]>(`/budgets/categories?month=${month}`, { token }),
      ]);
      setBudget(current);
      setRows(categories);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra carregar o orçamento.");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, month]);

  const cap = budget?.budget ? Number(budget.budget.capAmount) : null;
  const spent = budget?.spent ?? 0;
  const percent = cap ? Math.round((spent / cap) * 100) : 0;
  const [year, monthNum] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNum, 0).getDate();
  const now = new Date();
  const isCurrent = month === currentMonthParam();
  const daysLeft = isCurrent ? lastDay - now.getDate() + 1 : month > currentMonthParam() ? lastDay : 0;

  function startEdit(key: string, current: number | null) {
    setEditing(key);
    setValue(current ? toMoneyInput(current) : "");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const raw = value.trim();
    const amount = raw ? parseMoney(raw) : null;
    if (amount !== null && !(amount > 0)) return setError("Informe um valor válido, ou deixe em branco pra tirar o limite.");
    if (editing === "month" && amount === null) return setError("Informe o limite do mês.");
    setIsSaving(true);
    setError(null);
    try {
      if (editing === "month") {
        await apiRequest(`/budgets/current?month=${month}`, { method: "PUT", token, body: { capAmount: amount } });
      } else {
        await apiRequest(`/budgets/categories/${editing}?month=${month}`, { method: "PUT", token, body: { capAmount: amount } });
      }
      showToast(amount === null ? "Limite removido" : "Limite salvo");
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra salvar.");
    } finally {
      setIsSaving(false);
    }
  }

  const editForm = (label: string) => (
    <form className="ui-budget-edit" onSubmit={save}>
      <input
        aria-label={label}
        inputMode="decimal"
        placeholder="R$ limite"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoFocus
      />
      <button type="submit" className="btn btn-primary btn-sm" disabled={isSaving}>
        Salvar
      </button>
      <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(null)}>
        Cancelar
      </button>
    </form>
  );

  const withCap = (rows ?? []).filter((row) => row.capAmount !== null);
  const withoutCap = (rows ?? []).filter((row) => row.capAmount === null);

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack">
        <div className="ui-page-head">
          <div>
            <h1>Orçamento</h1>
            <p>Defina limites e acompanhe quanto ainda dá pra gastar em {monthLongName(month)}.</p>
          </div>
          <div className="ui-page-head-actions">
            <MonthPicker value={month} onChange={setMonth} />
            <button type="button" className="btn btn-primary btn-compact" onClick={() => startEdit("month", cap)}>
              <Icon name="plus" />
              {cap ? "Mudar orçamento" : "Definir orçamento"}
            </button>
          </div>
        </div>

        {error && <p className="form-error">{error}</p>}

        <section className="card ui-budget-hero" aria-label="Orçamento do mês">
          <div className="ui-budget-hero-main">
            <span className="ui-chip-icon">
              <Icon name="coin" />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <span className="ui-muted">Orçamento do mês</span>
              <p className="ui-budget-hero-value">
                {formatCurrency(spent)} {cap !== null && <small>de {formatCurrency(cap)}</small>}
              </p>
              {cap !== null ? (
                <>
                  <span className={`ui-bar ${tone(percent)}`}>
                    <i style={{ width: `${Math.min(100, percent)}%` }} />
                  </span>
                  <small className="ui-muted">{percent}% usado</small>
                </>
              ) : (
                <small className="ui-muted">Sem limite no mês. Defina um pra ver quanto ainda resta.</small>
              )}
              {editing === "month" && editForm("Limite do mês")}
            </div>
          </div>
          {cap !== null && (
            <div className={`ui-budget-left${cap - spent < 0 ? " is-bad" : ""}`}>
              <Icon name="coin" />
              <span>{cap - spent >= 0 ? "Restante do mês" : "Passou do limite"}</span>
              <strong>{formatCurrency(Math.abs(cap - spent))}</strong>
            </div>
          )}
        </section>

        <section className="ui-kpis" aria-label="Números do mês">
          <Kpi icon="upload" tone="good" label="Gasto no mês" value={formatCurrency(spent)} />
          <Kpi icon="target" label="Limite mensal" value={cap !== null ? formatCurrency(cap) : "—"} />
          <Kpi icon="chart" tone="violet" label="Utilização" value={cap ? `${percent}%` : "—"} />
          <Kpi icon="file" tone="warn" label="Dias restantes" value={`${daysLeft} ${daysLeft === 1 ? "dia" : "dias"}`} />
        </section>

        <h2 className="ui-section-title">Orçamento por categoria</h2>
        {rows !== null && rows.length === 0 && <p className="ui-muted">Nenhuma categoria ainda. Elas aparecem quando você lança gastos.</p>}
        <div className="ui-budget-cards">
          {withCap.map((row) => {
            const limit = Number(row.capAmount);
            const p = Math.round((row.spent / limit) * 100);
            return (
              <article key={row.categoryId} className={`card ui-budget-card ${tone(p)}`}>
                <div className="ui-budget-top">
                  <CategoryIcon categoryId={row.categoryId} name={row.categoryName} emoji={row.categoryEmoji} />
                  <strong>{row.categoryName}</strong>
                  <span className={`ui-delta ${p >= 100 ? "is-bad" : p >= 80 ? "is-flat" : "is-good"}`}>{p}%</span>
                </div>
                <p style={{ margin: 0 }}>
                  <b>{formatCurrency(row.spent)}</b> <small className="ui-muted">de {formatCurrency(limit)}</small>
                </p>
                <span className={`ui-bar ${tone(p)}`}>
                  <i style={{ width: `${Math.min(100, p)}%` }} />
                </span>
                {p >= 80 && (
                  <span className={`ui-budget-note${p >= 100 ? " is-bad" : ""}`}>
                    <Icon name="alert" />
                    {p >= 100 ? "Passou do limite" : "Perto do limite"}
                  </span>
                )}
                {editing === row.categoryId ? (
                  editForm(`Limite de ${row.categoryName}`)
                ) : (
                  <button type="button" className="link-button" onClick={() => startEdit(row.categoryId, limit)}>
                    Mudar limite
                  </button>
                )}
              </article>
            );
          })}
          {withoutCap.map((row) => (
            <article key={row.categoryId} className="card ui-budget-card is-empty">
              <div className="ui-budget-top">
                <CategoryIcon categoryId={row.categoryId} name={row.categoryName} emoji={row.categoryEmoji} />
                <strong>{row.categoryName}</strong>
              </div>
              <p style={{ margin: 0 }}>
                <b>{formatCurrency(row.spent)}</b> <small className="ui-muted">sem limite</small>
              </p>
              {editing === row.categoryId ? (
                editForm(`Limite de ${row.categoryName}`)
              ) : (
                <button type="button" className="link-button" onClick={() => startEdit(row.categoryId, null)}>
                  + Definir limite
                </button>
              )}
            </article>
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
