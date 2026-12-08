import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { formatCurrency, parseLocalDate } from "../utils/format";
import { Icon } from "./Icon";
import { DATA_CHANGED_EVENT } from "../utils/pendingWrites";
import { INBOX_CHANGED_EVENT } from "./NotificationBell";
import { PasswordInput } from "./PasswordInput";
import { useToast } from "./ToastProvider";
import { Sheet } from "./Sheet";
import { categoriesFor, type CategoryType } from "../utils/categories";
import { PAYMENT_METHOD_OPTIONS, type PaymentMethod } from "../utils/paymentMethod";

type TxType = "expense" | "income";

// "Não é gasto": o que é. Fatura e Ignorar não entram; Guardei vira
// transferência pra meta; Entre minhas contas, transferência que mexe no saldo
// sem ser gasto.
type NonExpenseKind = "card_payment" | "saved" | "accounts" | "ignore";

const NON_EXPENSE_OPTIONS: { kind: NonExpenseKind; expense: string; income: string; hint: string }[] = [
  { kind: "card_payment", expense: "Pagamento de fatura", income: "Estorno do cartão", hint: "Não entra: as compras já estão no cartão." },
  { kind: "saved", expense: "Guardei", income: "Resgatei", hint: "Caixinha, investimento ou meta. O saldo bate com o banco e aparece em Guardado." },
  { kind: "accounts", expense: "Entre minhas contas", income: "Veio de outra conta minha", hint: "Mexe no saldo desta conta, mas não é gasto nem receita." },
  { kind: "ignore", expense: "Ignorar", income: "Ignorar", hint: "Não entra no PAR." },
];

interface PreviewRow {
  date: string;
  description: string;
  amount: string;
  transactionType: TxType;
  suggestedCategoryId: string | null;
  isDuplicate: boolean;
  kind: string | null;
  time?: string | null;
  groupKey: string;
  // Pela regra "Sempre assim" ou pelo texto do banco ("PIX ENVIADO").
  paymentMethod?: PaymentMethod | null;
}

interface PreviewGroup {
  key: string;
  name: string;
  transactionType: TxType;
  kind: string | null;
  count: number;
  total: string;
  rowIndexes: number[];
  rule: {
    categoryId: string | null;
    notExpense: boolean;
    paymentMethod?: PaymentMethod | null;
    nonExpenseKind?: NonExpenseKind | null;
    goalId?: string | null;
  } | null;
  // Forma que já veio marcada (regra ou texto do banco).
  paymentMethod?: PaymentMethod | null;
  // Sugestão da IA (a pessoa confirma).
  suggestion?: { categoryId: string | null; notExpense: boolean } | null;
}

interface PdfCheck {
  reconciled: boolean | null;
  difference: string;
  openingBalance: string | null;
  closingBalance: string | null;
  readBy: "ai" | "text";
  unreadLines?: string[];
  bank?: BankId | null;
}

interface PreviewResponse {
  format: "ofx" | "csv" | "pdf" | "bank";
  // Quando veio do banco conectado (Open Finance).
  source?: { itemId: string; accountId: string; label: string; from: string; until: string };
  assumedAllExpenses: boolean;
  rows: PreviewRow[];
  groups: PreviewGroup[];
  pdf: PdfCheck | null;
  ai?: { suggested: number; limitReached: boolean };
}

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
  ownerUserId: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
  emoji: string | null;
  type?: CategoryType;
}

// A resposta de uma pergunta (um nome do extrato).
interface Answer {
  status: "open" | "answered" | "skipped";
  fromRule: boolean;
  categoryId: string | null;
  notExpense: boolean;
  descMode: "all" | "each";
  description: string;
  descriptions: Record<number, string>;
  // Forma de pagamento escolhida pro nome (null = a de cada linha, se houver).
  paymentMethod: PaymentMethod | null;
  // "Sempre assim": guarda a forma pra próxima importação.
  alwaysPayment: boolean;
  // Com notExpense: o que é (e a meta, no "Guardei").
  nonExpenseKind: NonExpenseKind | null;
  goalId: string | null;
}

type Stage = "file" | "questions" | "summary";

interface OpenFinanceStatus {
  configured: boolean;
  allowed: boolean;
  items: {
    itemId: string;
    connectorName: string;
    status: string;
    // Conta corrente lança sozinha nesta conta do PAR. (null = desligado).
    autoAccountId?: string | null;
    accounts: { id: string; label: string; type: "BANK" | "CREDIT"; syncedUntil: string | null; pending?: number }[];
  }[];
}

type BankId = "bradesco" | "nubank" | "bb" | "caixa" | "itau" | "santander" | "inter" | "c6" | "mercadopago" | "picpay" | "outro";

// Bancos com leitura própria (conferida com extrato real) primeiro; os
// outros passam pela leitura geral.
const BANKS: { id: BankId; name: string; own: boolean; match: RegExp }[] = [
  { id: "bradesco", name: "Bradesco", own: true, match: /bradesco/i },
  { id: "nubank", name: "Nubank", own: true, match: /nubank|\bnu\b/i },
  { id: "bb", name: "Banco do Brasil", own: true, match: /banco do brasil|\bbb\b/i },
  { id: "caixa", name: "Caixa", own: true, match: /caixa|\bcef\b/i },
  { id: "itau", name: "Itaú", own: false, match: /ita[uú]/i },
  { id: "santander", name: "Santander", own: false, match: /santander/i },
  { id: "inter", name: "Inter", own: false, match: /\binter\b/i },
  { id: "c6", name: "C6 Bank", own: false, match: /\bc6\b/i },
  { id: "mercadopago", name: "Mercado Pago", own: false, match: /mercado ?pago/i },
  { id: "picpay", name: "PicPay", own: false, match: /picpay/i },
  { id: "outro", name: "Outro", own: false, match: /$^/ },
];
const bankName = (id: BankId | null | undefined) => BANKS.find((bank) => bank.id === id)?.name ?? null;

// O banco de cada conta fica lembrado neste aparelho.
const bankKey = (accountId: string) => `par.importBank.${accountId}`;
function rememberedBank(account: AccountRow | undefined): BankId | null {
  if (!account) return null;
  try {
    const saved = localStorage.getItem(bankKey(account.id)) as BankId | null;
    if (saved && BANKS.some((bank) => bank.id === saved)) return saved;
  } catch {
    // sem armazenamento: cai no palpite pelo nome da conta
  }
  return BANKS.find((bank) => bank.match.test(account.name))?.id ?? null;
}

// Quantos itens as listas do resumo mostram antes do "Ver todos".
const LIST_PREVIEW = 5;

function blankAnswer(group: PreviewGroup): Answer {
  return {
    status: group.rule ? "answered" : "open",
    fromRule: !!group.rule,
    categoryId: group.rule?.categoryId ?? null,
    notExpense: group.rule?.notExpense ?? false,
    descMode: "all",
    description: "",
    descriptions: {},
    paymentMethod: group.rule?.paymentMethod ?? group.paymentMethod ?? null,
    alwaysPayment: true,
    nonExpenseKind: group.rule?.notExpense ? group.rule.nonExpenseKind ?? "ignore" : null,
    goalId: group.rule?.goalId ?? null,
  };
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Primeira importação, em quatro telas:
//   1. arquivo (OFX, CSV ou o PDF do banco, com senha se tiver) e a conta;
//   2. leitura: o PAR. copia as linhas e confere com o saldo do extrato;
//   3. uma pergunta por nome ("PAO DE ACUCAR 1204" -> Mercado), do maior
//      valor pro menor; nomes já respondidos antes não são perguntados;
//   4. resumo do que entrou/saiu e do que fica guardado pra próxima vez.
// Nada é salvo antes do botão final.
export function ImportStatementModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [accountId, setAccountId] = useState("");
  const [bank, setBank] = useState<BankId | null>(null);
  const [stage, setStage] = useState<Stage>("file");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  const [returnToSummary, setReturnToSummary] = useState(false);
  const [showDescription, setShowDescription] = useState(false);
  const [showRows, setShowRows] = useState(false);
  // Linhas de ida e volta que a pessoa mandou não contar.
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  // Listas do resumo mostram os primeiros e abrem inteiras num toque (a
  // janela já rola; lista com rolagem própria dentro dela fica cortada).
  const [showAllUnmatched, setShowAllUnmatched] = useState(false);
  const [showAllRules, setShowAllRules] = useState(false);
  // "Aceitar as sugestões": os nomes sugeridos saem da fila de perguntas
  // (continuam no resumo pra mudar).
  const [acceptedSuggestions, setAcceptedSuggestions] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState<string | null>(null);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [fileName, setFileName] = useState("");
  const [pendingPdf, setPendingPdf] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [isReading, setIsReading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Conectar conta (Pluggy): só aparece pra quem o servidor liberar.
  const [bankLink, setBankStatus] = useState<OpenFinanceStatus | null>(null);
  const [bankBusy, setBankBusy] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiRequest<{ accounts: AccountRow[] }>("/groups/me", { token }),
      apiRequest<CategoryRow[]>("/categories", { token }),
    ])
      .then(([group, categoryRows]) => {
        setAccounts(group.accounts);
        setCategories(categoryRows);
        const mine = group.accounts.find((a) => a.type === "personal" && a.ownerUserId === user?.id);
        const first = mine ?? group.accounts[0];
        setAccountId(first?.id ?? "");
        setBank(rememberedBank(first));
      })
      .catch(() => setError("Não foi possível carregar suas contas."));
    void loadBankStatus();
  }, [token, user?.id]);

  const groupKey = (group: PreviewGroup) => `${group.transactionType}:${group.key}`;

  // Perguntas = nomes que o PAR. ainda não conhece (os de regra já chegam
  // respondidos, mas podem ser mudados no resumo).
  // Primeiro as entradas, depois as saídas (a ordem do servidor já vem assim;
  // aqui garante mesmo que a lista mude).
  const questions = useMemo(
    () =>
      (preview?.groups.filter((group) => !group.rule && !(acceptedSuggestions && group.suggestion)) ?? [])
        .map((group, order) => ({ group, order }))
        .sort((a, b) => Number(b.group.transactionType === "income") - Number(a.group.transactionType === "income") || a.order - b.order)
        .map(({ group }) => group),
    [preview, acceptedSuggestions]
  );
  const suggestedGroups = preview?.groups.filter((group) => !group.rule && group.suggestion) ?? [];
  const incomeQuestions = questions.filter((group) => group.transactionType === "income").length;

  // Ida e volta: mesmo nome, mesmo valor, um entrou e o outro saiu com até 3
  // dias de diferença (ex.: o pai mandou R$ 170 e o filho devolveu). Cada
  // linha entra em um par só.
  const roundTrips = useMemo(() => {
    const pairs: [number, number][] = [];
    if (!preview) return pairs;
    const used = new Set<number>();
    const day = (iso: string) => parseLocalDate(iso).getTime() / 86_400_000;
    preview.rows.forEach((row, i) => {
      if (row.transactionType !== "income" || row.isDuplicate || used.has(i)) return;
      const j = preview.rows.findIndex(
        (other, k) =>
          !used.has(k) &&
          other.transactionType === "expense" &&
          !other.isDuplicate &&
          other.groupKey === row.groupKey &&
          other.amount === row.amount &&
          Math.abs(day(other.date) - day(row.date)) <= 3
      );
      if (j >= 0) {
        used.add(i);
        used.add(j);
        pairs.push([i, j]);
      }
    });
    return pairs;
  }, [preview]);

  function acceptAllSuggestions() {
    setAnswers((all) => {
      const next = { ...all };
      for (const group of suggestedGroups) {
        const key = groupKey(group);
        if (next[key]?.status === "answered") continue;
        next[key] = { ...next[key], status: "answered", fromRule: false, categoryId: group.suggestion!.categoryId, notExpense: group.suggestion!.notExpense };
      }
      return next;
    });
    setAcceptedSuggestions(true);
    setQuestionIndex(0);
    setShowDescription(false);
    if (preview && preview.groups.every((group) => group.rule || group.suggestion)) setStage("summary");
  }

  function startReview(result: PreviewResponse) {
    setPreview(result);
    const initial: Record<string, Answer> = {};
    for (const group of result.groups) initial[`${group.transactionType}:${group.key}`] = blankAnswer(group);
    setAnswers(initial);
    setExcluded(new Set());
    setAcceptedSuggestions(false);
    setQuestionIndex(0);
    setShowDescription(false);
    setStage(result.groups.some((group) => !group.rule) ? "questions" : "summary");
  }

  async function readFile(file: File, pdfPassword?: string) {
    setError(null);
    const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
    if (isPdf && file.size > 4 * 1024 * 1024) {
      setError("Esse PDF é grande demais. Exporte um período menor.");
      return;
    }
    setIsReading(true);
    setFileName(file.name);
    try {
      if (bank) {
        try {
          localStorage.setItem(bankKey(accountId), bank);
        } catch {
          // só conveniência
        }
      }
      const body = isPdf
        ? { pdfBase64: await fileToBase64(file), password: pdfPassword || undefined, bank: bank ?? undefined }
        : { content: await file.text() };
      const result = await apiRequest<PreviewResponse>("/statements/preview", { method: "POST", token, body });
      setPendingPdf(null);
      setPassword("");
      startReview(result);
    } catch (err) {
      if (err instanceof ApiError && (err.code === "pdf_password_needed" || err.code === "pdf_password_wrong")) {
        setPendingPdf(file);
        setError(err.code === "pdf_password_wrong" ? "Senha incorreta. Tente de novo." : null);
      } else {
        setError(err instanceof ApiError ? err.message : "Não foi possível ler esse arquivo.");
      }
    } finally {
      setIsReading(false);
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void readFile(file);
  }

  const current = stage === "questions" ? questions[questionIndex] : undefined;
  const currentAnswer = current ? answers[groupKey(current)] : undefined;
  // O mesmo nome no outro sentido (ex.: o filho mandou e também recebeu).
  const mirror = current ? preview?.groups.find((g) => g.key === current.key && g.transactionType !== current.transactionType) : undefined;
  const currentTrips = current ? roundTrips.filter(([a, b]) => current.rowIndexes.includes(a) || current.rowIndexes.includes(b)) : [];

  function toggleTrip([a, b]: [number, number]) {
    setExcluded((set) => {
      const next = new Set(set);
      if (next.has(a)) {
        next.delete(a);
        next.delete(b);
      } else {
        next.add(a);
        next.add(b);
      }
      return next;
    });
  }

  function patchAnswer(group: PreviewGroup, patch: Partial<Answer>) {
    const key = groupKey(group);
    setAnswers((all) => ({ ...all, [key]: { ...all[key], ...patch } }));
  }

  function goNext() {
    setShowDescription(false);
    setShowRows(false);
    setNewCategoryName(null);
    if (returnToSummary || questionIndex >= questions.length - 1) {
      setReturnToSummary(false);
      setStage("summary");
      return;
    }
    setQuestionIndex((index) => index + 1);
  }

  function goBack() {
    setNewCategoryName(null);
    setShowRows(false);
    if (questionIndex === 0 || returnToSummary) {
      if (returnToSummary) {
        setReturnToSummary(false);
        setStage("summary");
      } else {
        setStage("file");
        setPreview(null);
      }
      return;
    }
    setQuestionIndex((index) => index - 1);
  }

  const [nonExpenseOpen, setNonExpenseOpen] = useState(false);
  const [goals, setGoals] = useState<{ id: string; name: string }[]>([]);

  async function loadGoals() {
    try {
      setGoals((await apiRequest<{ id: string; name: string }[]>("/goals", { token })).map((g) => ({ id: g.id, name: g.name })));
    } catch {
      setGoals([]);
    }
  }

  // "Guardei" sem meta ainda: cria a "Caixinha" (alvo = o valor desse nome,
  // dá pra mudar depois em Metas).
  async function createCaixinha(group: PreviewGroup) {
    try {
      const created = await apiRequest<{ id: string; name: string }>("/goals", {
        method: "POST",
        token,
        body: { name: "Caixinha", targetAmount: Math.max(100, Number(group.total)), emoji: null, photoDataUrl: null, deadline: null },
      });
      setGoals((list) => [...list, { id: created.id, name: created.name }]);
      choose(group, { categoryId: null, notExpense: true, nonExpenseKind: "saved", goalId: created.id });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a Caixinha.");
    }
  }

  function choose(
    group: PreviewGroup,
    patch: { categoryId: string | null; notExpense: boolean; nonExpenseKind?: NonExpenseKind | null; goalId?: string | null }
  ) {
    if (!patch.notExpense) patch = { ...patch, nonExpenseKind: null, goalId: null };
    setNonExpenseOpen(false);
    patchAnswer(group, { ...patch, status: "answered", fromRule: false });
    // Com a descrição aberta a pessoa ainda vai digitar; senão, próxima.
    if (!showDescription) goNext();
  }

  function editFromSummary(group: PreviewGroup) {
    let index = questions.indexOf(group);
    if (index === -1) {
      // Nome que veio de regra: vira pergunta só pra essa edição.
      setPreview((p) => (p ? { ...p, groups: p.groups.map((g) => (g === group ? { ...g, rule: null } : g)) } : p));
      index = questions.filter((q) => preview!.groups.indexOf(q) < preview!.groups.indexOf(group)).length;
    }
    setQuestionIndex(index);
    setReturnToSummary(true);
    setShowDescription(false);
    setStage("questions");
  }

  async function createCategory(group: PreviewGroup) {
    const name = newCategoryName?.trim();
    if (!name) return;
    try {
      const created = await apiRequest<CategoryRow>("/categories", {
        method: "POST",
        token,
        body: { name, type: group.transactionType },
      });
      setCategories((list) => [...list, created]);
      setNewCategoryName(null);
      choose(group, { categoryId: created.id, notExpense: false });
    } catch (err) {
      const existing = categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (err instanceof ApiError && err.status === 409 && existing) {
        setNewCategoryName(null);
        choose(group, { categoryId: existing.id, notExpense: false });
        return;
      }
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a categoria.");
    }
  }

  function flipTypes() {
    setPreview((p) => {
      if (!p) return p;
      const flip = (t: TxType): TxType => (t === "expense" ? "income" : "expense");
      const groups = p.groups.map((g) => ({ ...g, transactionType: flip(g.transactionType) }));
      setAnswers((all) => {
        const next: Record<string, Answer> = {};
        for (const g of p.groups) next[`${flip(g.transactionType)}:${g.key}`] = all[`${g.transactionType}:${g.key}`];
        return next;
      });
      return { ...p, assumedAllExpenses: false, rows: p.rows.map((r) => ({ ...r, transactionType: flip(r.transactionType) })), groups };
    });
  }

  // O que vai ser salvo: linhas novas (ou repetidas, se a pessoa quiser),
  // tirando os nomes marcados como "Não é gasto".
  const plan = useMemo(() => {
    if (!preview) return null;
    const items: {
      description: string;
      amount: number;
      transactionType: TxType;
      occurredAt: string;
      categoryId: string | null;
      paymentMethod: PaymentMethod | null;
      transfer?: { kind: "goal"; goalId: string } | { kind: "accounts" };
    }[] = [];
    let incoming = 0;
    let outgoing = 0;
    let skippedNotExpense = 0;
    let skippedRoundTrip = 0;
    // Não conciliado: linhas que vão entrar sem categoria nenhuma.
    const unmatched: { index: number; group: PreviewGroup | null; description: string }[] = [];
    const answeredByRow = new Map<number, { group: PreviewGroup; answer: Answer }>();
    for (const group of preview.groups) {
      const answer = answers[groupKey(group)];
      if (answer) for (const index of group.rowIndexes) answeredByRow.set(index, { group, answer });
    }
    preview.rows.forEach((row, index) => {
      if (row.isDuplicate && !includeDuplicates) return;
      if (excluded.has(index)) {
        skippedRoundTrip++;
        return;
      }
      const entry = answeredByRow.get(index);
      const answer = entry?.answer;
      // Guardei (com meta) e Entre minhas contas entram como transferência;
      // fatura e ignorar não entram.
      const transfer =
        answer?.status === "answered" && answer.notExpense
          ? answer.nonExpenseKind === "saved" && answer.goalId
            ? ({ kind: "goal", goalId: answer.goalId } as const)
            : answer.nonExpenseKind === "accounts"
            ? ({ kind: "accounts" } as const)
            : null
          : null;
      if (answer?.status === "answered" && answer.notExpense && !transfer) {
        skippedNotExpense++;
        return;
      }
      if (transfer) {
        items.push({
          description: row.description,
          amount: Number(row.amount),
          transactionType: row.transactionType,
          occurredAt: row.date,
          categoryId: null,
          paymentMethod: null,
          transfer,
        });
        return;
      }
      const custom =
        answer?.descMode === "each" ? answer.descriptions[index]?.trim() : answer?.description.trim();
      const categoryId = answer?.status === "answered" ? answer.categoryId : row.suggestedCategoryId;
      const amount = Number(row.amount);
      if (row.transactionType === "income") incoming += amount;
      else outgoing += amount;
      if (!categoryId) unmatched.push({ index, group: entry?.group ?? null, description: custom || row.description });
      items.push({
        description: custom || row.description,
        amount,
        transactionType: row.transactionType,
        occurredAt: row.date,
        categoryId: categoryId ?? null,
        paymentMethod: answer?.paymentMethod ?? row.paymentMethod ?? null,
      });
    });
    const rules = preview.groups
      .map((group) => ({ group, answer: answers[groupKey(group)] }))
      .filter(
        ({ answer }) =>
          answer &&
          !answer.fromRule &&
          ((answer.status === "answered" && (answer.notExpense || answer.categoryId)) ||
            (answer.alwaysPayment && answer.paymentMethod !== null))
      )
      .map(({ group, answer }) => ({
        key: group.key,
        // Nome digitado pra todos (o banco corta nomes compridos) fica guardado
        // e aparece assim nas próximas importações.
        label: (answer.descMode === "all" && answer.description.trim()) || group.name,
        categoryId: answer.status === "answered" ? answer.categoryId : null,
        notExpense: answer.status === "answered" && answer.notExpense,
        paymentMethod: answer.alwaysPayment ? answer.paymentMethod : null,
        nonExpenseKind: answer.status === "answered" && answer.notExpense ? answer.nonExpenseKind : null,
        goalId: answer.status === "answered" && answer.notExpense && answer.nonExpenseKind === "saved" ? answer.goalId : null,
      }));
    const withoutCategory = unmatched.length;
    return { items, rules, incoming, outgoing, skippedNotExpense, skippedRoundTrip, withoutCategory, unmatched };
  }, [preview, answers, includeDuplicates, excluded]);


  const duplicateCount = preview?.rows.filter((row) => row.isDuplicate).length ?? 0;
  const unreadLines = preview?.pdf?.unreadLines ?? [];

  async function loadBankStatus() {
    try {
      setBankStatus(await apiRequest<OpenFinanceStatus>("/open-finance/status", { token }));
    } catch {
      setBankStatus(null);
    }
  }

  // Abre a janela do Pluggy com um token de 30 min gerado no servidor (a chave
  // secreta nunca vem pro navegador). No fim, o servidor confere que a conexão
  // é mesmo desta pessoa antes de guardar.
  async function connectBank() {
    setError(null);
    setBankBusy("connect");
    try {
      const { accessToken } = await apiRequest<{ accessToken: string }>("/open-finance/connect-token", { method: "POST", token, body: {} });
      const { PluggyConnect } = await import("pluggy-connect-sdk");
      const widget = new PluggyConnect({
        connectToken: accessToken,
        includeSandbox: import.meta.env.DEV,
        language: "pt",
        onSuccess: async ({ item }) => {
          try {
            await apiRequest("/open-finance/items", { method: "POST", token, body: { itemId: item.id } });
            showToast("Conta conectada", { description: "Agora é só buscar os lançamentos." });
            await loadBankStatus();
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Não foi possível guardar a conexão.");
          }
        },
        onError: ({ message }) => setError(`A conexão não terminou: ${message}`),
      });
      await widget.init();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível abrir a conexão com o banco.");
    } finally {
      setBankBusy(null);
    }
  }

  async function fetchFromBank(itemId: string, accountId: string, label: string) {
    setError(null);
    setBankBusy(accountId);
    setFileName(label);
    try {
      const result = await apiRequest<PreviewResponse>(`/open-finance/items/${encodeURIComponent(itemId)}/preview`, {
        method: "POST",
        token,
        body: { accountId },
      });
      if (result.rows.length === 0) {
        showToast("Nada novo nessa conta", { variant: "info", description: "Não há lançamentos desde a última busca." });
        return;
      }
      startReview(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível buscar os lançamentos.");
    } finally {
      setBankBusy(null);
    }
  }

  // Pede pro banco atualizar agora. Quando o Pluggy terminar, os lançamentos
  // novos aparecem aqui e no sininho.
  async function refreshBank(itemId: string) {
    setError(null);
    setBankBusy(`refresh:${itemId}`);
    try {
      const result = await apiRequest<{ imported?: number }>(`/open-finance/items/${encodeURIComponent(itemId)}/refresh`, { method: "POST", token });
      if (result?.imported) {
        showToast(`${result.imported} ${result.imported === 1 ? "lançamento entrou" : "lançamentos entraram"} no seu saldo`, {
          description: "O que eu não sei a categoria está no sininho.",
        });
        window.dispatchEvent(new Event(DATA_CHANGED_EVENT));
        window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
      } else {
        showToast("Nada novo no banco por enquanto", {
          variant: "info",
          description: "O banco pode levar alguns minutos pra mandar. O PAR. confere de novo sozinho quando você abrir o app.",
        });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível pedir a atualização.");
    } finally {
      setBankBusy(null);
    }
  }

  async function chooseAutoAccount(itemId: string, autoAccountId: string) {
    setError(null);
    setBankBusy(`auto:${itemId}`);
    try {
      await apiRequest(`/open-finance/items/${encodeURIComponent(itemId)}/auto`, { method: "POST", token, body: { accountId: autoAccountId } });
      setBankStatus((status) =>
        status ? { ...status, items: status.items.map((entry) => (entry.itemId === itemId ? { ...entry, autoAccountId } : entry)) } : status
      );
      showToast("Pronto", { description: "Os próximos lançamentos da conta corrente entram nessa conta." });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível trocar a conta.");
    } finally {
      setBankBusy(null);
    }
  }

  async function disconnectBank(itemId: string) {
    setBankBusy(itemId);
    try {
      await apiRequest(`/open-finance/items/${encodeURIComponent(itemId)}`, { method: "DELETE", token });
      await loadBankStatus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível desconectar.");
    } finally {
      setBankBusy(null);
    }
  }

  async function handleSave() {
    if (!plan || !accountId || (plan.items.length === 0 && plan.rules.length === 0)) return;
    setIsSaving(true);
    setError(null);
    try {
      const result = await apiRequest<{ created: number; rulesSaved: number }>("/statements/commit", {
        method: "POST",
        token,
        body: { accountId, items: plan.items, rules: plan.rules },
      });
      const n = result.created;
      showToast(
        `${n} lançamento${n === 1 ? "" : "s"} importado${n === 1 ? "" : "s"}` +
          (result.rulesSaved > 0 ? ` · ${result.rulesSaved} nome${result.rulesSaved === 1 ? "" : "s"} guardado${result.rulesSaved === 1 ? "" : "s"}` : "")
      );
      // Veio do banco conectado: a próxima busca começa daqui.
      if (preview?.source) {
        await apiRequest(`/open-finance/items/${encodeURIComponent(preview.source.itemId)}/synced`, {
          method: "POST",
          token,
          body: { accountId: preview.source.accountId, until: preview.source.until },
        }).catch(() => undefined);
      }
      onImported();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível importar.");
      setIsSaving(false);
    }
  }

  function categoryLabel(id: string | null) {
    const category = categories.find((c) => c.id === id);
    return category ? `${category.emoji ? `${category.emoji} ` : ""}${category.name}` : "Sem categoria";
  }

  function answerLabel(answer: Answer | undefined, type: TxType) {
    if (!answer || answer.status !== "answered") return "Sem categoria";
    if (answer.notExpense) {
      const option = NON_EXPENSE_OPTIONS.find((o) => o.kind === answer.nonExpenseKind);
      if (option?.kind === "saved") {
        const goal = goals.find((g) => g.id === answer.goalId);
        return `${type === "income" ? option.income : option.expense}${goal ? ` · ${goal.name}` : ""}`;
      }
      if (option) return type === "income" ? option.income : option.expense;
      return type === "income" ? "Não é entrada" : "Não é gasto";
    }
    return categoryLabel(answer.categoryId);
  }

  // Entrada só com categorias de receita; saída só com as de despesa.
  const orderedCategories = (type: TxType) => categoriesFor(categories, type);

  const readBank = bankName(preview?.pdf?.bank);
  const chosenOwn = BANKS.find((b) => b.id === bank)?.own ?? false;
  // Escolheu um banco com leitura própria mas o PDF tem cara de outro.
  const bankMismatch = preview?.pdf && chosenOwn && preview.pdf.bank !== bank;
  // O saldo do extrato só serve pra conferir: não aparece e não é importado.
  const pdfBanner = preview?.pdf && (
    <p className={`import-check ${preview.pdf.reconciled === false ? "warn" : preview.pdf.reconciled ? "ok" : ""}`}>
      {preview.pdf.reconciled === true && (
        <>
          <Icon name="check" /> Conferido com o extrato{readBank ? ` (${readBank})` : ""}: nenhum lançamento ficou de fora.
        </>
      )}
      {preview.pdf.reconciled === false && (
        <>
          A soma dos lançamentos não bate com o extrato (diferença de {formatCurrency(Number(preview.pdf.difference))}). O que não
          bateu está em “Não conciliado” no final.
        </>
      )}
      {preview.pdf.reconciled === null && <>O extrato não mostra saldo inicial e final, então não deu pra conferir a soma.</>}
      {bankMismatch && (
        <>
          {" "}
          Esse PDF não tem a cara de extrato do {bankName(bank)}
          {readBank ? `; li como ${readBank}` : "; usei a leitura geral"}. Confira os valores.
        </>
      )}
    </p>
  );

  const repeatedGroups = preview?.groups.filter((group) => group.count > 1) ?? [];

  return (
    <Sheet onClose={onClose} className="import-panel" labelledBy="import-title">
      <div className="import-head">
        <h1 id="import-title">Importar extrato</h1>
        {stage === "questions" && questions.length > 0 && (
          <span className="import-progress">
            {questionIndex < incomeQuestions
              ? `Entradas · ${questionIndex + 1} de ${incomeQuestions}`
              : `Saídas · ${Math.min(questionIndex - incomeQuestions + 1, questions.length - incomeQuestions)} de ${questions.length - incomeQuestions}`}
          </span>
        )}
      </div>

      {stage === "file" && (
        <>
          <p className="card-subtitle">
            Traga o extrato do banco. O PAR. lê, pergunta o que é cada nome e só salva o que você confirmar.
          </p>
          <label className="import-account" htmlFor="import-account">
            De qual conta é esse extrato?
            <select
              id="import-account"
              value={accountId}
              onChange={(event) => {
                setAccountId(event.target.value);
                setBank(rememberedBank(accounts.find((a) => a.id === event.target.value)));
              }}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.emoji ? `${account.emoji} ` : ""}
                  {account.name}
                </option>
              ))}
            </select>
          </label>

          <label className="import-account" htmlFor="import-bank">
            De qual banco?
            <select id="import-bank" value={bank ?? ""} onChange={(event) => setBank((event.target.value || null) as BankId | null)}>
              <option value="">Escolha o banco</option>
              {BANKS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            <small className="import-bank-note">
              {bank && !BANKS.find((b) => b.id === bank)?.own
                ? `O ${bankName(bank) === "Outro" ? "extrato" : `PDF do ${bankName(bank)}`} passa pela leitura geral e é conferido com o saldo quando ele aparece. OFX ou CSV do banco lê certinho.`
                : bank === "caixa"
                  ? "Caixa tem leitura própria, mas ainda não foi testada com um extrato real: confira os valores."
                  : "Bradesco, Nubank e Banco do Brasil têm leitura própria, testada com extrato real e conferida com o saldo."}
            </small>
          </label>

          {pendingPdf ? (
            <form
              className="import-password"
              onSubmit={(event) => {
                event.preventDefault();
                void readFile(pendingPdf, password);
              }}
            >
              <strong>
                <Icon name="lock" /> {pendingPdf.name} tem senha
              </strong>
              <small>
                {bank === "c6"
                  ? "No C6, a senha são os 4 últimos dígitos do cartão físico."
                  : "Geralmente são os primeiros dígitos do CPF."}{" "}
                A senha só abre o arquivo e não fica guardada.
              </small>
              <PasswordInput
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Senha do PDF"
                autoFocus
                aria-label="Senha do PDF"
              />
              <div className="modal-actions">
                <button type="button" className="btn btn-outline" onClick={() => setPendingPdf(null)} disabled={isReading}>
                  Outro arquivo
                </button>
                <button type="submit" className="btn btn-primary" disabled={isReading || !password}>
                  {isReading ? "Abrindo..." : "Abrir"}
                </button>
              </div>
            </form>
          ) : (
            <div
              className={`import-drop${isDragging ? " dragging" : ""}`}
              onDragOver={(event) => {
                event.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={onDrop}
            >
              <span className="import-drop-icon">
                <Icon name="upload" />
              </span>
              <strong>{isReading ? `Lendo ${fileName}...` : "Solte o arquivo aqui"}</strong>
              <small>
                {isReading
                  ? "Copiando data, nome e valor de cada linha e conferindo com o saldo."
                  : "PDF do extrato (pode ter senha), OFX ou CSV, do app ou do site do banco"}
              </small>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => inputRef.current?.click()} disabled={isReading}>
                Escolher PDF ou arquivo
              </button>
              <input
                ref={inputRef}
                id="import-file"
                type="file"
                accept="application/pdf,.pdf,.ofx,.qfx,.csv,.txt,text/csv"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void readFile(file);
                  event.target.value = "";
                }}
              />
            </div>
          )}
          {bankLink?.allowed ? (
            <div className="import-connect is-live">
              <div className="import-connect-head">
                <span className="import-connect-icon">
                  <Icon name="bank" />
                </span>
                <div>
                  <strong>Conta conectada (Open Finance)</strong>
                  <small>Busca os lançamentos direto do banco, sem baixar arquivo. Passam pelas mesmas perguntas.</small>
                </div>
              </div>
              {bankLink.items.map((item) => (
                <div key={item.itemId} className="import-bank-item">
                  <div className="import-bank-item-head">
                    <strong>{item.connectorName}</strong>
                    {item.status !== "UPDATED" && <small className="import-bank-status">{item.status === "UNAVAILABLE" ? "sem resposta do banco" : item.status.toLowerCase()}</small>}
                    <button type="button" className="link-button" disabled={bankBusy !== null} onClick={() => void refreshBank(item.itemId)}>
                      {bankBusy === `refresh:${item.itemId}` ? "Pedindo..." : "Atualizar agora"}
                    </button>
                    <button type="button" className="link-button" disabled={bankBusy !== null} onClick={() => void disconnectBank(item.itemId)}>
                      Desconectar
                    </button>
                  </div>
                  {item.autoAccountId && item.accounts.some((account) => account.type === "BANK") && (
                    <label className="import-bank-auto">
                      <span>
                        <Icon name="check" /> Conta corrente lança sozinha no saldo. Só pergunto a categoria do que eu não conheço, no sininho.
                      </span>
                      <select
                        aria-label="Conta do PAR. em que a conta corrente lança"
                        value={item.autoAccountId}
                        disabled={bankBusy !== null}
                        onChange={(event) => void chooseAutoAccount(item.itemId, event.target.value)}
                      >
                        {accounts.map((option) => (
                          <option key={option.id} value={option.id}>
                            Entra em: {option.emoji ? `${option.emoji} ` : ""}
                            {option.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {item.accounts.filter((account) => !(item.autoAccountId && account.type === "BANK")).map((account) => (
                    <button
                      key={account.id}
                      type="button"
                      className="btn btn-outline btn-sm import-bank-account"
                      disabled={bankBusy !== null || isReading}
                      onClick={() => void fetchFromBank(item.itemId, account.id, account.label)}
                    >
                      {bankBusy === account.id ? "Buscando..." : `Buscar lançamentos · ${account.label}`}
                      {!!account.pending && bankBusy !== account.id && (
                        <span className="import-bank-new">{account.pending} {account.pending === 1 ? "novo" : "novos"}</span>
                      )}
                      {account.syncedUntil && (
                        <small> (até {parseLocalDate(account.syncedUntil).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })})</small>
                      )}
                    </button>
                  ))}
                </div>
              ))}
              <button type="button" className="btn btn-primary btn-sm" disabled={bankBusy !== null} onClick={() => void connectBank()}>
                {bankBusy === "connect" ? "Abrindo..." : bankLink.items.length > 0 ? "Conectar outra conta" : "Conectar conta"}
              </button>
            </div>
          ) : (
            <div className="import-connect">
              <span className="import-connect-icon">
                <Icon name="bank" />
              </span>
              <div>
                <strong>Conectar conta</strong>
                <small>Os lançamentos entram sozinhos, sem baixar nada (Open Finance).</small>
              </div>
              <span className="pill-soon">Em breve</span>
            </div>
          )}
        </>
      )}

      {stage === "questions" && current && currentAnswer && (
        <>
          {questionIndex === 0 && !returnToSummary && pdfBanner}
          {questionIndex === 0 && !returnToSummary && !acceptedSuggestions && suggestedGroups.length > 0 && (
            <div className="import-suggest">
              <p>
                <Icon name="check" /> O PAR. sugeriu a categoria de <strong>{suggestedGroups.length}</strong> de {questions.length} nomes.
              </p>
              <button type="button" className="btn btn-primary btn-sm" onClick={acceptAllSuggestions}>
                Aceitar as sugestões e responder só {questions.length - suggestedGroups.length === 0 ? "o resumo" : `os outros ${questions.length - suggestedGroups.length}`}
              </button>
              <small>Dá pra mudar qualquer uma no resumo. Ou siga as perguntas: a sugestão vem marcada.</small>
            </div>
          )}
          {questionIndex === 0 && !returnToSummary && preview?.ai?.limitReached && (
            <p className="import-note">Você usou as importações com IA deste mês, então desta vez não há sugestões. Elas voltam no dia 1º.</p>
          )}
          {questionIndex === 0 && !returnToSummary && (
            <p className="import-summary">
              <strong>{preview!.rows.length}</strong> lançamentos em {fileName} viraram <strong>{preview!.groups.length}</strong>{" "}
              nomes
              {repeatedGroups.length > 0 && (
                <>
                  {" "}
                  ({repeatedGroups.length} se repetem: {repeatedGroups.reduce((total, group) => total + group.count, 0)} lançamentos
                  respondidos de uma vez)
                </>
              )}
              {duplicateCount > 0 && <> · {duplicateCount} já estavam no app</>}
              {preview!.groups.length > questions.length && (
                <> · {preview!.groups.length - questions.length} nomes o PAR. já conhecia</>
              )}
            </p>
          )}
          <div className="import-question">
            {questionIndex === incomeQuestions && incomeQuestions > 0 && !returnToSummary && (
              <p className="import-phase">
                <Icon name="check" /> Entradas prontas. Agora as saídas: {questions.length - incomeQuestions} nome
                {questions.length - incomeQuestions === 1 ? "" : "s"}.
              </p>
            )}
            <span className="import-question-tags">
              <span className={`import-question-type ${current.transactionType}`}>
                {current.transactionType === "income" ? "Entrou" : "Saiu"}
              </span>
              {current.kind && <span className="import-question-kind">{current.kind}</span>}
            </span>
            <h2 className="import-question-name">{current.name}</h2>
            {current.count > 1 ? (
              <button
                type="button"
                className="import-question-meta import-rows-toggle"
                aria-expanded={showRows}
                onClick={() => setShowRows((open) => !open)}
              >
                {current.count} vezes com esse nome ·{" "}
                <strong className={`transaction-amount ${current.transactionType}`}>{formatCurrency(Number(current.total))}</strong>
                <span className={`import-rows-chevron${showRows ? " open" : ""}`} aria-hidden="true">
                  <Icon name="chevron" />
                </span>
                <span className="sr-only">{showRows ? "Esconder" : "Ver"} cada lançamento</span>
              </button>
            ) : (
              <p className="import-question-meta">
                {parseLocalDate(preview!.rows[current.rowIndexes[0]].date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}
                {preview!.rows[current.rowIndexes[0]].time && ` às ${preview!.rows[current.rowIndexes[0]].time}`} · 1 vez com esse nome ·{" "}
                <strong className={`transaction-amount ${current.transactionType}`}>{formatCurrency(Number(current.total))}</strong>
              </p>
            )}
            {showRows && current.count > 1 && (
              <ul className="import-rows-detail">
                {current.rowIndexes.map((index) => {
                  const row = preview!.rows[index];
                  return (
                    <li key={index}>
                      <span>
                        {parseLocalDate(row.date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}
                        {row.time && ` às ${row.time}`}
                        {row.kind && <small> · {row.kind}</small>}
                        {excluded.has(index) && <small> · ida e volta, não conta</small>}
                      </span>
                      <strong className={`transaction-amount ${row.transactionType}`}>{formatCurrency(Number(row.amount))}</strong>
                    </li>
                  );
                })}
              </ul>
            )}
            {mirror && (
              <div className="import-mirror">
                <p>
                  <strong>{current.name}</strong> aparece nos dois sentidos este mês:
                </p>
                <ul>
                  {(current.transactionType === "income" ? [current, mirror] : [mirror, current]).map((g) => (
                      <li key={g.transactionType}>
                        <span className={`import-question-type ${g.transactionType}`}>{g.transactionType === "income" ? "Entrou" : "Saiu"}</span>
                        {g.count}× · <strong className={`transaction-amount ${g.transactionType}`}>{formatCurrency(Number(g.total))}</strong>
                        {g === current && <small> (esta pergunta)</small>}
                      </li>
                  ))}
                </ul>
                {(() => {
                  const inc = Number((current.transactionType === "income" ? current : mirror).total);
                  const out = Number((current.transactionType === "expense" ? current : mirror).total);
                  const net = inc - out;
                  return (
                    <p className="import-mirror-net">
                      {net === 0
                        ? "No mês, o que entrou e o que saiu se anulam."
                        : net > 0
                          ? `No mês, entrou ${formatCurrency(net)} a mais do que saiu.`
                          : `No mês, saiu ${formatCurrency(-net)} a mais do que entrou.`}{" "}
                      Aqui você responde só o que {current.transactionType === "income" ? "entrou" : "saiu"}; o outro lado é outra pergunta.
                    </p>
                  );
                })()}
                {currentTrips.map((trip) => {
                  const row = preview!.rows[trip[0]];
                  const off = excluded.has(trip[0]);
                  return (
                    <label key={trip.join("-")} className="import-trip">
                      <input type="checkbox" checked={off} onChange={() => toggleTrip(trip)} />
                      <span>
                        {formatCurrency(Number(row.amount))} entrou e voltou (
                        {parseLocalDate(preview!.rows[trip[0]].date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} e{" "}
                        {parseLocalDate(preview!.rows[trip[1]].date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}).
                        Não contar essa ida e volta
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="import-payment">
              <p className="import-question-ask">{current.transactionType === "income" ? "Como recebeu?" : "Como foi pago?"}</p>
              <div className="chip-row" role="group" aria-label="Forma de pagamento">
                {PAYMENT_METHOD_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`filter-chip${currentAnswer.paymentMethod === option.value ? " active" : ""}`}
                    aria-pressed={currentAnswer.paymentMethod === option.value}
                    onClick={() =>
                      patchAnswer(current, {
                        paymentMethod: currentAnswer.paymentMethod === option.value ? null : option.value,
                      })
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {currentAnswer.paymentMethod && (
                <label className="checkbox-field import-always">
                  <input
                    type="checkbox"
                    checked={currentAnswer.alwaysPayment}
                    onChange={(e) => patchAnswer(current, { alwaysPayment: e.target.checked })}
                  />
                  Sempre assim (na próxima importação já vem marcado)
                </label>
              )}
            </div>
            <p className="import-question-ask">O que é isso?</p>
            {current.suggestion && currentAnswer.status !== "answered" && (
              <p className="import-hint">
                Sugestão do PAR.:{" "}
                <strong>
                  {current.suggestion.notExpense
                    ? current.transactionType === "income"
                      ? "Não é entrada"
                      : "Não é gasto"
                    : categoryLabel(current.suggestion.categoryId)}
                </strong>
                . Toque pra confirmar ou escolha outra.
              </p>
            )}
            <div className="chip-row import-chips">
              {orderedCategories(current.transactionType).map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className={`import-chip${
                    currentAnswer.status === "answered" && !currentAnswer.notExpense && currentAnswer.categoryId === category.id ? " active" : ""
                  }${
                    currentAnswer.status !== "answered" && current.suggestion && !current.suggestion.notExpense && current.suggestion.categoryId === category.id
                      ? " suggested"
                      : ""
                  }`}
                  onClick={() => choose(current, { categoryId: category.id, notExpense: false })}
                >
                  {category.emoji ? `${category.emoji} ` : ""}
                  {category.name}
                </button>
              ))}
              <button
                type="button"
                className={`import-chip is-not${currentAnswer.status === "answered" && currentAnswer.notExpense ? " active" : ""}${
                  currentAnswer.status !== "answered" && current.suggestion?.notExpense ? " suggested" : ""
                }`}
                onClick={() => {
                  setNonExpenseOpen((open) => !open);
                  void loadGoals();
                }}
                aria-expanded={nonExpenseOpen}
                title="Fatura do cartão, caixinha, transferência entre suas contas"
              >
                {current.transactionType === "income" ? "Não é entrada" : "Não é gasto"}
              </button>
              {newCategoryName === null ? (
                <button type="button" className="import-chip is-new" onClick={() => setNewCategoryName("")}>
                  + Nova categoria
                </button>
              ) : (
                <form
                  className="import-new-category"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void createCategory(current);
                  }}
                >
                  <input
                    value={newCategoryName}
                    onChange={(event) => setNewCategoryName(event.target.value)}
                    placeholder="Nome da categoria"
                    maxLength={40}
                    autoFocus
                    aria-label="Nome da nova categoria"
                  />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!newCategoryName.trim()}>
                    Criar
                  </button>
                </form>
              )}
            </div>
            {nonExpenseOpen && (
              <div className="import-nonexpense" role="group" aria-label="O que é">
                {NON_EXPENSE_OPTIONS.map((option) => {
                  const label = current.transactionType === "income" ? option.income : option.expense;
                  const active = currentAnswer.status === "answered" && currentAnswer.notExpense && currentAnswer.nonExpenseKind === option.kind;
                  if (option.kind === "saved") {
                    return (
                      <div key={option.kind} className={`import-nonexpense-option${active ? " active" : ""}`}>
                        <strong>{label}</strong>
                        <small>{option.hint}</small>
                        <div className="chip-row">
                          {goals.map((goal) => (
                            <button
                              key={goal.id}
                              type="button"
                              className={`filter-chip${active && currentAnswer.goalId === goal.id ? " active" : ""}`}
                              onClick={() => choose(current, { categoryId: null, notExpense: true, nonExpenseKind: "saved", goalId: goal.id })}
                            >
                              {goal.name}
                            </button>
                          ))}
                          <button type="button" className="filter-chip" onClick={() => void createCaixinha(current)}>
                            + Nova: Caixinha
                          </button>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={option.kind}
                      type="button"
                      className={`import-nonexpense-option${active ? " active" : ""}`}
                      onClick={() => choose(current, { categoryId: null, notExpense: true, nonExpenseKind: option.kind })}
                    >
                      <strong>{label}</strong>
                      <small>{option.hint}</small>
                    </button>
                  );
                })}
              </div>
            )}

            {!showDescription ? (
              <button type="button" className="link-button" onClick={() => setShowDescription(true)}>
                + Nome completo ou descrição (opcional)
              </button>
            ) : (
              <div className="import-description">
                <small className="import-hint">
                  O banco às vezes corta o nome. Digite o nome inteiro e o PAR. usa ele nas próximas importações.
                </small>
                {current.count > 1 && (
                  <div className="segmented" role="tablist">
                    {(["all", "each"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="tab"
                        aria-selected={currentAnswer.descMode === mode}
                        className={`segmented-option${currentAnswer.descMode === mode ? " active" : ""}`}
                        onClick={() => patchAnswer(current, { descMode: mode })}
                      >
                        {mode === "all" ? "Uma pra todos" : "Uma pra cada"}
                      </button>
                    ))}
                  </div>
                )}
                {currentAnswer.descMode === "all" || current.count === 1 ? (
                  <input
                    value={currentAnswer.description}
                    onChange={(event) => patchAnswer(current, { description: event.target.value })}
                    placeholder={current.name}
                    maxLength={120}
                    aria-label="Descrição"
                  />
                ) : (
                  <ul className="import-each">
                    {current.rowIndexes.map((index) => {
                      const row = preview!.rows[index];
                      return (
                        <li key={index}>
                          <span>
                            {parseLocalDate(row.date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ·{" "}
                            {formatCurrency(Number(row.amount))}
                          </span>
                          <input
                            value={currentAnswer.descriptions[index] ?? ""}
                            onChange={(event) =>
                              patchAnswer(current, { descriptions: { ...currentAnswer.descriptions, [index]: event.target.value } })
                            }
                            placeholder={row.description}
                            maxLength={120}
                            aria-label={`Descrição de ${row.date}`}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {stage === "summary" && preview && plan && (
        <>
          {pdfBanner}
          {preview.assumedAllExpenses && (
            <p className="import-note">
              Todos os valores vieram positivos, então tratei tudo como saída.{" "}
              <button type="button" className="link-button" onClick={flipTypes}>
                Inverter entradas e saídas
              </button>
            </p>
          )}
          <div className="import-totals">
            <div>
              <small>Entrou</small>
              <strong className="transaction-amount income">{formatCurrency(plan.incoming)}</strong>
            </div>
            <div>
              <small>Saiu</small>
              <strong className="transaction-amount expense">{formatCurrency(plan.outgoing)}</strong>
            </div>
            <div>
              <small>Lançamentos</small>
              <strong>{plan.items.length}</strong>
            </div>
          </div>
          <p className="import-summary">
            Em <strong>{accounts.find((a) => a.id === accountId)?.name ?? "—"}</strong>
            {plan.skippedNotExpense > 0 && <> · {plan.skippedNotExpense} não entram (não é gasto)</>}
            {plan.skippedRoundTrip > 0 && <> · {plan.skippedRoundTrip} não entram (ida e volta)</>}
            {plan.withoutCategory > 0 && <> · {plan.withoutCategory} entram sem categoria</>}
          </p>
          {duplicateCount > 0 && (
            <label className="import-dup-toggle">
              <input type="checkbox" checked={includeDuplicates} onChange={(event) => setIncludeDuplicates(event.target.checked)} />
              {duplicateCount} {duplicateCount === 1 ? "parece" : "parecem"} já estar no app (mesmo dia, valor e sentido). Importar
              mesmo assim
            </label>
          )}
          {(plan.unmatched.length > 0 || unreadLines.length > 0) && (
            <>
              <h2 className="import-rules-title">
                Não conciliado <span className="import-unmatched-count">{plan.unmatched.length + unreadLines.length}</span>
              </h2>
              <p className="import-hint">
                {plan.unmatched.length > 0 && "Esses entram sem categoria. Toque pra dizer o que é."}
                {plan.unmatched.length > 0 && unreadLines.length > 0 && " "}
                {unreadLines.length > 0 && "As linhas marcadas “não li” estão no PDF mas não viraram lançamento: confira no app do banco."}
              </p>
              <ul className="import-rules import-unmatched import-flat">
                {(showAllUnmatched ? plan.unmatched : plan.unmatched.slice(0, LIST_PREVIEW)).map(({ index, group, description }) => {
                  const row = preview.rows[index];
                  return (
                    <li key={`row-${index}`}>
                      <button type="button" onClick={() => group && editFromSummary(group)} disabled={!group}>
                        <span className="import-rules-name">
                          {description}
                          <small>
                            {parseLocalDate(row.date).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ·{" "}
                            {row.transactionType === "income" ? "entrou" : "saiu"}
                            {row.kind && ` · ${row.kind}`}
                          </small>
                        </span>
                        <span className={`import-rules-answer transaction-amount ${row.transactionType}`}>
                          {formatCurrency(Number(row.amount))}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {(showAllUnmatched || plan.unmatched.length < LIST_PREVIEW ? unreadLines : []).map((line, i) => (
                  <li key={`unread-${i}`} className="import-unread">
                    <span className="import-rules-name">
                      {line}
                      <small>não li</small>
                    </span>
                  </li>
                ))}
              </ul>
              {plan.unmatched.length + unreadLines.length > LIST_PREVIEW && (
                <button type="button" className="link-button import-more" onClick={() => setShowAllUnmatched((all) => !all)}>
                  {showAllUnmatched ? "Mostrar menos" : `Ver todos (${plan.unmatched.length + unreadLines.length})`}
                </button>
              )}
            </>
          )}
          <h2 className="import-rules-title">Guardado pra próxima vez</h2>
          <p className="import-hint">Toque num nome pra mudar a resposta. Na próxima importação o PAR. só pergunta nomes novos.</p>
          <ul className="import-rules import-flat">
            {(showAllRules ? preview.groups : preview.groups.slice(0, LIST_PREVIEW)).map((group) => {
              const answer = answers[groupKey(group)];
              return (
                <li key={groupKey(group)}>
                  <button type="button" onClick={() => editFromSummary(group)}>
                    <span className="import-rules-name">
                      {group.name}
                      <small>
                        {group.transactionType === "income" ? "Entrou" : "Saiu"} · {group.count}× · {formatCurrency(Number(group.total))}
                        {group.kind && ` · ${group.kind}`}
                        {answer?.fromRule && " · já sabia"}
                      </small>
                    </span>
                    <span className={`import-rules-answer${answer?.status === "answered" ? "" : " muted"}`}>
                      → {answerLabel(answer, group.transactionType)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {preview.groups.length > LIST_PREVIEW && (
            <button type="button" className="link-button import-more" onClick={() => setShowAllRules((all) => !all)}>
              {showAllRules ? "Mostrar menos" : `Ver todos (${preview.groups.length})`}
            </button>
          )}
        </>
      )}

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {stage === "questions" && current && (
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={goBack}>
            Voltar
          </button>
          {showDescription ? (
            <button type="button" className="btn btn-primary" onClick={goNext}>
              {currentAnswer?.status === "answered" ? "Próxima" : "Pular"}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                if (currentAnswer?.status !== "answered") patchAnswer(current, { status: "skipped" });
                goNext();
              }}
            >
              Pular
            </button>
          )}
        </div>
      )}

      {stage === "summary" && plan && (
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              if (questions.length > 0) {
                setQuestionIndex(questions.length - 1);
                setStage("questions");
              } else {
                setStage("file");
                setPreview(null);
              }
            }}
            disabled={isSaving}
          >
            Voltar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={isSaving || (plan.items.length === 0 && plan.rules.length === 0)}
          >
            {isSaving ? "Importando..." : plan.items.length > 0 ? `Importar ${plan.items.length}` : "Guardar respostas"}
          </button>
        </div>
      )}
    </Sheet>
  );
}
