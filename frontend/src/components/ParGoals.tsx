// Metas do casal no Par: criar ali mesmo, ver quanto falta e, ao tocar, quanto
// cada um já guardou, com o botão de guardar mais. São as mesmas metas da tela
// Metas (toda meta é do grupo); lá ficam submetas, retirar e histórico.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useModules } from "../hooks/useModules";
import { isDeferredPending } from "../utils/deferredDelete";
import { formatCurrency, parseLocalDate } from "../utils/format";
import { goalForMoney } from "../utils/goals";
import { whenWritesSettled } from "../utils/pendingWrites";
import { EmptyState } from "./EmptyState";
import { GoalMoneySheet } from "./GoalMoneySheet";
import { Icon } from "./Icon";
import { NewGoalModal } from "./NewGoalModal";
import { Sheet } from "./Sheet";

interface Goal {
  id: string;
  name: string;
  currentAmount: string;
  targetAmount: string;
  deadline: string | null;
  achievedAt?: string | null;
  items?: { id: string; name: string; targetAmount: string; currentAmount: string }[];
}

interface Person {
  id: string;
  displayName: string;
  color: string;
}

const RING = 2 * Math.PI * 40;
const SHOWN = 2;

const progress = (goal: Goal) => {
  const current = Number(goal.currentAmount);
  const target = Number(goal.targetAmount);
  const share = target > 0 ? Math.max(0, Math.min(1, current / target)) : 0;
  // Pra baixo: 99,6% ainda não é 100%.
  return { current, target, share, percent: Math.floor(share * 100), missing: Math.max(0, target - current) };
};

export function ParGoals({ people, onMoved }: { people: Person[]; onMoved: () => void }) {
  const { token } = useAuth();
  const moduleOn = useModules();
  const isOn = moduleOn("goals");
  // null = ainda não respondeu (ou falhou): não dá pra dizer que não tem meta.
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [savingTo, setSavingTo] = useState<Goal | null>(null);

  async function load() {
    try {
      await whenWritesSettled();
      const rows = await apiRequest<Goal[]>("/goals", { token });
      setGoals(rows.filter((goal) => !goal.achievedAt && !isDeferredPending(`goal:${goal.id}`)));
    } catch {
      // Fica com o que já estava na tela.
    }
  }

  useEffect(() => {
    if (isOn) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, isOn]);

  if (!isOn || !goals) return null;
  const title = people.length > 2 ? "Metas do grupo" : people.length === 2 ? "Metas do casal" : "Metas";
  const open = goals.find((goal) => goal.id === openId) ?? null;

  return (
    <section className="ui-sec" aria-label={title}>
      <div className="ui-sec-head">
        <h2>{title}</h2>
        {goals.length > 0 && (
          <button type="button" onClick={() => setIsCreating(true)}>
            <Icon name="plus" /> Nova meta
          </button>
        )}
      </div>
      <div className="card">
        {goals.length === 0 ? (
          <EmptyState
            art="target"
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setIsCreating(true)}>
                Criar meta
              </button>
            }
          >
            Viagem, casa, reserva: criem uma meta e guardem juntos.
          </EmptyState>
        ) : (
          <div className="ui-rings">
            {goals.slice(0, SHOWN).map((goal, index) => {
              const { share, percent, missing } = progress(goal);
              return (
                <button key={goal.id} type="button" className="ui-ring" onClick={() => setOpenId(goal.id)}>
                  <span className="ui-ring-art" style={{ color: index === 0 ? "var(--person-1)" : "var(--person-2)" }}>
                    <svg viewBox="0 0 92 92" aria-hidden="true">
                      <circle cx="46" cy="46" r="40" className="is-track" />
                      {share > 0 && (
                        <circle cx="46" cy="46" r="40" strokeDasharray={`${share * RING} ${RING}`} transform="rotate(-90 46 46)" />
                      )}
                    </svg>
                    <Icon name="target" />
                  </span>
                  <strong>
                    {goal.name}, {percent}%
                  </strong>
                  <small>Faltam {formatCurrency(missing)}</small>
                </button>
              );
            })}
          </div>
        )}
        {goals.length > 0 && (
          <Link to="/goals" className="ui-more">
            {goals.length > SHOWN ? `Ver mais ${goals.length - SHOWN}` : "Ver em Metas"}
          </Link>
        )}
      </div>

      {open && (
        <GoalSheet
          goal={open}
          people={people}
          onClose={() => setOpenId(null)}
          onSave={() => {
            setOpenId(null);
            setSavingTo(open);
          }}
        />
      )}
      {savingTo && (
        <GoalMoneySheet
          goal={goalForMoney(savingTo)}
          direction="deposit"
          onClose={() => setSavingTo(null)}
          onDone={() => {
            void load();
            // Pode ter saído da conta conjunta: o saldo do topo muda.
            onMoved();
          }}
        />
      )}
      {isCreating && <NewGoalModal onClose={() => setIsCreating(false)} onCreated={() => void load()} />}
    </section>
  );
}

function GoalSheet({ goal, people, onClose, onSave }: { goal: Goal; people: Person[]; onClose: () => void; onSave: () => void }) {
  const { token } = useAuth();
  const [saved, setSaved] = useState<{ userId: string; amount: string }[] | null>(null);

  useEffect(() => {
    apiRequest<{ userId: string; amount: string }[]>(`/goals/${goal.id}/people`, { token })
      .then(setSaved)
      .catch(() => setSaved(null));
  }, [goal.id, token]);

  const { current, target, percent, missing } = progress(goal);
  const rows = people.map((person) => ({ ...person, total: Number(saved?.find((row) => row.userId === person.id)?.amount ?? 0) }));
  // Já estava guardado antes, ou é de quem saiu do grupo: não é de nenhum dos que aparecem.
  const other = Math.round((current - rows.reduce((sum, row) => sum + row.total, 0)) * 100) / 100;
  if (other > 0) rows.push({ id: "other", displayName: "Já tinha", color: "var(--color-text-muted)", total: other });
  const deadline = goal.deadline && parseLocalDate(goal.deadline).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

  return (
    <Sheet onClose={onClose} labelledBy="par-goal-title">
      <div className="ui-detail">
        <h2 id="par-goal-title">{goal.name}</h2>
        <strong className="ui-detail-value">{formatCurrency(current)}</strong>
        <p className="ui-muted">
          {percent}% de {formatCurrency(target)}. Faltam {formatCurrency(missing)}
          {deadline && `, até ${deadline}`}.
        </p>
        {saved && people.length > 1 && current > 0 && (
          <div className="ui-goal-people">
            <ul className="ui-payers" aria-label="Quanto cada um guardou">
              {rows.map((row) => (
                <li key={row.id}>
                  <small>
                    <i style={{ background: row.color }} />
                    {row.displayName}
                  </small>
                  <strong>{formatCurrency(row.total)}</strong>
                </li>
              ))}
            </ul>
            <div className="split-bar" aria-hidden="true">
              {rows
                .filter((row) => row.total > 0)
                .map((row) => (
                  <span key={row.id} style={{ flexGrow: row.total, background: row.color }} />
                ))}
            </div>
          </div>
        )}
        <button type="button" className="btn btn-primary" onClick={onSave}>
          Guardar
        </button>
        <Link to="/goals" className="ui-more">
          Editar, retirar e histórico
        </Link>
      </div>
    </Sheet>
  );
}
