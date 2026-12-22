// ============================================================================
// EMPRÉSTIMOS: quem te deve e pra quem você deve
// ============================================================================
// Duas abas (Me devem, Eu devo). No topo, o total em aberto daquele lado; em
// baixo, uma linha por pessoa. Tocar abre a folha com Recebi/Paguei, os
// recebimentos já feitos e as opções. Os resolvidos ficam recolhidos no fim.
// ============================================================================
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ArcHero } from "../components/ArcHero";
import { BillsTabs } from "../components/BillsTabs";
import { useConfirm } from "../components/ConfirmDialog";
import { MoreOptions } from "../components/MoreOptions";
import { Icon } from "../components/Icon";
import { useToast } from "../components/ToastProvider";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { formatCurrency, parseLocalDate, todayISO } from "../utils/format";
import { readCache, sameGroupGuard, writeCache } from "../utils/pageCache";
import { Sheet } from "../components/Sheet";
import { parseMoney, toMoneyInput } from "../utils/money";

interface Repayment {
  id: string;
  amount: string;
  receivedAt: string;
  accountId: string | null;
}

interface Loan {
  id: string;
  // "lent" = me devem (emprestei); "borrowed" = eu devo (peguei emprestado).
  direction?: "lent" | "borrowed";
  personName: string;
  amount: string;
  lentAt: string;
  dueDate: string | null;
  note: string | null;
  accountId: string | null;
  repayments: Repayment[];
  status: "open" | "paid" | "forgiven";
  received: string;
  interest: string;
  totalOwed: string;
  interestRateMonthly: number | null;
  // Parcela combinada (opcional): já vem preenchida no "Recebi".
  installmentAmount?: string | null;
  remaining: string;
  remainingAtDue: string | null;
  isOverdue: boolean;
  ownerUserId: string;
  isMine: boolean;
}

interface LoansSummary {
  outstanding: string;
  overdue: string;
  overdueCount: number;
  dueSoon: string;
  noDueDate: string;
  openCount: number;
}

interface LoansResponse {
  loans: Loan[];
  summary: LoansSummary;
  // "Eu devo", somado à parte.
  owedSummary?: LoansSummary;
  // Contas + guardado em cartões garantidos, igual ao Painel.
  moneyToday?: number;
  // Faturas, parcelas e contas fixas até o último prazo em aberto.
  paymentsAhead?: { dueDate: string; amount: number }[];
}

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  ownerUserId: string | null;
  balance: number;
}

const NO_ACCOUNT = "";

function shortDate(iso: string): string {
  return parseLocalDate(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "").replace(" de ", " ");
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((parseLocalDate(toIso).getTime() - parseLocalDate(fromIso).getTime()) / 86_400_000);
}

// "Vence em 5 dias" / "Atrasado há 3 dias" / "Sem prazo" -- o que importa
// bater o olho em cada linha.
type Side = "lent" | "borrowed";

function sideOf(loan: Loan): Side {
  return loan.direction === "borrowed" ? "borrowed" : "lent";
}

function dueLabel(loan: Loan): { text: string; tone: "bad" | "warn" | "muted" | "good" } {
  if (loan.status === "paid") return { text: sideOf(loan) === "borrowed" ? "Pago" : "Recebido", tone: "good" };
  if (loan.status === "forgiven") return { text: "Perdoado", tone: "muted" };
  if (!loan.dueDate) return { text: "Sem prazo", tone: "muted" };
  const days = daysBetween(todayISO(), loan.dueDate);
  if (days < 0) return { text: `Atrasado há ${-days} ${-days === 1 ? "dia" : "dias"}`, tone: "bad" };
  if (days === 0) return { text: "Vence hoje", tone: "warn" };
  if (days <= 7) return { text: `Vence em ${days} ${days === 1 ? "dia" : "dias"}`, tone: "warn" };
  return { text: `Vence ${shortDate(loan.dueDate)}`, tone: "muted" };
}

function addDaysISO(iso: string, days: number): string {
  const date = parseLocalDate(iso);
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function LoansPage() {
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const cacheKey = `loans:${user?.id}`;
  const [data, setData] = useState<LoansResponse | null>(() => readCache<LoansResponse>(cacheKey));
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [members, setMembers] = useState<{ id: string; displayName: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  // O atalho "Emprestei" do Painel abre isso com ?novo=1.
  const [isCreateOpen, setIsCreateOpen] = useState(() => new URLSearchParams(window.location.search).get("novo") === "1");
  const [receiving, setReceiving] = useState<Loan | null>(null);
  const [editing, setEditing] = useState<Loan | null>(null);
  const isDesktop = useIsDesktop();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  // Me devem / Eu devo. O atalho do Painel abre "Eu devo" com ?lado=devo.
  const [side, setSide] = useState<Side>(() =>
    new URLSearchParams(window.location.search).get("lado") === "devo" ? "borrowed" : "lent"
  );

  async function load() {
    try {
      const sameGroup = sameGroupGuard();
      const [loans, group] = await Promise.all([
        apiRequest<LoansResponse>("/loans", { token }),
        apiRequest<{ accounts: AccountRow[]; members: { id: string; displayName: string }[] }>("/groups/me", { token }),
      ]);
      if (!sameGroup()) return;
      setData(loans);
      setAccounts(group.accounts);
      setMembers(group.members);
      writeCache(cacheKey, loans);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar os empréstimos");
    }
  }

  useEffect(() => {
    if (token) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const inAccounts = data?.moneyToday ?? accounts.reduce((sum, account) => sum + account.balance, 0);
  const outstanding = Number(data?.summary.outstanding ?? 0);
  const owed = Number(data?.owedSummary?.outstanding ?? 0);
  const sideSummary = side === "lent" ? data?.summary : data?.owedSummary;
  const openLoans = useMemo(
    () => (data?.loans ?? []).filter((loan) => loan.status === "open" && sideOf(loan) === side),
    [data, side]
  );
  const finishedLoans = useMemo(
    () => (data?.loans ?? []).filter((loan) => loan.status !== "open" && sideOf(loan) === side),
    [data, side]
  );
  const openCount = (which: Side) => (data?.loans ?? []).filter((loan) => loan.status === "open" && sideOf(loan) === which).length;
  const owe = side === "borrowed";
  const personalAccount = accounts.find((a) => a.type === "personal" && a.ownerUserId === user?.id);

  // "Quando pagar, você fica com R$ X": o saldo subindo empréstimo por
  // empréstimo na ordem em que devem voltar (a lista já vem nessa ordem:
  // atrasados primeiro, depois por prazo, sem prazo por último), já tirando
  // as faturas, parcelas e contas fixas que vencem até cada prazo. Com juros,
  // soma o que vai estar devendo no dia do prazo.
  const balanceAfter = useMemo(() => {
    const map = new Map<string, { value: number; paidBefore: number }>();
    const payments = data?.paymentsAhead ?? [];
    let running = inAccounts;
    let next = 0;
    let paidBefore = 0;
    for (const loan of openLoans) {
      if (loan.dueDate) {
        while (next < payments.length && payments[next].dueDate <= loan.dueDate) {
          running -= payments[next].amount;
          paidBefore += payments[next].amount;
          next += 1;
        }
      }
      running += Number(loan.remainingAtDue ?? loan.remaining);
      map.set(loan.id, { value: running, paidBefore });
    }
    return map;
  }, [openLoans, inAccounts, data]);

  function replaceLoan(updated: Loan) {
    void load();
    setData((prev) =>
      prev ? { ...prev, loans: prev.loans.map((loan) => (loan.id === updated.id ? updated : loan)) } : prev
    );
  }

  async function handleForgive(loan: Loan) {
    const ok = await confirm({
      title: sideOf(loan) === "borrowed" ? `${loan.personName} te perdoou?` : `Perdoar ${loan.personName}?`,
      body:
        sideOf(loan) === "borrowed"
          ? `Os ${formatCurrency(Number(loan.remaining))} que faltam saem do "eu devo". Dá pra reabrir depois.`
          : `Os ${formatCurrency(Number(loan.remaining))} que faltam saem do "me devem". Dá pra reabrir depois.`,
      confirmLabel: sideOf(loan) === "borrowed" ? "Me perdoou" : "Perdoar",
      tone: "primary",
    });
    if (!ok) return;
    try {
      replaceLoan(await apiRequest<Loan>(`/loans/${loan.id}`, { method: "PATCH", token, body: { status: "forgiven" } }));
      showToast("Empréstimo perdoado", { variant: "info" });
    } catch (err) {
      showToast("Não deu pra perdoar", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    }
  }

  async function handleReopen(loan: Loan) {
    try {
      replaceLoan(await apiRequest<Loan>(`/loans/${loan.id}`, { method: "PATCH", token, body: { status: "open" } }));
      showToast("Empréstimo reaberto", { variant: "info" });
    } catch (err) {
      showToast("Não deu pra reabrir", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    }
  }

  async function handleDelete(loan: Loan) {
    const ok = await confirm({
      title: "Excluir esse empréstimo?",
      body: loan.accountId
        ? sideOf(loan) === "borrowed"
          ? "A entrada e os pagamentos somem do extrato e o saldo da conta volta a ser como antes."
          : "O valor volta pro saldo da conta como se nunca tivesse saído, e os recebimentos somem do extrato."
        : "Ele some da lista. Nenhuma conta é alterada.",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await apiRequest(`/loans/${loan.id}`, { method: "DELETE", token });
      showToast("Empréstimo excluído");
      void load();
    } catch (err) {
      showToast("Não deu pra excluir", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    }
  }

  async function handleUndoRepayment(loan: Loan, repayment: Repayment) {
    const ok = await confirm({
      title: sideOf(loan) === "borrowed" ? "Desfazer esse pagamento?" : "Desfazer esse recebimento?",
      body: `${formatCurrency(Number(repayment.amount))} de ${shortDate(repayment.receivedAt)} volta a ficar em aberto.`,
      confirmLabel: "Desfazer",
    });
    if (!ok) return;
    try {
      replaceLoan(await apiRequest<Loan>(`/loans/${loan.id}/repayments/${repayment.id}`, { method: "DELETE", token }));
      showToast(sideOf(loan) === "borrowed" ? "Pagamento desfeito" : "Recebimento desfeito", { variant: "info" });
    } catch (err) {
      showToast("Não deu pra desfazer", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    }
  }

  function renderRow(loan: Loan) {
    const due = dueLabel(loan);
    return (
      <li key={loan.id}>
        <button type="button" className="ui-row" onClick={() => setOpenId(loan.id)}>
          <span className="ui-chip-icon emprestimo-inicial" aria-hidden="true">
            {loan.personName.charAt(0).toUpperCase()}
          </span>
          <span className="ui-row-text">
            <strong>{loan.personName}</strong>
            <small className={due.tone === "bad" ? "is-late" : due.tone === "warn" ? "is-soon" : undefined}>{due.text}</small>
          </span>
          <b>{formatCurrency(Number(loan.status === "open" ? loan.remaining : loan.amount))}</b>
        </button>
      </li>
    );
  }

  function renderSheet(loan: Loan) {
    const due = dueLabel(loan);
    const total = Number(loan.totalOwed ?? loan.amount);
    const received = Number(loan.received);
    const interest = Number(loan.interest ?? 0);
    const after = balanceAfter.get(loan.id);
    const atDue = loan.remainingAtDue ? Number(loan.remainingAtDue) : null;
    const ownerName = members.find((m) => m.id === loan.ownerUserId)?.displayName?.split(" ")[0] ?? "outra pessoa";
    const iOwe = sideOf(loan) === "borrowed";
    const isOpen = loan.status === "open";
    // Cada opção fecha a folha antes: a próxima janela abre no lugar dela.
    const then = (action: () => void) => () => {
      setOpenId(null);
      action();
    };
    return (
      <Sheet onClose={() => setOpenId(null)} labelledBy="emprestimo-titulo">
        <div className="ui-detail">
          <h2 id="emprestimo-titulo">{loan.personName}</h2>
          <strong className="ui-detail-value">{formatCurrency(Number(isOpen ? loan.remaining : loan.amount))}</strong>
          <p className={due.tone === "bad" ? "danger-text" : "ui-muted"}>{due.text}</p>
          <dl className="tx-facts">
            <div>
              <dt>{iOwe ? "Pegou em" : "Emprestou em"}</dt>
              <dd>{shortDate(loan.lentAt)}</dd>
            </div>
            {isOpen && received > 0 && (
              <div>
                <dt>{iOwe ? "Já pagou" : "Já recebeu"}</dt>
                <dd>
                  {formatCurrency(received)} de {formatCurrency(total)}
                </dd>
              </div>
            )}
            {loan.interestRateMonthly && (
              <div>
                <dt>Juros de {String(loan.interestRateMonthly).replace(".", ",")}% ao mês</dt>
                <dd>{formatCurrency(interest)} até hoje</dd>
              </div>
            )}
            {isOpen && atDue !== null && loan.dueDate && (
              <div>
                <dt>No prazo, com juros</dt>
                <dd>{formatCurrency(atDue)}</dd>
              </div>
            )}
            {loan.installmentAmount && (
              <div>
                <dt>Parcela combinada</dt>
                <dd>
                  {formatCurrency(Number(loan.installmentAmount))}, {loan.repayments.length} de {Math.ceil(total / Number(loan.installmentAmount))} pagas
                </dd>
              </div>
            )}
            {!iOwe && isOpen && after && accounts.length > 0 && (
              <div>
                <dt>Depois você fica com</dt>
                <dd>{formatCurrency(after.value)}</dd>
              </div>
            )}
            {!loan.isMine && (
              <div>
                <dt>Registrado por</dt>
                <dd>{ownerName}, na Nossa Conta</dd>
              </div>
            )}
            {loan.note && (
              <div>
                <dt>Observação</dt>
                <dd>{loan.note}</dd>
              </div>
            )}
          </dl>
          {!iOwe && isOpen && after && after.paidBefore > 0 && accounts.length > 0 && (
            <p className="ui-muted">Já tirando {formatCurrency(after.paidBefore)} de contas até lá.</p>
          )}
          {isOpen && loan.isMine && (
            <button type="button" className="btn btn-primary" onClick={then(() => setReceiving(loan))}>
              {iOwe ? "Paguei" : "Recebi"}
            </button>
          )}
          {loan.repayments.length > 0 && (
            <ul className="emprestimo-pagos" aria-label={iOwe ? "Pagamentos feitos" : "Recebimentos"}>
              {loan.repayments.map((repayment) => (
                <li key={repayment.id}>
                  <span>
                    {formatCurrency(Number(repayment.amount))} em {shortDate(repayment.receivedAt)}
                  </span>
                  <button type="button" className="link-button" onClick={() => void handleUndoRepayment(loan, repayment)}>
                    Desfazer
                  </button>
                </li>
              ))}
            </ul>
          )}
          {loan.isMine && (
            <div className="ui-actions">
              {isOpen && (
                <>
                  <button type="button" onClick={then(() => setEditing(loan))}>
                    <Icon name="pencil" /> Editar
                  </button>
                  <button type="button" onClick={then(() => void handleForgive(loan))}>
                    <Icon name="heart" /> {iOwe ? "Me perdoou" : "Perdoar"}
                  </button>
                </>
              )}
              {loan.status === "forgiven" && (
                <button type="button" onClick={then(() => void handleReopen(loan))}>
                  <Icon name="repeat" /> Reabrir
                </button>
              )}
              <button type="button" className="is-danger" onClick={then(() => void handleDelete(loan))}>
                <Icon name="trash" /> Excluir
              </button>
            </div>
          )}
        </div>
      </Sheet>
    );
  }

  const opened = data?.loans.find((loan) => loan.id === openId) ?? null;
  const sideTotal = owe ? owed : outstanding;
  const sideReceived = openLoans.reduce((sum, loan) => sum + Number(loan.received), 0);
  const overdue = Number(sideSummary?.overdue ?? 0);
  const dueSoon = Number(sideSummary?.dueSoon ?? 0);
  const people = new Set(openLoans.map((loan) => loan.personName.trim().toLowerCase())).size;

  const sides = (
    <div className="ui-tabs emprestimo-lados" role="tablist" aria-label="Lado">
      {(["lent", "borrowed"] as const).map((which) => (
        <button
          key={which}
          type="button"
          role="tab"
          aria-selected={side === which}
          onClick={() => {
            setSide(which);
            setShowFinished(false);
          }}
        >
          {which === "lent" ? "Me devem" : "Eu devo"}
          {data && openCount(which) > 0 && ` (${openCount(which)})`}
        </button>
      ))}
    </div>
  );

  const hero = (
    <ArcHero
      title={owe ? "Você deve" : "Te devem"}
      value={sideTotal}
      note={
        people === 0
          ? "Nada em aberto"
          : sideReceived > 0
            ? `${owe ? "Já pagou" : "Já voltaram"} ${formatCurrency(sideReceived)}`
            : `${people} ${people === 1 ? "pessoa" : "pessoas"}`
      }
      share={sideReceived + sideTotal > 0 ? sideReceived / (sideReceived + sideTotal) : 0}
      figures={[
        ...(overdue > 0 ? [{ label: "Atrasado", value: overdue }] : []),
        ...(dueSoon > 0 ? [{ label: "Próximos 30 dias", value: dueSoon }] : []),
      ]}
    />
  );

  const settled = (outstanding > 0 || owed > 0) && (
    <section className="ui-sec" aria-label="Depois de acertar tudo">
      <div className="card emprestimo-acerto">
        <p>
          <span>Se tudo for acertado, você fica com</span>
          <strong>{formatCurrency(inAccounts + outstanding - owed)}</strong>
        </p>
        <small className="ui-muted">
          Hoje tem {formatCurrency(inAccounts)}
          {outstanding > 0 && `, recebe ${formatCurrency(outstanding)}`}
          {owed > 0 && `, paga ${formatCurrency(owed)}`}.
        </small>
      </div>
    </section>
  );

  const list = (
    <section className="ui-sec" aria-label={owe ? "Pra quem você deve" : "Quem te deve"}>
      <div className="ui-sec-head">
        <h2>{owe ? "Pra quem você deve" : "Quem te deve"}</h2>
        <button type="button" onClick={() => setIsCreateOpen(true)}>
          <Icon name="plus" /> {owe ? "Peguei emprestado" : "Emprestei"}
        </button>
      </div>
      <div className="card">
        {!data && !error && <p className="ui-muted">Carregando…</p>}
        {data && openLoans.length === 0 && (
          <p className="ui-muted">{owe ? "Você não deve nada pra ninguém agora." : "Ninguém te deve nada agora."}</p>
        )}
        <ul className="ui-rows">{[...openLoans, ...(showFinished ? finishedLoans : [])].map(renderRow)}</ul>
        {finishedLoans.length > 0 && (
          <button type="button" className="ui-more" onClick={() => setShowFinished((open) => !open)}>
            {showFinished ? "Esconder os resolvidos" : `Ver resolvidos (${finishedLoans.length})`}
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
    <AppLayout wide={isDesktop}>
      {isDesktop ? (
        <div className="page-stack ui-stack tela-pc">
          <BillsTabs />
          <header className="painel-pc-head">
            <h1>Empréstimos</h1>
            {sides}
          </header>
          {alert}
          <div className="tela-pc-cols">
            <div>{list}</div>
            <aside>
              <div className="pc-hero-coluna">{hero}</div>
              {settled}
            </aside>
          </div>
        </div>
      ) : (
        <div className="page-stack ui-stack">
          {hero}
          <BillsTabs />
          {sides}
          {alert}
          {list}
          {settled}
        </div>
      )}
      {opened && renderSheet(opened)}

      {isCreateOpen && (
        <CreateLoanModal
          direction={side}
          accounts={accounts}
          defaultAccountId={personalAccount?.id ?? NO_ACCOUNT}
          onClose={() => setIsCreateOpen(false)}
          onCreated={() => {
            setIsCreateOpen(false);
            void load();
          }}
        />
      )}
      {receiving && (
        <ReceiveModal
          loan={receiving}
          accounts={accounts}
          defaultAccountId={receiving.accountId ?? personalAccount?.id ?? NO_ACCOUNT}
          onClose={() => setReceiving(null)}
          onSaved={(updated) => {
            setReceiving(null);
            replaceLoan(updated);
          }}
        />
      )}
      {editing && (
        <EditLoanModal
          loan={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setEditing(null);
            replaceLoan(updated);
          }}
        />
      )}
    </AppLayout>
  );
}

function AccountSelect({
  id,
  accounts,
  value,
  onChange,
  noneLabel,
}: {
  id: string;
  accounts: AccountRow[];
  value: string;
  onChange: (value: string) => void;
  noneLabel: string;
}) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {account.type === "joint" ? "Nossa Conta" : "Minha conta"} ({formatCurrency(account.balance)})
        </option>
      ))}
      <option value={NO_ACCOUNT}>{noneLabel}</option>
    </select>
  );
}

function CreateLoanModal({
  direction,
  accounts,
  defaultAccountId,
  onClose,
  onCreated,
}: {
  direction: Side;
  accounts: AccountRow[];
  defaultAccountId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [personName, setPersonName] = useState("");
  const [amount, setAmount] = useState("");
  const [lentAt, setLentAt] = useState(todayISO());
  const [dueChoice, setDueChoice] = useState<"none" | "month" | "pick">("none");
  const hasDueDate = dueChoice !== "none";
  const [dueDate, setDueDate] = useState("");
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [note, setNote] = useState("");
  const [hasInterest, setHasInterest] = useState(false);
  const [interestRate, setInterestRate] = useState("");
  const [hasInstallment, setHasInstallment] = useState(false);
  const [installment, setInstallment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseMoney(amount);
    const rate = hasInterest ? parseMoney(interestRate) : null;
    const owe = direction === "borrowed";
    if (!personName.trim()) return setError(owe ? "Quem te emprestou?" : "Pra quem você emprestou?");
    if (rate !== null && !(rate > 0 && rate <= 20)) return setError("Juros entre 0,1% e 20% ao mês.");
    if (!(parsed > 0)) return setError("Informe um valor válido.");
    if (hasDueDate && !dueDate) return setError("Escolha o dia ou toque em \"Sem prazo\".");
    const installmentValue = hasInstallment ? parseMoney(installment) : null;
    if (installmentValue !== null && !(installmentValue > 0 && installmentValue <= parsed)) {
      return setError("A parcela precisa ser maior que zero e até o valor emprestado.");
    }
    setError(null);
    setIsSubmitting(true);
    try {
      await apiRequest("/loans", {
        method: "POST",
        token,
        body: {
          direction,
          personName: personName.trim(),
          amount: parsed,
          lentAt,
          dueDate: hasDueDate ? dueDate : null,
          note: note.trim() || null,
          accountId: accountId || null,
          interestRateMonthly: rate,
          installmentAmount: installmentValue,
        },
      });
      showToast("Empréstimo registrado", {
        description: !accountId
          ? "Nenhuma conta foi alterada"
          : owe
            ? "Entrou na conta sem contar como renda"
            : "Saiu da conta sem contar como gasto",
      });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar");
      setIsSubmitting(false);
    }
  }

  const owe = direction === "borrowed";
  const account = accounts.find((row) => row.id === accountId);
  const accountName = account?.type === "joint" ? "da Nossa Conta" : "da sua conta";
  const moreSummary = [
    lentAt === todayISO() ? "Hoje" : shortDate(lentAt),
    !account ? "sem mexer em conta" : owe ? `entra no saldo ${accountName}` : `sai ${accountName}`,
    hasInterest ? "com juros" : null,
    hasInstallment ? "com parcela" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Sheet onClose={onClose}>
      <h1>{owe ? "Peguei emprestado" : "Emprestei dinheiro"}</h1>
      <p className="card-subtitle">
        {owe ? "Não conta como renda. É de outra pessoa e vai voltar pra ela." : "Não conta como gasto. É seu e vai voltar."}
      </p>
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="loan-person">{owe ? "De quem" : "Pra quem"}</label>
          <input
            id="loan-person"
            value={personName}
            onChange={(e) => setPersonName(e.target.value)}
            placeholder={owe ? "Pai, Carlos do trabalho..." : "Mãe, João, Tia Rita..."}
            maxLength={80}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="loan-amount">Quanto (R$)</label>
          <input
            id="loan-amount"
            className="amount-input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0,00"
          />
        </div>
        <div className="field">
          <span className="field-label" id="loan-due-label">{owe ? "Quando você devolve?" : "Quando devolve?"}</span>
          <div className="chip-row quick-picks" role="group" aria-labelledby="loan-due-label">
            {(
              [
                ["none", "Sem prazo"],
                ["month", "Em 30 dias"],
                ["pick", "Escolher o dia"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`filter-chip${dueChoice === value ? " active" : ""}`}
                aria-pressed={dueChoice === value}
                onClick={() => {
                  setDueChoice(value);
                  if (value === "month") setDueDate(addDaysISO(lentAt, 30));
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {dueChoice === "pick" && (
            <input
              type="date"
              aria-label={owe ? "Devolvo até" : "Devolve até"}
              min={lentAt}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          )}
          {dueChoice === "month" && dueDate && <p className="field-hint">Até {shortDate(dueDate)}.</p>}
        </div>
        <MoreOptions summary={moreSummary}>
          <div className="field">
            <label htmlFor="loan-date">{owe ? "Quando pegou" : "Quando emprestou"}</label>
            <input
              id="loan-date"
              type="date"
              value={lentAt}
              onChange={(e) => {
                setLentAt(e.target.value);
                if (dueChoice === "month" && e.target.value) setDueDate(addDaysISO(e.target.value, 30));
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="loan-account">{owe ? "Entrou em qual conta" : "Saiu de qual conta"}</label>
            <AccountSelect
              id="loan-account"
              accounts={accounts}
              value={accountId}
              onChange={setAccountId}
              noneLabel={owe ? "Não entrou em conta (dinheiro vivo ou antes)" : "Não tirar de conta (já saiu antes)"}
            />
          </div>
          <label className="checkbox-field">
            <input type="checkbox" checked={hasInterest} onChange={(e) => setHasInterest(e.target.checked)} />
            <span>{owe ? "Tem juros" : "Cobrar juros"}</span>
          </label>
          {hasInterest && (
            <div className="field">
              <label htmlFor="loan-interest">Juros (% ao mês)</label>
              <input
                id="loan-interest"
                inputMode="decimal"
                value={interestRate}
                onChange={(e) => setInterestRate(e.target.value)}
                placeholder="2"
              />
              <p className="field-hint">Juros simples, contados a cada mês cheio desde o empréstimo.</p>
            </div>
          )}
          <label className="checkbox-field">
            <input type="checkbox" checked={hasInstallment} onChange={(e) => setHasInstallment(e.target.checked)} />
            <span>Tem parcela combinada</span>
          </label>
          {hasInstallment && (
            <div className="field">
              <label htmlFor="loan-installment">Valor da parcela (R$)</label>
              <input
                id="loan-installment"
                inputMode="decimal"
                value={installment}
                onChange={(e) => setInstallment(e.target.value)}
                placeholder="500,00"
              />
              <p className="field-hint">Sem parcela, {owe ? "você paga" : "a pessoa paga"} quando puder e quanto puder.</p>
            </div>
          )}
          <div className="field">
            <label htmlFor="loan-note">Observação (opcional)</label>
            <input id="loan-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Pro conserto do carro" />
          </div>
        </MoreOptions>
        {error && <p className="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function ReceiveModal({
  loan,
  accounts,
  defaultAccountId,
  onClose,
  onSaved,
}: {
  loan: Loan;
  accounts: AccountRow[];
  defaultAccountId: string;
  onClose: () => void;
  onSaved: (loan: Loan) => void;
}) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const remaining = Number(loan.remaining);
  // "Recebeu tudo" é o caso comum; "Só uma parte" abre o campo de valor.
  // Com parcela combinada, já abre em "Só uma parte" com o valor da parcela.
  const installment = loan.installmentAmount ? Number(loan.installmentAmount) : null;
  const startsWithInstallment = installment !== null && installment < remaining;
  const [isPartial, setIsPartial] = useState(startsWithInstallment);
  const [amount, setAmount] = useState(startsWithInstallment ? toMoneyInput(installment!) : "");
  const [receivedAt, setReceivedAt] = useState(todayISO());
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = isPartial ? parseMoney(amount) : remaining;
    if (!(parsed > 0)) return setError("Informe um valor válido.");
    if (parsed > remaining) return setError(`Falta só ${formatCurrency(remaining)}.`);
    setError(null);
    setIsSubmitting(true);
    try {
      const updated = await apiRequest<Loan>(`/loans/${loan.id}/repayments`, {
        method: "POST",
        token,
        body: { amount: parsed, receivedAt, accountId: accountId || null },
      });
      const iOwe = sideOf(loan) === "borrowed";
      showToast(
        updated.status === "paid"
          ? iOwe
            ? `Você quitou ${loan.personName}`
            : `${loan.personName} quitou tudo`
          : iOwe
            ? "Pagamento anotado"
            : "Recebimento anotado",
        { description: updated.status === "paid" ? undefined : `Falta ${formatCurrency(Number(updated.remaining))}` }
      );
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar");
      setIsSubmitting(false);
    }
  }

  const iOwe = sideOf(loan) === "borrowed";
  return (
    <Sheet onClose={onClose}>
      <h1>{iOwe ? `Paguei ${loan.personName}` : `Recebi de ${loan.personName}`}</h1>
      <p className="card-subtitle">
        Falta {formatCurrency(remaining)}. {iOwe ? "Não entra como gasto: você está devolvendo." : "Não entra como renda: o dinheiro já era seu."}
      </p>
      <form onSubmit={handleSubmit}>
        <div className="segmented" role="radiogroup" aria-label={iOwe ? "Quanto pagou" : "Quanto recebeu"}>
          <button type="button" role="radio" aria-checked={!isPartial} className={`segmented-option${!isPartial ? " active" : ""}`} onClick={() => setIsPartial(false)}>
            {iOwe ? "Paguei tudo" : "Recebeu tudo"}
          </button>
          <button type="button" role="radio" aria-checked={isPartial} className={`segmented-option${isPartial ? " active" : ""}`} onClick={() => setIsPartial(true)}>
            Só uma parte
          </button>
        </div>
        <div className="field-row">
          {isPartial && (
            <div className="field">
              <label htmlFor="repay-amount">Valor (R$)</label>
              <input id="repay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" autoFocus />
            </div>
          )}
          <div className="field">
            <label htmlFor="repay-date">Quando</label>
            <input id="repay-date" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="repay-account">{iOwe ? "Saiu de qual conta" : "Entrou em qual conta"}</label>
          <AccountSelect
            id="repay-account"
            accounts={accounts}
            value={accountId}
            onChange={setAccountId}
            noneLabel={iOwe ? "Não saiu de conta (dinheiro vivo)" : "Não entrou em conta (dinheiro vivo)"}
          />
        </div>
        {error && <p className="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={isSubmitting} aria-busy={isSubmitting}>
            {isSubmitting ? "Salvando..." : isPartial ? "Salvar" : `${iOwe ? "Paguei" : "Recebi"} ${formatCurrency(remaining)}`}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function EditLoanModal({ loan, onClose, onSaved }: { loan: Loan; onClose: () => void; onSaved: (loan: Loan) => void }) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [personName, setPersonName] = useState(loan.personName);
  const [hasDueDate, setHasDueDate] = useState(loan.dueDate !== null);
  const [dueDate, setDueDate] = useState(loan.dueDate ?? "");
  const [note, setNote] = useState(loan.note ?? "");
  const [hasInterest, setHasInterest] = useState(Boolean(loan.interestRateMonthly));
  const [interestRate, setInterestRate] = useState(loan.interestRateMonthly ? String(loan.interestRateMonthly).replace(".", ",") : "");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!personName.trim()) return setError("Informe o nome.");
    const rate = hasInterest ? parseMoney(interestRate) : null;
    if (rate !== null && !(rate > 0 && rate <= 20)) return setError("Juros entre 0,1% e 20% ao mês.");
    if (hasDueDate && !dueDate) return setError("Escolha o prazo ou desmarque \"Tem prazo\".");
    setError(null);
    setIsSubmitting(true);
    try {
      const updated = await apiRequest<Loan>(`/loans/${loan.id}`, {
        method: "PATCH",
        token,
        body: {
          personName: personName.trim(),
          dueDate: hasDueDate ? dueDate : null,
          note: note.trim() || null,
          interestRateMonthly: rate,
        },
      });
      showToast("Empréstimo atualizado");
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar");
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet onClose={onClose}>
      <h1>Editar empréstimo</h1>
      <p className="card-subtitle">
        {formatCurrency(Number(loan.amount))} {sideOf(loan) === "borrowed" ? "pegos emprestados" : "emprestados"} em {shortDate(loan.lentAt)}.
      </p>
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="edit-loan-person">{sideOf(loan) === "borrowed" ? "De quem" : "Pra quem"}</label>
          <input id="edit-loan-person" value={personName} onChange={(e) => setPersonName(e.target.value)} maxLength={80} />
        </div>
        <label className="checkbox-field">
          <input type="checkbox" checked={hasDueDate} onChange={(e) => setHasDueDate(e.target.checked)} />
          <span>Tem prazo pra devolver</span>
        </label>
        {hasDueDate && (
          <div className="field">
            <label htmlFor="edit-loan-due">Devolve até</label>
            <input id="edit-loan-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
        )}
        <label className="checkbox-field">
          <input type="checkbox" checked={hasInterest} onChange={(e) => setHasInterest(e.target.checked)} />
          <span>Cobrar juros</span>
        </label>
        {hasInterest && (
          <div className="field">
            <label htmlFor="edit-loan-interest">Juros (% ao mês)</label>
            <input id="edit-loan-interest" inputMode="decimal" value={interestRate} onChange={(e) => setInterestRate(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="edit-loan-note">Observação</label>
          <input id="edit-loan-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </div>
        {error && <p className="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={isSubmitting} aria-busy={isSubmitting}>
            Salvar
          </button>
        </div>
      </form>
    </Sheet>
  );
}
