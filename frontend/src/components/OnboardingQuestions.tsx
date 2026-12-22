import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "./ToastProvider";
import { Icon, type IconName } from "./Icon";
import { isWelcomeTourOpen, isWelcomeTourPending, subscribeWelcomeTour } from "../utils/welcomeTour";
import {
  MODULE_INFO,
  MODULE_KEYS,
  onboardingReopenCount,
  setOnboardingOpen,
  subscribeOnboarding,
  type Goal,
  type ModuleKey,
  type Preferences,
  type Usage,
} from "../utils/preferences";

const USAGES: { value: Usage; label: string; icon: IconName }[] = [
  { value: "solo", label: "Sozinho", icon: "user" },
  { value: "couple", label: "Com meu par", icon: "heart" },
  { value: "friends", label: "Com amigos", icon: "users" },
];

const GOALS: { value: Goal; label: string; icon: IconName }[] = [
  { value: "spending", label: "Controlar gastos", icon: "chart" },
  { value: "split", label: "Dividir contas", icon: "receipt" },
  { value: "debts", label: "Sair das dívidas", icon: "coin" },
  { value: "saving", label: "Juntar dinheiro", icon: "target" },
];

const MODULE_ICON: Record<ModuleKey, IconName> = {
  cards: "card",
  payables: "repeat",
  debts: "receipt",
  loans: "coin",
  goals: "target",
  investments: "trend",
  shopping: "cart",
  reports: "chart",
  sheet: "file",
};

// O primeiro passo que faz sentido pro que a pessoa quer resolver, do mais
// específico pro mais geral.
function firstStep(goals: Goal[]): { label: string; to: string } {
  if (goals.includes("debts")) return { label: "Cadastrar uma dívida", to: "/a-pagar?aba=dividas" };
  if (goals.includes("saving")) return { label: "Criar minha primeira meta", to: "/goals" };
  if (goals.includes("split")) return { label: "Lançar um gasto dividido", to: "/transactions/new?dividir=1" };
  return { label: "Lançar meu primeiro gasto", to: "/transactions/new" };
}

// Mesmas rotas em que a apresentação não aparece, mais a de criar grupo.
const HIDDEN_ON = ["/login", "/register", "/privacidade", "/termos", "/r/", "/invite/", "/group-setup"];

// Conta de demonstração (seed local): não pergunta o nome.
const isDemoEmail = (email: string | undefined) => !!email && /@par\.local$/i.test(email);

// Pergunta inicial, em passos curtos (no primeiro acesso começa por "como
// gostaria de ser chamado?"), que monta o app do jeito da pessoa:
// com quem ela usa e o que quer resolver. O servidor transforma a resposta
// nas funções ligadas (Preferences.modules). Aparece pra quem nunca
// respondeu, só depois da apresentação de boas-vindas (nunca as duas
// juntas), e de novo pelo "Refazer as perguntas" da tela Conta e grupo.
export function OnboardingQuestions() {
  const { user, token, setPreferences, refreshUser } = useAuth();
  const { showToast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const tourOpen = useSyncExternalStore(subscribeWelcomeTour, () => !!user && isWelcomeTourOpen(user.id));
  const reopened = useSyncExternalStore(subscribeOnboarding, onboardingReopenCount);
  // Fechou (respondeu ou pulou) nesta sessão: não volta enquanto o perfil
  // não chega com a resposta. Guarda o "Refazer" que fechou, pra abrir de
  // novo no próximo.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  // Passo 0 = o nome. Só no primeiro acesso (não no "Refazer") e fora da
  // conta de demonstração.
  const askName = reopened === 0 && !isDemoEmail(user?.email);
  const [step, setStep] = useState<0 | 1 | 2>(askName ? 0 : 1);
  const [name, setName] = useState(user?.displayName ?? "");
  const nameRef = useRef<HTMLInputElement>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  // Respondeu: antes de fechar, mostra o que ficou ligado e por onde começar.
  const [result, setResult] = useState<Preferences | null>(null);
  const firstChoiceRef = useRef<HTMLButtonElement>(null);

  const hiddenHere = HIDDEN_ON.some((prefix) => location.pathname.startsWith(prefix));
  const tourFirst = !!user && (tourOpen || isWelcomeTourPending(user));
  const wanted = reopened > 0 ? closedAt !== reopened : user?.preferences == null && closedAt === null;
  const open = !!user && !hiddenHere && !tourFirst && (wanted || result !== null);

  // Este componente já está montado antes do login: o nome só chega depois.
  useEffect(() => {
    if (user?.displayName) setName(user.displayName);
    // Só quando a pessoa entra, pra não apagar o que ela está digitando.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Reaberto pelo "Refazer": começa do passo 1 com o que a pessoa já tinha.
  useEffect(() => {
    if (reopened === 0) return;
    setStep(1);
    setUsage(user?.preferences?.usage ?? null);
    setGoals(user?.preferences?.goals ?? []);
    // Só quando pedem pra reabrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reopened]);

  useEffect(() => {
    if (!open) return;
    if (step === 0) nameRef.current?.focus();
    else firstChoiceRef.current?.focus();
  }, [open, step]);

  useEffect(() => {
    setOnboardingOpen(open);
    return () => setOnboardingOpen(false);
  }, [open]);

  if (!open) return null;

  async function save(body: { usage: Usage | null; goals: Goal[] }, showResult = false) {
    setIsSaving(true);
    try {
      const preferences = await apiRequest<Preferences>("/me/preferences", { method: "PUT", token, body });
      if (showResult) setResult(preferences);
      setPreferences(preferences);
      setClosedAt(reopened);
    } catch {
      showToast("Não deu pra salvar agora. Tente de novo.", { variant: "error" });
    } finally {
      setIsSaving(false);
    }
  }

  function toggleGoal(goal: Goal) {
    setGoals((current) => (current.includes(goal) ? current.filter((g) => g !== goal) : [...current, goal]));
  }

  const skip = () => void save({ usage: null, goals: [] });

  async function saveName() {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (trimmed === user?.displayName) {
      setStep(1);
      return;
    }
    setIsSaving(true);
    try {
      await apiRequest("/me", { method: "PATCH", token, body: { displayName: trimmed } });
      await refreshUser();
      setStep(1);
    } catch {
      showToast("Não deu pra salvar o nome. Tente de novo.", { variant: "error" });
    } finally {
      setIsSaving(false);
    }
  }

  if (result) {
    const start = firstStep(result.goals);
    return (
      <div className="modal-backdrop welcome-tour-backdrop">
        <div className="modal-panel welcome-tour onboarding" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
          <h2 id="onboarding-title">Pronto, seu PAR. ficou assim</h2>
          <p className="welcome-tour-text">Ligamos só o que você precisa. Dá pra mudar depois em Conta e grupo.</p>
          <ul className="onboarding-tools">
            {MODULE_KEYS.filter((key) => result.modules[key]).map((key) => (
              <li key={key}>
                <span className="onboarding-choice-icon" aria-hidden="true">
                  <Icon name={MODULE_ICON[key]} />
                </span>
                <span>
                  <strong>{MODULE_INFO[key].label}</strong>
                  <small>{MODULE_INFO[key].hint}</small>
                </span>
              </li>
            ))}
          </ul>
          <div className="onboarding-start">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setResult(null);
                navigate(start.to);
              }}
            >
              {start.label}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setResult(null)}>
              Ir pro Painel
            </button>
          </div>
        </div>
      </div>
    );
  }

  const totalSteps = askName ? 3 : 2;
  const stepNumber = askName ? step + 1 : step;

  return (
    <div className="modal-backdrop welcome-tour-backdrop">
      <div className="modal-panel welcome-tour onboarding" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
        <button type="button" className="welcome-tour-skip link-button" onClick={skip} disabled={isSaving}>
          Pular
        </button>
        <p className="welcome-tour-step">
          {stepNumber} de {totalSteps}
        </p>
        {step === 0 ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveName();
            }}
          >
            <h2 id="onboarding-title">Bem-vindo ao Par!</h2>
            <p className="welcome-tour-text">Como você gostaria de ser chamado?</p>
            <div className="field">
              <label htmlFor="onboarding-name">Seu nome</label>
              <input
                id="onboarding-name"
                ref={nameRef}
                value={name}
                maxLength={60}
                autoComplete="given-name"
                onChange={(event) => setName(event.target.value)}
                placeholder="Ex.: Gui"
              />
            </div>
            <div className="modal-actions">
              <button type="submit" className="btn btn-primary" disabled={isSaving || !name.trim()}>
                {isSaving ? "Salvando..." : "Continuar"}
              </button>
            </div>
          </form>
        ) : step === 1 ? (
          <>
            <h2 id="onboarding-title">Você vai usar com quem?</h2>
            <div className="onboarding-choices" role="group" aria-labelledby="onboarding-title">
              {USAGES.map((option, index) => (
                <button
                  key={option.value}
                  ref={index === 0 ? firstChoiceRef : undefined}
                  type="button"
                  className={`onboarding-choice${usage === option.value ? " is-selected" : ""}`}
                  aria-pressed={usage === option.value}
                  onClick={() => setUsage(option.value)}
                >
                  <span className="onboarding-choice-icon" aria-hidden="true">
                    <Icon name={option.icon} />
                  </span>
                  {option.label}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" disabled={!usage} onClick={() => setStep(2)}>
                Continuar
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="onboarding-title">O que você quer resolver?</h2>
            <p className="welcome-tour-text">Pode marcar mais de um.</p>
            <div className="onboarding-choices is-grid" role="group" aria-labelledby="onboarding-title">
              {GOALS.map((option, index) => (
                <button
                  key={option.value}
                  ref={index === 0 ? firstChoiceRef : undefined}
                  type="button"
                  className={`onboarding-choice${goals.includes(option.value) ? " is-selected" : ""}`}
                  aria-pressed={goals.includes(option.value)}
                  onClick={() => toggleGoal(option.value)}
                >
                  <span className="onboarding-choice-icon" aria-hidden="true">
                    <Icon name={option.icon} />
                  </span>
                  {option.label}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-outline" onClick={() => setStep(1)} disabled={isSaving}>
                Voltar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={isSaving}
                onClick={() => void save({ usage, goals: GOALS.map((g) => g.value).filter((g) => goals.includes(g)) }, true)}
              >
                {isSaving ? "Salvando..." : "Pronto"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
