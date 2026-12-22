import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { AppLayout } from "../layouts/AppLayout";
import { formatCurrency, monthLongName, monthYearLabel, parseLocalDate } from "../utils/format";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/ToastProvider";
import { BillsTabs } from "../components/BillsTabs";
import { Icon, type IconName } from "../components/Icon";
import { Sheet } from "../components/Sheet";
import { readCreditCardPreference, saveCreditCardPreference } from "../utils/creditCardPreference";
import { parseMoney } from "../utils/money";
import { CARD_COLOR_STYLES, CardColorPicker, guessColor, type CardColor } from "../components/CardTiles";

interface MemberRow {
  id: string;
  displayName: string;
}

interface StatementSummary {
  month: string;
  dueDate: string;
  total: string;
  isPaid: boolean;
  byPerson: { userId: string; total: string }[];
  // Quanto falta pagar e quanto já foi (opcionais: cache antigo não tem).
  remaining?: string;
  paid?: string;
}

interface CardRow {
  id: string;
  scope: "personal" | "joint";
  name: string;
  closingDay: number;
  dueDay: number;
  currentStatement: StatementSummary;
  limit: string | null;
  limitUsed: string | null;
  limitType: "normal" | "secured";
  securedFromAccount: boolean;
  limitReleases: LimitRelease[];
  color?: CardColor | null;
}

interface LimitRelease {
  month: string;
  dueDate: string;
  amount: string;
  availableAfter: string;
}

// O que a folha "Opções" do cartão está mostrando.
type OptionsView = "menu" | "details" | "limit" | "deposit" | "withdraw" | "secured";

const dayMonth = (iso: string) => parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

const COMMON_CARDS = ["Nubank", "Itaú", "Inter", "Bradesco", "Santander", "C6 Bank"];

// A fatura costuma fechar uns 7 dias antes de vencer. É só a sugestão que já
// vem preenchida; a pessoa confere e troca.
function usualClosingDay(dueDay: string): string {
  const due = Number(dueDay);
  if (!(due >= 1 && due <= 31)) return "";
  return String(due > 7 ? due - 7 : due + 23);
}

function freeLimit(card: CardRow): number {
  return card.limit === null ? 0 : Math.max(0, Number(card.limit) - Number(card.limitUsed ?? 0));
}

export function CardsPage() {
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const cacheKey = `cards:${user?.id ?? "anon"}`;

  const [cards, setCards] = useState<CardRow[] | null>(() => readCache(cacheKey));
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [closingDay, setClosingDay] = useState("28");
  const [dueDay, setDueDay] = useState("5");
  const [limit, setLimit] = useState("");
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  // Quem mexeu no fechamento manda: a sugestão para de trocar.
  const [closingTouched, setClosingTouched] = useState(false);
  // Limite garantido (dinheiro guardado no cartão) é raro: fica atrás de um toque.
  const [showSecured, setShowSecured] = useState(false);
  const [limitType, setLimitType] = useState<"normal" | "secured">("normal");
  // Cartão garantido: o dinheiro sai da conta hoje, ou já estava guardado
  // fora do app (poupança/caixinha) e o limite é um valor a mais.
  // Sem padrão de propósito: as duas situações são comuns e escolher errado
  // deixa o saldo da conta errado, então a pessoa responde.
  const [securedFromAccount, setSecuredFromAccount] = useState<boolean | null>(null);
  const [defaultCreditCardId, setDefaultCreditCardId] = useState(() => readCreditCardPreference(user?.id ?? ""));
  const [scope, setScope] = useState<"personal" | "joint">("joint");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // A folha de opções: um cartão por vez, e o que está aberto nela.
  const [options, setOptions] = useState<{ cardId: string; view: OptionsView } | null>(null);
  const [limitAdjustAmount, setLimitAdjustAmount] = useState("");

  async function loadCards() {
    try {
      const sameGroup = sameGroupGuard();
      const result = await apiRequest<CardRow[]>("/cards", { token });
      if (!sameGroup()) return;
      setCards(result);
      writeCache(cacheKey, result);
    } catch (err) {
      // Deixa `cards` como estava (do cache ou null) -- as seções de "vazio" abaixo
      // só aparecem quando `cards` não é null, então uma falha ao carregar nunca é
      // confundida com "confirmado: nenhum cartão".
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar os cartões");
    }
  }

  useEffect(() => {
    loadCards();
    apiRequest<{ members: MemberRow[] }>("/groups/me", { token })
      .then((res) => setMembers(res.members))
      .catch(() => undefined);
  }, [token]);

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsedClosing = Number(closingDay);
    const parsedDue = Number(dueDay);
    const parsedLimit = limit.trim() ? parseMoney(limit) : null;
    if (!name.trim() || !(parsedClosing >= 1 && parsedClosing <= 31) || !(parsedDue >= 1 && parsedDue <= 31)) {
      setError("Informe nome, dia de fechamento e dia de vencimento (1 a 31).");
      return;
    }
    if (parsedLimit !== null && !(parsedLimit > 0)) {
      setError("O limite, se preenchido, precisa ser maior que zero.");
      return;
    }
    if (limitType === "secured" && parsedLimit === null) {
      setError("Informe quanto você guardou no cartão: é esse valor que vira o limite.");
      return;
    }
    if (limitType === "secured" && securedFromAccount === null) {
      setError("Conte de onde veio o dinheiro do limite: da sua conta ou de outro lugar.");
      return;
    }

    setIsSubmitting(true);
    try {
      await apiRequest("/cards", {
        method: "POST",
        token,
        body: {
          name: name.trim(),
          closingDay: parsedClosing,
          dueDay: parsedDue,
          scope,
          limit: parsedLimit,
          limitType,
          securedFromAccount: limitType === "secured" ? securedFromAccount : undefined,
        },
      });
      setName("");
      setClosingDay("28");
      setClosingTouched(false);
      setShowSecured(false);
      setDueDay("5");
      setLimit("");
      setLimitType("normal");
      setSecuredFromAccount(null);
      setIsCreateOpen(false);
      showToast("Cartão criado");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar o cartão");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDeleteCard(cardId: string) {
    const confirmed = await confirm({
      title: "Excluir esse cartão?",
      body: "Isso também remove as compras e as faturas pagas geradas por ele.",
      confirmLabel: "Excluir cartão",
    });
    if (!confirmed) return;
    try {
      await apiRequest(`/cards/${cardId}`, { method: "DELETE", token });
      setOptions(null);
      showToast("Cartão excluído");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível remover o cartão");
    }
  }

  function toggleDefaultCreditCard(cardId: string) {
    setOptions(null);
    const next = defaultCreditCardId === cardId ? null : cardId;
    saveCreditCardPreference(user?.id ?? "", next);
    setDefaultCreditCardId(next);
    showToast(next ? "Compras no crédito vão pra esse cartão" : "Cartão padrão removido", next ? undefined : { variant: "info" });
  }

  async function handleSecuredSource(card: CardRow, fromAccount: boolean) {
    const confirmed = await confirm({
      title: fromAccount ? "Esse dinheiro saiu da sua conta?" : "Esse dinheiro já estava guardado?",
      body: fromAccount
        ? `A gente tira ${formatCurrency(Number(card.limit ?? 0))} da sua conta hoje, como guardado no cartão.`
        : "Os lançamentos de guardar e resgatar somem do extrato e o saldo da conta volta ao que era. O limite continua igual.",
      confirmLabel: fromAccount ? "Tirar da conta" : "Não mexer na conta",
    });
    if (!confirmed) return;
    try {
      await apiRequest(`/cards/${card.id}/secured-source`, { method: "PATCH", token, body: { fromAccount } });
      setOptions(null);
      showToast(fromAccount ? "Tirado da conta" : "Conta corrigida");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível atualizar o cartão");
    }
  }

  // Cartão criado no lugar errado (do grupo x pessoal): muda o dono, e o
  // dinheiro guardado num cartão garantido vai junto pra conta certa.
  async function handleScopeChange(card: CardRow) {
    const toPersonal = card.scope === "joint";
    const movesMoney = card.limitType === "secured" && card.securedFromAccount;
    const confirmed = await confirm({
      title: toPersonal ? "Passar esse cartão pra pessoal?" : "Passar esse cartão pro grupo?",
      body: toPersonal
        ? `Ele fica só seu.${movesMoney ? " O dinheiro guardado no limite sai da Nossa Conta e passa pra sua conta pessoal." : ""}`
        : `Todo mundo do grupo passa a ver e lançar nele.${movesMoney ? " O dinheiro guardado no limite sai da sua conta pessoal e passa pra Nossa Conta." : ""}`,
      confirmLabel: toPersonal ? "Passar pra pessoal" : "Passar pro grupo",
      tone: "primary",
    });
    if (!confirmed) return;
    try {
      await apiRequest(`/cards/${card.id}/scope`, { method: "PATCH", token, body: { scope: toPersonal ? "personal" : "joint" } });
      setOptions(null);
      showToast(toPersonal ? "Cartão agora é pessoal" : "Cartão agora é do grupo");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível mudar o cartão");
    }
  }

  function show(card: CardRow, view: OptionsView) {
    setError(null);
    setLimitAdjustAmount("");
    setLimitEditValue(card.limit !== null ? String(Number(card.limit)).replace(".", ",") : "");
    setDetailsEdit({ name: card.name, closingDay: String(card.closingDay), dueDay: String(card.dueDay) });
    setOptions({ cardId: card.id, view });
  }

  function closeOptions() {
    setOptions(null);
    setError(null);
  }

  async function handleLimitAdjust(event: FormEvent, card: CardRow, direction: "deposit" | "withdraw", available: number) {
    event.preventDefault();
    setError(null);
    const parsedAmount = parseMoney(limitAdjustAmount);
    if (!(parsedAmount > 0)) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (direction === "withdraw" && parsedAmount > available) {
      setError(`Dá pra resgatar até ${formatCurrency(available)} agora . O resto está preso em faturas não pagas.`);
      return;
    }

    setIsSubmitting(true);
    try {
      await apiRequest(`/cards/${card.id}/secured-limit`, {
        method: "POST",
        token,
        body: { direction, amount: parsedAmount },
      });
      showToast(direction === "deposit" ? "Guardado no limite" : "Resgatado do limite");
      setOptions(null);
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível atualizar o limite");
    } finally {
      setIsSubmitting(false);
    }
  }

  // Cartão usado pelos dois: quanto da fatura é de cada um.
  function whoBought(card: CardRow): string | null {
    const people = card.currentStatement.byPerson;
    if (people.length < 2) return null;
    return people
      .map((person) => {
        const name = person.userId === user?.id ? "Você" : (members.find((m) => m.id === person.userId)?.displayName ?? "Outra pessoa");
        return `${name} ${formatCurrency(Number(person.total))}`;
      })
      .join(", ");
  }

  // Cadastrar / mudar o limite de um cartão normal (o garantido muda por
  // Guardar mais / Resgatar).
  const [limitEditValue, setLimitEditValue] = useState("");
  const [isSavingLimit, setIsSavingLimit] = useState(false);

  async function saveLimit(event: FormEvent, card: CardRow) {
    event.preventDefault();
    const raw = limitEditValue.trim();
    const value = raw === "" ? null : parseMoney(raw);
    if (value !== null && !(value > 0)) {
      setError("O limite precisa ser um valor maior que zero.");
      return;
    }
    setIsSavingLimit(true);
    try {
      await apiRequest(`/cards/${card.id}`, {
        method: "PATCH",
        token,
        body: { name: card.name, closingDay: card.closingDay, dueDay: card.dueDay, limit: value },
      });
      setOptions(null);
      showToast(value === null ? "Limite removido" : "Limite salvo");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar o limite");
    } finally {
      setIsSavingLimit(false);
    }
  }

  // Editar nome, dia de fechamento e dia de vencimento.
  const [detailsEdit, setDetailsEdit] = useState({ name: "", closingDay: "", dueDay: "" });
  const [isSavingDetails, setIsSavingDetails] = useState(false);

  async function saveDetails(event: FormEvent, card: CardRow) {
    event.preventDefault();
    const parsedClosing = Number(detailsEdit.closingDay);
    const parsedDue = Number(detailsEdit.dueDay);
    if (
      !detailsEdit.name.trim() ||
      !Number.isInteger(parsedClosing) ||
      !(parsedClosing >= 1 && parsedClosing <= 31) ||
      !Number.isInteger(parsedDue) ||
      !(parsedDue >= 1 && parsedDue <= 31)
    ) {
      setError("Informe o nome e os dias de fechamento e vencimento (1 a 31).");
      return;
    }
    if (parsedClosing !== card.closingDay) {
      const confirmed = await confirm({
        title: "Mudar o dia de fechamento?",
        body: "As compras das faturas em aberto são reorganizadas pela data de fechamento nova. Faturas já pagas continuam como estão.",
        confirmLabel: "Mudar fechamento",
        tone: "primary",
      });
      if (!confirmed) return;
    }
    setIsSavingDetails(true);
    try {
      await apiRequest(`/cards/${card.id}`, {
        method: "PATCH",
        token,
        body: { name: detailsEdit.name.trim(), closingDay: parsedClosing, dueDay: parsedDue },
      });
      setOptions(null);
      showToast("Cartão atualizado");
      await loadCards();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar o cartão");
    } finally {
      setIsSavingDetails(false);
    }
  }

  // Cor do cartãozinho do Painel: salva na hora, sem precisar do "Salvar".
  async function chooseColor(card: CardRow, color: CardColor) {
    const previous = card.color ?? null;
    setCards((current) => current?.map((c) => (c.id === card.id ? { ...c, color } : c)) ?? current);
    try {
      await apiRequest(`/cards/${card.id}/color`, { method: "PATCH", token, body: { color } });
    } catch {
      setCards((current) => current?.map((c) => (c.id === card.id ? { ...c, color: previous } : c)) ?? current);
      showToast("Não deu pra trocar a cor", { variant: "error" });
    }
  }

  function renderDetailsForm(card: CardRow) {
    return (
      <form className="limit-adjust-form" onSubmit={(e) => void saveDetails(e, card)}>
        <div className="field">
          <label htmlFor={`card-edit-name-${card.id}`}>Nome do cartão</label>
          <input
            id={`card-edit-name-${card.id}`}
            value={detailsEdit.name}
            onChange={(e) => setDetailsEdit({ ...detailsEdit, name: e.target.value })}
            required
          />
        </div>
        <div className="field">
          <span className="field-label">Cor do cartão</span>
          <CardColorPicker name={card.name} value={card.color ?? guessColor(card.name)} onChange={(color) => void chooseColor(card, color)} />
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`card-edit-closing-${card.id}`}>Dia de fechamento</label>
            <input
              id={`card-edit-closing-${card.id}`}
              type="number"
              min={1}
              max={31}
              value={detailsEdit.closingDay}
              onChange={(e) => setDetailsEdit({ ...detailsEdit, closingDay: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={`card-edit-due-${card.id}`}>Dia de vencimento</label>
            <input
              id={`card-edit-due-${card.id}`}
              type="number"
              min={1}
              max={31}
              value={detailsEdit.dueDay}
              onChange={(e) => setDetailsEdit({ ...detailsEdit, dueDay: e.target.value })}
            />
          </div>
        </div>
        <button type="submit" className="btn btn-primary" disabled={isSavingDetails}>
          {isSavingDetails ? "Salvando..." : "Salvar"}
        </button>
      </form>
    );
  }

  function renderLimitForm(card: CardRow) {
    return (
      <form className="limit-adjust-form" onSubmit={(e) => void saveLimit(e, card)}>
        <div className="field">
          <label htmlFor={`limit-edit-${card.id}`}>Limite do cartão (R$)</label>
          <input
            id={`limit-edit-${card.id}`}
            inputMode="decimal"
            placeholder="Ex.: 3.000,00 (vazio = sem limite)"
            value={limitEditValue}
            onChange={(e) => setLimitEditValue(e.target.value)}
            autoFocus
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={isSavingLimit}>
          {isSavingLimit ? "Salvando..." : "Salvar limite"}
        </button>
      </form>
    );
  }

  function renderAdjustForm(card: CardRow, direction: "deposit" | "withdraw") {
    const available = freeLimit(card);
    const hint =
      direction === "deposit"
        ? card.securedFromAccount
          ? "Sai da sua conta hoje e vira limite na hora."
          : "Vira limite na hora, sem mexer no saldo da conta."
        : `${card.securedFromAccount ? "Volta pra sua conta. " : ""}Dá pra resgatar até ${formatCurrency(available)}; o resto está preso em compras até a fatura ser paga.`;
    return (
      <form className="limit-adjust-form" onSubmit={(e) => void handleLimitAdjust(e, card, direction, available)}>
        <div className="field">
          <label htmlFor={`limit-adjust-${card.id}`}>{direction === "deposit" ? "Quanto vai guardar (R$)" : "Quanto vai resgatar (R$)"}</label>
          <input
            id={`limit-adjust-${card.id}`}
            inputMode="decimal"
            placeholder="0,00"
            value={limitAdjustAmount}
            onChange={(e) => setLimitAdjustAmount(e.target.value)}
            autoFocus
            required
          />
          <p className="field-hint">{hint}</p>
        </div>
        <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
          {isSubmitting ? "Salvando..." : direction === "deposit" ? "Guardar" : "Resgatar"}
        </button>
      </form>
    );
  }

  // Limite garantido: de onde veio o dinheiro, o que acontece com ele e
  // quando o limite volta. Fica aqui, e não no cartão, porque só se lê uma vez.
  function renderSecured(card: CardRow) {
    const next = card.limitReleases?.[0];
    const saved = Number(card.limit ?? 0);
    return (
      <>
        <p className="ui-muted">
          {card.securedFromAccount
            ? "Você tirou esse dinheiro da conta. Ele continua seu, só fica parado como garantia."
            : "Esse dinheiro já estava guardado fora do app, então não mexe no saldo da conta."}
        </p>
        {next && (
          <ul className="ui-rows cartao-secured">
            <li>
              <span>Pagando a fatura com o dinheiro da conta</span>
              <b>{formatCurrency(saved)} continuam guardados</b>
            </li>
            <li>
              <span>Se não pagar, o banco usa o guardado</span>
              <b>Sobram {formatCurrency(Math.max(0, saved - Number(next.amount)))}</b>
            </li>
          </ul>
        )}
        <button type="button" className="btn btn-outline" onClick={() => void handleSecuredSource(card, !card.securedFromAccount)}>
          {card.securedFromAccount ? "Esse dinheiro não saiu da conta" : "Esse dinheiro saiu da conta"}
        </button>
      </>
    );
  }

  function renderMenu(card: CardRow) {
    const isSecured = card.limitType === "secured";
    const isDefault = defaultCreditCardId === card.id;
    const items: { label: string; icon: IconName; danger?: boolean; run: () => void }[] = [
      { label: "Editar nome, cor e dias", icon: "pencil", run: () => show(card, "details") },
      ...(isSecured
        ? [
            { label: "Guardar mais", icon: "plus" as const, run: () => show(card, "deposit") },
            { label: "Resgatar", icon: "download" as const, run: () => show(card, "withdraw") },
            { label: "Como funciona o guardado", icon: "info" as const, run: () => show(card, "secured") },
          ]
        : [{ label: card.limit === null ? "Cadastrar limite" : "Mudar limite", icon: "sliders" as const, run: () => show(card, "limit") }]),
      { label: isDefault ? "Deixar de ser o padrão no crédito" : "Usar sempre nas compras no crédito", icon: "check", run: () => toggleDefaultCreditCard(card.id) },
      { label: card.scope === "joint" ? "Passar pra pessoal" : "Passar pro grupo", icon: card.scope === "joint" ? "user" : "users", run: () => void handleScopeChange(card) },
      { label: "Excluir cartão", icon: "trash", danger: true, run: () => void handleDeleteCard(card.id) },
    ];
    return (
      <>
        <p className="ui-muted">
          Fecha dia {card.closingDay} e vence dia {card.dueDay}.
        </p>
        {card.limitReleases?.length > 0 && (
          <details className="limit-releases">
            <summary className="limit-releases-title">Quando o limite volta</summary>
            <ul>
              {card.limitReleases.map((release) => (
                <li key={release.month}>
                  <span>
                    Pagando a fatura de {monthYearLabel(release.month)}
                    <span className="limit-releases-meta">
                      vence {dayMonth(release.dueDate)}, volta {formatCurrency(Number(release.amount))}
                    </span>
                  </span>
                  <strong>{formatCurrency(Math.max(0, Number(release.availableAfter)))}</strong>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="ui-actions">
          {items.map((item) => (
            <button key={item.label} type="button" className={item.danger ? "is-danger" : undefined} onClick={item.run}>
              <Icon name={item.icon} /> {item.label}
            </button>
          ))}
        </div>
      </>
    );
  }

  const OPTIONS_TITLE: Record<OptionsView, string> = {
    menu: "",
    details: "Editar cartão",
    limit: "Limite do cartão",
    deposit: "Guardar mais",
    withdraw: "Resgatar",
    secured: "Como funciona o guardado",
  };

  function renderOptions(card: CardRow, view: OptionsView) {
    return (
      <Sheet onClose={closeOptions} labelledBy="card-options-title">
        <div className="ui-detail">
          <h2 id="card-options-title">{view === "menu" ? card.name : OPTIONS_TITLE[view]}</h2>
          {view === "menu" && renderMenu(card)}
          {view === "details" && renderDetailsForm(card)}
          {view === "limit" && renderLimitForm(card)}
          {(view === "deposit" || view === "withdraw") && renderAdjustForm(card, view)}
          {view === "secured" && renderSecured(card)}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
        </div>
      </Sheet>
    );
  }

  // Cada cartão: o cartãozinho com o que falta pagar, quanto ainda dá pra usar
  // e dois botões. O resto fica em "Opções".
  function renderCard(card: CardRow) {
    const s = card.currentStatement;
    const look = CARD_COLOR_STYLES[card.color ?? guessColor(card.name)];
    const paid = Number(s.paid ?? 0);
    const owed = s.isPaid ? 0 : Number(s.remaining ?? s.total);
    const limit = card.limit !== null ? Number(card.limit) : null;
    const percent = limit ? (Number(card.limitUsed ?? 0) / limit) * 100 : 0;
    const people = whoBought(card);
    return (
      <article key={card.id} className="cartao" aria-label={card.name}>
        <Link
          to={`/cards/${card.id}/fatura`}
          className="ui-card-tile"
          style={{ background: look.background, color: look.ink }}
          aria-label={`${card.name}: abrir a fatura`}
        >
          <span className="ui-card-tile-top">
            <strong>{card.name}</strong>
            <span>{card.scope === "joint" ? "Do grupo" : "Só seu"}</span>
          </span>
          <span className="cartao-month">Fatura de {monthLongName(s.month).toLowerCase()}</span>
          <strong className="cartao-owed">{s.isPaid ? "Paga" : formatCurrency(owed)}</strong>
          <span className="cartao-due">
            {s.isPaid ? "Vencimento" : "Vence"} {dayMonth(s.dueDate)}
            {!s.isPaid && paid > 0 && `, já pagou ${formatCurrency(paid)}`}
          </span>
        </Link>
        <div className="cartao-limit">
          {limit !== null ? (
            <>
              <p>
                <span>Ainda dá pra usar</span>
                <b>{formatCurrency(freeLimit(card))}</b>
              </p>
              <span className={`ui-bar${percent >= 100 ? " is-bad" : percent >= 80 ? " is-warn" : ""}`}>
                <i style={{ width: `${Math.min(100, percent)}%` }} />
              </span>
              <small>
                {Math.round(percent)}% de {formatCurrency(limit)}
                {card.limitType === "secured" ? " guardados" : " de limite"}
              </small>
            </>
          ) : (
            <button type="button" className="ui-more" onClick={() => show(card, "limit")}>
              Cadastrar limite
            </button>
          )}
        </div>
        {people && <p className="cartao-people">Nesta fatura: {people}</p>}
        <div className="cartao-actions">
          <Link to={`/cards/${card.id}/fatura`} className="btn btn-primary">
            Ver fatura
          </Link>
          <button type="button" className="btn btn-outline" onClick={() => show(card, "menu")}>
            Opções
          </button>
        </div>
      </article>
    );
  }

  const createForm = (
    <form onSubmit={handleCreate}>
      <div className="field">
        <label htmlFor="card-name">Qual cartão?</label>
        <input
          id="card-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex.: Nubank"
          required
        />
        <div className="chip-row quick-picks" role="group" aria-label="Bancos mais usados">
          {COMMON_CARDS.map((bank) => (
            <button
              key={bank}
              type="button"
              className={`filter-chip${name === bank ? " active" : ""}`}
              aria-pressed={name === bank}
              onClick={() => setName(bank)}
            >
              {bank}
            </button>
          ))}
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="card-due">Vence no dia</label>
          <input
            id="card-due"
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            value={dueDay}
            onChange={(e) => {
              setDueDay(e.target.value);
              if (!closingTouched) setClosingDay(usualClosingDay(e.target.value));
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="card-closing">Fecha no dia</label>
          <input
            id="card-closing"
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            value={closingDay}
            onChange={(e) => {
              setClosingDay(e.target.value);
              setClosingTouched(true);
            }}
          />
        </div>
      </div>
      <p className="field-hint card-days-hint">
        {closingTouched
          ? "Compras depois do fechamento caem na próxima fatura."
          : "O fechamento foi sugerido, uns 7 dias antes de vencer. Confira na sua fatura."}
      </p>

      <div className="field">
        <span className="field-label" id="card-scope-label">De quem é?</span>
      <div className="segmented" role="group" aria-labelledby="card-scope-label">
        <button
          type="button"
          className={`segmented-option${scope === "joint" ? " active" : ""}`}
          onClick={() => setScope("joint")}
        >
          Do grupo
        </button>
        <button
          type="button"
          className={`segmented-option${scope === "personal" ? " active" : ""}`}
          onClick={() => setScope("personal")}
        >
          Pessoal
        </button>
      </div>
      </div>

      <div className="field">
        <label htmlFor="card-limit">
          {limitType === "secured" ? "Quanto você guardou no cartão (R$)" : "Limite (opcional)"}
        </label>
        <input
          id="card-limit"
          inputMode="decimal"
          placeholder="0,00"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
        />
        <p className="field-hint">
          {limitType === "secured"
            ? securedFromAccount === null
              ? "O dinheiro que você deixou guardado pra virar o limite."
              : securedFromAccount
                ? `Sai ${scope === "joint" ? "da Nossa Conta" : "da sua conta"} hoje. Continua sendo seu.`
                : "Não mexe no saldo da conta."
            : "Com o limite, a gente mostra quanto ainda dá pra usar."}
        </p>
      </div>

      {!showSecured && (
        <button type="button" className="link-button" onClick={() => setShowSecured(true)}>
          Meu limite é dinheiro guardado
        </button>
      )}

      {showSecured && (
      <div className="segmented">
        <button
          type="button"
          className={`segmented-option${limitType === "normal" ? " active" : ""}`}
          onClick={() => setLimitType("normal")}
        >
          Limite normal
        </button>
        <button
          type="button"
          className={`segmented-option${limitType === "secured" ? " active" : ""}`}
          onClick={() => setLimitType("secured")}
        >
          Com limite guardado
        </button>
      </div>
      )}

      {limitType === "secured" && (
        <div className="field">
          <label>De onde veio esse dinheiro?</label>
          <div className="segmented">
            <button
              type="button"
              className={`segmented-option${securedFromAccount === true ? " active" : ""}`}
              onClick={() => setSecuredFromAccount(true)}
            >
              {scope === "joint" ? "Tirei da Nossa Conta" : "Tirei da minha conta"}
            </button>
            <button
              type="button"
              className={`segmented-option${securedFromAccount === false ? " active" : ""}`}
              onClick={() => setSecuredFromAccount(false)}
            >
              Já estava guardado fora
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
        {isSubmitting ? "Salvando..." : "Adicionar cartão"}
      </button>
    </form>
  );

  const hasCards = cards !== null && cards.length > 0;
  const optionsCard = options && cards?.find((card) => card.id === options.cardId);

  return (
    <AppLayout wide>
      <div className="page-stack ui-stack cartoes">
        <BillsTabs />
        <div className="ui-page-head">
          <h1>Cartões</h1>
          {hasCards && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setError(null);
                setIsCreateOpen(true);
              }}
            >
              <Icon name="plus" /> Novo cartão
            </button>
          )}
        </div>

        {error && cards?.length !== 0 && !isCreateOpen && !options && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        {hasCards && <div className="cartoes-grid">{cards.map(renderCard)}</div>}

        {/* Sem nenhum cartão, o formulário é a tela. */}
        {cards?.length === 0 && (
          <div className="card form-card">
            <p className="card-title">Seu primeiro cartão</p>
            {createForm}
          </div>
        )}
      </div>

      {isCreateOpen && hasCards && (
        <Sheet onClose={() => setIsCreateOpen(false)} labelledBy="new-card-title">
          <h1 id="new-card-title">Novo cartão</h1>
          {createForm}
        </Sheet>
      )}
      {options && optionsCard && renderOptions(optionsCard, options.view)}
    </AppLayout>
  );
}
