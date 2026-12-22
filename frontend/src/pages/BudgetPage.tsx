// ============================================================================
// ORÇAMENTO: quanto ainda dá pra gastar no mês e em cada categoria
// ============================================================================
// No topo, o que resta do limite do mês. Embaixo, uma lista só: primeiro as
// categorias com limite (a mais apertada em cima), depois as que tiveram gasto;
// o resto fica atrás de "Mostrar outras". Tocar na linha muda o limite dela.
// Dados: /budgets/current e /budgets/categories.
// ============================================================================
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ArcHero } from "../components/ArcHero";
import { CategoryIcon } from "../components/CategoryIcon";
import { Icon } from "../components/Icon";
import { MonthPicker } from "../components/MonthPicker";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/ToastProvider";
import { useIsDesktop } from "../hooks/useIsDesktop";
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

// Passou só acima de 100%: gastar exatamente o limite ainda está dentro.
const tone = (percent: number) => (percent > 100 ? "is-bad" : percent >= 80 ? "is-warn" : "");
const usedOf = (row: CategoryBudgetRow) => (row.spent / Number(row.capAmount)) * 100;

export function BudgetPage() {
  const { token } = useAuth();
  const { showToast } = useToast();
  const isDesktop = useIsDesktop();
  const [month, setMonth] = useState(currentMonthParam);
  const [budget, setBudget] = useState<BudgetResponse | null>(null);
  const [rows, setRows] = useState<CategoryBudgetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false);

  // O mês na tela agora: a resposta atrasada de outro mês é jogada fora.
  const shownMonth = useRef(month);
  shownMonth.current = month;

  async function load() {
    const asked = month;
    try {
      const [current, categories] = await Promise.all([
        apiRequest<BudgetResponse>(`/budgets/current?month=${asked}`, { token }),
        apiRequest<CategoryBudgetRow[]>(`/budgets/categories?month=${asked}`, { token }),
      ]);
      if (shownMonth.current !== asked) return;
      setBudget(current);
      setRows(categories);
      setError(null);
    } catch (err) {
      if (shownMonth.current === asked) setError(err instanceof ApiError ? err.message : "Não deu pra carregar o orçamento.");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, month]);

  const cap = budget?.budget ? Number(budget.budget.capAmount) : null;
  const spent = budget?.spent ?? 0;
  const left = cap !== null ? cap - spent : 0;
  const [year, monthNum] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNum, 0).getDate();
  const now = new Date();
  const daysLeft = month === currentMonthParam() ? lastDay - now.getDate() + 1 : month > currentMonthParam() ? lastDay : 0;

  function startEdit(key: string, current: number | null) {
    setFormError(null);
    setEditing(key);
    setValue(current ? toMoneyInput(current) : "");
  }

  async function save(amount: number | null) {
    if (!editing) return;
    if (amount !== null && !(amount > 0)) return setFormError("Informe um valor maior que zero.");
    setIsSaving(true);
    setFormError(null);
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
      setFormError(err instanceof ApiError ? err.message : "Não deu pra salvar.");
    } finally {
      setIsSaving(false);
    }
  }

  const withCap = (rows ?? []).filter((row) => row.capAmount !== null).sort((a, b) => usedOf(b) - usedOf(a));
  const withoutCap = (rows ?? []).filter((row) => row.capAmount === null).sort((a, b) => b.spent - a.spent);
  const spentOnly = withoutCap.filter((row) => row.spent > 0);
  const others = withoutCap.filter((row) => row.spent <= 0);
  const editingRow = rows?.find((row) => row.categoryId === editing) ?? null;
  const monthName = monthLongName(month).toLowerCase();
  const picker = <MonthPicker value={month} onChange={setMonth} />;

  const hero = (
    <ArcHero
      title={cap === null ? "Gastos da Nossa Conta" : left < 0 ? "Passou do limite" : "Ainda dá pra gastar"}
      value={cap === null ? spent : Math.abs(left)}
      note={cap === null ? "Sem limite neste mês" : `${Math.round((spent / cap) * 100)}% de ${formatCurrency(cap)}`}
      share={cap ? spent / cap : 0}
      figures={
        cap === null
          ? []
          : [
              // O limite do mês só conta o que sai da conta conjunta.
              { label: "Gastos da Nossa Conta", value: spent },
              ...(left > 0 && daysLeft > 0 ? [{ label: `Por dia, em ${daysLeft} ${daysLeft === 1 ? "dia" : "dias"}`, value: left / daysLeft }] : []),
            ]
      }
      top={picker}
    >
      {budget && (
        <button type="button" className="arc-hero-pill" onClick={() => startEdit("month", cap)}>
          <Icon name="target" />
          <span>
            <b>{cap === null ? "Definir o limite do mês" : "Mudar o limite do mês"}</b>
          </span>
          <Icon name="chevron" className="icon is-right" />
        </button>
      )}
    </ArcHero>
  );

  function renderRow(row: CategoryBudgetRow) {
    const limit = row.capAmount === null ? null : Number(row.capAmount);
    const used = limit === null ? 0 : usedOf(row);
    return (
      <li key={row.categoryId}>
        <button type="button" className="ui-row" onClick={() => startEdit(row.categoryId, limit)}>
          <CategoryIcon categoryId={row.categoryId} name={row.categoryName} emoji={row.categoryEmoji} />
          {limit === null ? (
            <>
              <span className="ui-row-text">
                <strong>{row.categoryName}</strong>
                <small>Sem limite</small>
              </span>
              {row.spent > 0 && <b>{formatCurrency(row.spent)}</b>}
            </>
          ) : (
            <span className="uso-cartao">
              <span className="uso-cartao-top">
                <strong>{row.categoryName}</strong>
                <b className={tone(used)}>{Math.round(used)}%</b>
              </span>
              <span className={`uso-cartao-bar ${tone(used)}`} aria-hidden="true">
                <i style={{ width: `${Math.min(100, used)}%` }} />
              </span>
              <small>
                {row.spent > limit
                  ? `Passou ${formatCurrency(row.spent - limit)} do limite de ${formatCurrency(limit)}`
                  : `Restam ${formatCurrency(limit - row.spent)} de ${formatCurrency(limit)}`}
              </small>
            </span>
          )}
        </button>
      </li>
    );
  }

  const list = (
    <section className="ui-sec" aria-label="Por categoria">
      <div className="ui-sec-head">
        <h2>Por categoria</h2>
      </div>
      <div className="card">
        {rows === null && !error && <p className="ui-muted">Carregando…</p>}
        {rows?.length === 0 && <p className="ui-muted">Nenhuma categoria ainda. Elas aparecem quando você lança gastos.</p>}
        <ul className="ui-rows orcamento-lista">
          {[...withCap, ...spentOnly, ...(showOthers ? others : [])].map(renderRow)}
        </ul>
        {others.length > 0 && (
          <button type="button" className="ui-more" onClick={() => setShowOthers((open) => !open)}>
            {showOthers ? "Esconder as sem gasto" : `Mostrar outras (${others.length})`}
          </button>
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
        <div className="page-stack ui-stack tela-pc">
          <header className="painel-pc-head">
            <h1>Orçamento</h1>
            <div>{picker}</div>
          </header>
          {hero}
          {alert}
          {list}
        </div>
      ) : (
        <div className="page-stack ui-stack">
          {hero}
          {alert}
          {list}
        </div>
      )}

      {editing && (
        <Sheet onClose={() => setEditing(null)} labelledBy="limite-titulo">
          <form
            className="ui-detail"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void save(parseMoney(value));
            }}
          >
            <h2 id="limite-titulo">{editingRow ? editingRow.categoryName : "Limite do mês"}</h2>
            {editingRow && editingRow.spent > 0 && (
              <p className="ui-muted">
                {formatCurrency(editingRow.spent)} em {monthName}
              </p>
            )}
            <div className="field">
              <label htmlFor="limite-valor">Limite por mês (R$)</label>
              <input id="limite-valor" inputMode="decimal" placeholder="0,00" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
            </div>
            {formError && (
              <p className="alert" role="alert">
                {formError}
              </p>
            )}
            <button type="submit" className="btn btn-primary" disabled={isSaving}>
              {isSaving ? "Salvando..." : "Salvar limite"}
            </button>
            {editingRow && editingRow.capAmount !== null && (
              <button type="button" className="link-button danger-text" disabled={isSaving} onClick={() => void save(null)}>
                Tirar o limite
              </button>
            )}
          </form>
        </Sheet>
      )}
    </AppLayout>
  );
}
