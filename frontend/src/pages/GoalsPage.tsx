// ============================================================================
// METAS: quanto já foi guardado e quanto falta
// ============================================================================
// No topo, a soma das metas abertas. Embaixo, uma linha por meta; tocar abre a
// folha com Guardar, submetas, histórico e o resto das opções. As concluídas
// ficam recolhidas no fim. O Par mostra essas mesmas metas (ParGoals.tsx).
// ============================================================================
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { NewGoalModal } from "../components/NewGoalModal";
import { EditGoalSheet } from "../components/EditGoalSheet";
import { GoalMoneySheet, type GoalForMoney } from "../components/GoalMoneySheet";
import { useToast } from "../components/ToastProvider";
import { AppLayout } from "../layouts/AppLayout";
import { Icon } from "../components/Icon";
import { formatCurrency, parseLocalDate } from "../utils/format";
import { goalForMoney, minimumMonthlySaving } from "../utils/goals";
import { useConfirm } from "../components/ConfirmDialog";
import { cancelDeferred, isDeferredPending, scheduleDeferred } from "../utils/deferredDelete";
import { whenWritesSettled } from "../utils/pendingWrites";
import { parseMoney, toMoneyInput } from "../utils/money";
import { useModules } from "../hooks/useModules";
import { EmptyState } from "../components/EmptyState";
import { ArcHero } from "../components/ArcHero";
import { Sheet } from "../components/Sheet";
import { useIsDesktop } from "../hooks/useIsDesktop";

interface GoalItemRow {
  id: string;
  name: string;
  targetAmount: string;
  currentAmount: string;
  isDone: boolean;
}

interface GoalRow {
  id: string;
  name: string;
  emoji: string | null;
  photoDataUrl: string | null;
  targetAmount: string;
  currentAmount: string;
  deadline: string | null;
  achievedAt: string | null;
  items?: GoalItemRow[];
}

interface ContributionRow {
  id: string;
  userId: string;
  amount: string;
  itemName: string | null;
  accountId: string | null;
  createdAt: number;
}

interface MemberRow {
  id: string;
  displayName: string;
}

export function GoalsPage() {
  const { user, token } = useAuth();
  const moduleOn = useModules();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [goals, setGoals] = useState<GoalRow[] | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  // Guardar / Retirar
  const [moving, setMoving] = useState<{ goal: GoalForMoney; direction: "deposit" | "withdraw" } | null>(null);
  // Submetas: nova (por meta) e edição de preço
  const [newItemFor, setNewItemFor] = useState<string | null>(null);
  const [newItemName, setNewItemName] = useState("");
  const [newItemPrice, setNewItemPrice] = useState("");
  const [editingItem, setEditingItem] = useState<{ goalId: string; itemId: string } | null>(null);
  const [editPrice, setEditPrice] = useState("");
  const [busy, setBusy] = useState(false);
  // Histórico aberto
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<ContributionRow[] | null>(null);
  const [editingContribution, setEditingContribution] = useState<{ id: string; value: string } | null>(null);
  const [editingGoal, setEditingGoal] = useState<GoalRow | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const isDesktop = useIsDesktop();

  async function loadGoals() {
    await whenWritesSettled();
    const result = await apiRequest<GoalRow[]>("/goals", { token });
    setGoals(result.filter((goal) => !isDeferredPending(`goal:${goal.id}`)));
  }

  useEffect(() => {
    void loadGoals();
    apiRequest<{ members: MemberRow[] }>("/groups/me", { token })
      .then((res) => setMembers(res.members))
      .catch(() => setMembers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  function replaceGoal(updated: GoalRow) {
    setGoals((current) => current?.map((goal) => (goal.id === updated.id ? updated : goal)) ?? current);
  }

  async function addItem(event: FormEvent, goal: GoalRow) {
    event.preventDefault();
    const price = parseMoney(newItemPrice);
    if (!newItemName.trim() || !(price > 0)) {
      setError("Dê um nome e um preço pra submeta.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<GoalRow>(`/goals/${goal.id}/items`, {
        method: "POST",
        token,
        body: { name: newItemName.trim(), targetAmount: price },
      });
      replaceGoal(updated);
      setNewItemFor(null);
      setNewItemName("");
      setNewItemPrice("");
      showToast(`${newItemName.trim()} adicionada`, { description: `A meta agora é ${formatCurrency(Number(updated.targetAmount))}` });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível adicionar a submeta");
    } finally {
      setBusy(false);
    }
  }

  async function savePrice(event: FormEvent, goal: GoalRow, item: GoalItemRow) {
    event.preventDefault();
    const price = parseMoney(editPrice);
    if (!(price > 0)) {
      setError("O preço precisa ser maior que zero.");
      return;
    }
    setBusy(true);
    try {
      replaceGoal(await apiRequest<GoalRow>(`/goals/${goal.id}/items/${item.id}`, { method: "PATCH", token, body: { targetAmount: price } }));
      setEditingItem(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível mudar o preço");
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(goal: GoalRow, item: GoalItemRow) {
    const hasMoney = Number(item.currentAmount) > 0;
    const confirmed = await confirm({
      title: `Tirar “${item.name}” da meta?`,
      body: hasMoney
        ? `O que estava guardado nela (${formatCurrency(Number(item.currentAmount))}) passa pra outra submeta. Nada sai da meta.`
        : "O alvo da meta diminui no preço dela.",
      confirmLabel: "Tirar submeta",
    });
    if (!confirmed) return;
    try {
      replaceGoal(await apiRequest<GoalRow>(`/goals/${goal.id}/items/${item.id}`, { method: "DELETE", token }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível tirar a submeta");
    }
  }

  async function toggleHistory(goal: GoalRow) {
    if (historyFor === goal.id) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(goal.id);
    setHistory(null);
    try {
      setHistory(await apiRequest<ContributionRow[]>(`/goals/${goal.id}/contributions`, { token }));
    } catch {
      setHistory([]);
    }
  }

  async function reloadHistory(goalId: string) {
    try {
      setHistory(await apiRequest<ContributionRow[]>(`/goals/${goalId}/contributions`, { token }));
    } catch {
      setHistory([]);
    }
  }

  // Corrigir o valor de um guardar/retirar: a meta e a transferência no extrato mudam junto.
  async function saveContribution(event: FormEvent, goal: GoalRow, row: ContributionRow) {
    event.preventDefault();
    if (!editingContribution) return;
    const value = parseMoney(editingContribution.value);
    if (!(value > 0)) {
      setError("Informe um valor maior que zero (ou apague o registro).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      replaceGoal(await apiRequest<GoalRow>(`/goals/${goal.id}/contributions/${row.id}`, { method: "PATCH", token, body: { amount: value } }));
      setEditingContribution(null);
      showToast("Valor corrigido");
      await reloadHistory(goal.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível corrigir o valor");
    } finally {
      setBusy(false);
    }
  }

  async function deleteContribution(goal: GoalRow, row: ContributionRow) {
    const amount = Number(row.amount);
    const confirmed = await confirm({
      title: `Apagar esse ${amount >= 0 ? "guardar" : "retirar"} de ${formatCurrency(Math.abs(amount))}?`,
      body: row.accountId
        ? "A meta recalcula e a transferência some do extrato (o saldo da conta volta)."
        : "A meta recalcula sem esse valor.",
      confirmLabel: "Apagar",
    });
    if (!confirmed) return;
    setError(null);
    try {
      replaceGoal(await apiRequest<GoalRow>(`/goals/${goal.id}/contributions/${row.id}`, { method: "DELETE", token }));
      showToast("Registro apagado");
      await reloadHistory(goal.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível apagar o registro");
    }
  }

  const memberName = (id: string) => (id === user?.id ? "Você" : members.find((m) => m.id === id)?.displayName ?? "Alguém");

  // Apagar com Desfazer (utils/deferredDelete.ts): o card sai da lista na hora,
  // e o DELETE vai depois que o tempo de desfazer acaba.
  async function handleDelete(goal: GoalRow) {
    const confirmed = await confirm({
      title: `Excluir a meta “${goal.name}”?`,
      body: "O que saiu da conta pra ela volta pra conta. Você ainda vai poder desfazer por alguns segundos.",
      confirmLabel: "Excluir meta",
    });
    if (!confirmed) return;

    setError(null);
    const before = goals;
    const key = `goal:${goal.id}`;
    setGoals((current) => current?.filter((row) => row.id !== goal.id) ?? current);
    scheduleDeferred(key, async () => {
      try {
        await apiRequest(`/goals/${goal.id}`, { method: "DELETE", token });
        await loadGoals();
      } catch (err) {
        setGoals(before);
        setError(err instanceof ApiError ? err.message : "Não foi possível remover a meta");
      }
    });
    showToast(`Meta “${goal.name}” excluída`, {
      actionLabel: "Desfazer",
      onAction: () => {
        if (cancelDeferred(key)) setGoals(before);
      },
    });
  }

  function renderItems(goal: GoalRow) {
    const items = goal.items ?? [];
    return (
      <>
        {items.length > 0 && (
          <ul className="goal-items">
            {items.map((item) => {
              const percent = Math.min(100, (Number(item.currentAmount) / Number(item.targetAmount)) * 100);
              const isEditing = editingItem?.goalId === goal.id && editingItem.itemId === item.id;
              return (
                <li key={item.id} className="goal-item">
                  <div className="goal-item-top">
                    <span className="goal-item-name">
                      {item.name}
                      {item.isDone && <span className="goal-item-done">Comprada</span>}
                    </span>
                    {isEditing ? (
                      <form className="goal-item-price-form" onSubmit={(e) => void savePrice(e, goal, item)}>
                        <input
                          aria-label={`Novo preço de ${item.name}`}
                          inputMode="decimal"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                          autoFocus
                        />
                        <button type="submit" className="btn-icon" title="Salvar" disabled={busy}>
                          ✓
                        </button>
                        <button type="button" className="btn-icon" title="Cancelar" onClick={() => setEditingItem(null)}>
                          ×
                        </button>
                      </form>
                    ) : (
                      <span className="goal-item-amount">
                        {formatCurrency(Number(item.currentAmount))} <span>de {formatCurrency(Number(item.targetAmount))}</span>
                      </span>
                    )}
                  </div>
                  <div className="progress-track goal-item-track">
                    <div className="progress-fill" style={{ width: `${percent}%` }} />
                  </div>
                  {!isEditing && (
                    <div className="goal-item-actions">
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setEditingItem({ goalId: goal.id, itemId: item.id });
                          setEditPrice(toMoneyInput(Number(item.targetAmount)));
                        }}
                      >
                        Mudar preço
                      </button>
                      <button type="button" className="link-button" onClick={() => void removeItem(goal, item)}>
                        Tirar
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {newItemFor === goal.id ? (
          <form className="goal-item-new" onSubmit={(e) => void addItem(e, goal)}>
            <input
              aria-label="Nome da submeta"
              placeholder="Ex.: Placa de vídeo"
              value={newItemName}
              maxLength={60}
              onChange={(e) => setNewItemName(e.target.value)}
              autoFocus
            />
            <input
              aria-label="Preço"
              placeholder="R$ 3.200"
              inputMode="decimal"
              value={newItemPrice}
              onChange={(e) => setNewItemPrice(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Adicionar
            </button>
            <button type="button" className="link-button" onClick={() => setNewItemFor(null)}>
              Cancelar
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="link-button goal-item-add"
            onClick={() => {
              setNewItemFor(goal.id);
              setNewItemName("");
              setNewItemPrice("");
            }}
          >
            {items.length === 0 ? "Dividir em partes" : "Adicionar parte"}
          </button>
        )}
      </>
    );
  }

  // Fecha tudo o que estava aberto dentro da folha junto com ela.
  function closeGoal() {
    setOpenId(null);
    setHistoryFor(null);
    setNewItemFor(null);
    setEditingItem(null);
    setEditingContribution(null);
    setError(null);
  }

  const openGoals = (goals ?? []).filter((goal) => !goal.achievedAt);
  const doneGoals = (goals ?? []).filter((goal) => goal.achievedAt);
  const active = goals?.find((goal) => goal.id === openId) ?? null;
  const progressOf = (goal: GoalRow) => {
    const current = Number(goal.currentAmount);
    const target = Number(goal.targetAmount);
    // Pra baixo: 99,6% ainda não é 100%.
    const percent = target > 0 ? Math.min(100, Math.floor((current / target) * 100)) : 0;
    const monthly = goal.achievedAt ? null : minimumMonthlySaving(target, current, goal.deadline);
    // Com prazo, sem terminar e sem mínimo por mês: o prazo já passou.
    const isOverdue = !goal.achievedAt && goal.deadline !== null && monthly === null && current < target;
    return { current, target, percent, monthly, isOverdue, missing: Math.max(0, target - current) };
  };
  const deadlineText = (goal: GoalRow) =>
    goal.deadline && parseLocalDate(goal.deadline).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

  const saved = openGoals.reduce((sum, goal) => sum + progressOf(goal).current, 0);
  const target = openGoals.reduce((sum, goal) => sum + progressOf(goal).target, 0);
  const missing = openGoals.reduce((sum, goal) => sum + progressOf(goal).missing, 0);
  const perMonth = openGoals.reduce((sum, goal) => sum + (progressOf(goal).monthly?.perMonth ?? 0), 0);

  const hero = openGoals.length > 0 && (
    <ArcHero
      title="Guardado nas metas"
      value={saved}
      note={`${target > 0 ? Math.floor((saved / target) * 100) : 0}% de ${formatCurrency(target)}`}
      share={target > 0 ? saved / target : 0}
      figures={[{ label: "Ainda falta", value: missing }, ...(perMonth > 0 ? [{ label: "Guardar por mês", value: perMonth }] : [])]}
    />
  );

  function renderGoal(goal: GoalRow) {
    const { current, target, percent, isOverdue, missing } = progressOf(goal);
    return (
      <li key={goal.id}>
        <button type="button" className="ui-row" onClick={() => setOpenId(goal.id)}>
          <span className={`ui-chip-icon meta-foto${goal.achievedAt ? " is-good" : ""}`}>
            {goal.photoDataUrl ? <img src={goal.photoDataUrl} alt="" /> : <Icon name={goal.achievedAt ? "check" : "target"} />}
          </span>
          {goal.achievedAt ? (
            <>
              <span className="ui-row-text">
                <strong>{goal.name}</strong>
                <small>Concluída</small>
              </span>
              <b>{formatCurrency(current)}</b>
            </>
          ) : (
            <span className="uso-cartao">
              <span className="uso-cartao-top">
                <strong>{goal.name}</strong>
                <b>{percent}%</b>
              </span>
              <span className="uso-cartao-bar" aria-hidden="true">
                <i style={{ width: `${percent}%` }} />
              </span>
              <small className={isOverdue ? "is-late" : undefined}>
                {isOverdue ? `O prazo passou, faltam ${formatCurrency(missing)}` : `${formatCurrency(current)} de ${formatCurrency(target)}`}
              </small>
            </span>
          )}
        </button>
      </li>
    );
  }

  const list = goals && goals.length > 0 && (
    <section className="ui-sec" aria-label="Suas metas">
      <div className="ui-sec-head">
        <h2>{openGoals.length > 0 ? "Em andamento" : "Metas"}</h2>
        <button type="button" onClick={() => setIsCreating(true)}>
          <Icon name="plus" /> Nova meta
        </button>
      </div>
      <div className="card">
        <ul className="ui-rows orcamento-lista">{[...openGoals, ...(showDone || openGoals.length === 0 ? doneGoals : [])].map(renderGoal)}</ul>
        {doneGoals.length > 0 && openGoals.length > 0 && (
          <button type="button" className="ui-more" onClick={() => setShowDone((open) => !open)}>
            {showDone ? "Esconder as concluídas" : `Ver concluídas (${doneGoals.length})`}
          </button>
        )}
      </div>
    </section>
  );

  function renderSheet(goal: GoalRow) {
    const { current, target, percent, monthly, missing } = progressOf(goal);
    const deadline = deadlineText(goal);
    return (
      <Sheet onClose={closeGoal} labelledBy="meta-titulo">
        <div className="ui-detail">
          <h2 id="meta-titulo">{goal.name}</h2>
          <strong className="ui-detail-value">{formatCurrency(current)}</strong>
          <p className="ui-muted">
            {goal.achievedAt
              ? "Meta concluída."
              : `${percent}% de ${formatCurrency(target)}. Faltam ${formatCurrency(missing)}${deadline ? `, até ${deadline}` : ""}.`}
          </p>
          {monthly && (
            <p>
              Guarde <strong>{formatCurrency(monthly.perMonth)} por mês</strong> pra chegar no prazo.
            </p>
          )}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              closeGoal();
              setMoving({ goal: goalForMoney(goal), direction: "deposit" });
            }}
          >
            Guardar
          </button>
          {renderItems(goal)}
          <div className="ui-actions">
            {current > 0 && (
              <button
                type="button"
                onClick={() => {
                  closeGoal();
                  setMoving({ goal: goalForMoney(goal), direction: "withdraw" });
                }}
              >
                <Icon name="upload" /> Retirar
              </button>
            )}
            <button type="button" onClick={() => void toggleHistory(goal)} aria-expanded={historyFor === goal.id}>
              <Icon name="file" /> Histórico
            </button>
            {historyFor === goal.id && (
              <ul className="goal-history">
          {history === null && <li className="field-hint">Carregando...</li>}
          {history?.length === 0 && <li className="field-hint">Nada guardado ainda.</li>}
          {history?.map((row) => {
            const amount = Number(row.amount);
            const isEditingRow = editingContribution?.id === row.id;
            return (
              <li key={row.id}>
                <span>
                  {memberName(row.userId)} {amount >= 0 ? "guardou" : "retirou"}
                  {row.itemName && <> · {row.itemName}</>}
                </span>
                {isEditingRow ? (
                  <form className="goal-item-price-form" onSubmit={(e) => void saveContribution(e, goal, row)}>
                    <input
                      aria-label="Valor certo"
                      inputMode="decimal"
                      value={editingContribution.value}
                      onChange={(e) => setEditingContribution({ id: row.id, value: e.target.value })}
                      autoFocus
                    />
                    <button type="submit" className="btn-icon" title="Salvar" disabled={busy}>
                      ✓
                    </button>
                    <button type="button" className="btn-icon" title="Cancelar" onClick={() => setEditingContribution(null)}>
                      ×
                    </button>
                  </form>
                ) : (
                  <span className={amount >= 0 ? "" : "goal-history-out"}>
                    {formatCurrency(Math.abs(amount))} ·{" "}
                    {new Date(row.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}
                    <button
                      type="button"
                      className="btn-icon"
                      title="Corrigir valor"
                      aria-label="Corrigir valor"
                      onClick={() =>
                        setEditingContribution({ id: row.id, value: toMoneyInput(Math.abs(amount)) })
                      }
                    >
                      <Icon name="pencil" />
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      title="Apagar do histórico"
                      aria-label="Apagar do histórico"
                      onClick={() => void deleteContribution(goal, row)}
                    >
                      <Icon name="trash" />
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
            )}
            <button
              type="button"
              onClick={() => {
                closeGoal();
                setEditingGoal(goal);
              }}
            >
              <Icon name="pencil" /> Editar meta
            </button>
            <button
              type="button"
              className="is-danger"
              onClick={() => {
                closeGoal();
                void handleDelete(goal);
              }}
            >
              <Icon name="trash" /> Excluir meta
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  const alert = error && !active && (
    <p className="alert" role="alert">
      {error}
    </p>
  );
  const empty = goals?.length === 0 && (
    <div className="card">
      <EmptyState
        art="target"
        action={
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setIsCreating(true)}>
            Criar meta
          </button>
        }
      >
        Junte dinheiro pra uma viagem, uma reserva ou o que quiser.
      </EmptyState>
    </div>
  );

  return (
    <AppLayout wide>
      {isDesktop ? (
        <div className="page-stack ui-stack tela-pc">
          <header className="painel-pc-head">
            <h1>Metas</h1>
          </header>
          {hero}
          {alert}
          {empty}
          {list}
        </div>
      ) : (
        <div className="page-stack ui-stack">
          {!hero && <h1 className="tela-titulo">Metas</h1>}
          {hero}
          {alert}
          {empty}
          {list}
        </div>
      )}
      {active && renderSheet(active)}

      {/* Cotações saíram do menu (não é o dinheiro do casal), mas a tela continua. */}
      {moduleOn("investments") && (
        <Link to="/investments" className="link goals-quotes-link">
          <Icon name="trend" /> Ver cotações do mercado
        </Link>
      )}

      {editingGoal && (
        <EditGoalSheet
          goal={editingGoal}
          onClose={() => setEditingGoal(null)}
          onSaved={(updated) => {
            replaceGoal(updated as GoalRow);
          }}
        />
      )}
      {isCreating && <NewGoalModal onClose={() => setIsCreating(false)} onCreated={loadGoals} />}
      {moving && (
        <GoalMoneySheet
          goal={moving.goal}
          direction={moving.direction}
          onClose={() => setMoving(null)}
          onDone={(updated) => replaceGoal(updated as GoalRow)}
        />
      )}
    </AppLayout>
  );
}
