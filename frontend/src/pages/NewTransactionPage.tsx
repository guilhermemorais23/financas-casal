import { useCallback, useEffect, useRef, useState, type FormEvent, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Icon } from "../components/Icon";
import { useSwipeDownToClose } from "../hooks/useSwipeDownToClose";
import { useToast } from "../components/ToastProvider";
import { PENDING_ID_PREFIX, saveTransactionInBackground } from "../utils/optimisticTransactions";
import { CategoryPicker } from "../components/CategoryPicker";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { AppLayout } from "../layouts/AppLayout";
import { formatCurrency, todayISO } from "../utils/format";
import {
  PAYMENT_METHOD_OPTIONS,
  readLastPaymentMethod,
  saveLastPaymentMethod,
  type PaymentMethod,
} from "../utils/paymentMethod";
import { frequentCategories, recentDescriptions, rememberEntry, suggestFor } from "../utils/quickEntry";
import {
  readCreditCardPreference,
  resolveCreditCardPreference,
  saveCreditCardPreference,
} from "../utils/creditCardPreference";
import { categoriesFor, defaultCategoryFor, parseTagsInput, type CategoryType } from "../utils/categories";
import { useModules } from "../hooks/useModules";
import { createdTransactionId, fileToReceiptDataUrl, ReceiptFileError } from "../utils/receiptFile";

// Marcações prontas (viram tags no lançamento). Recorrente e Parcelado ligam
// as funções de repetir todo mês e de parcelar no cartão.
const QUICK_TAGS = [
  { key: "essencial", label: "Essencial", icon: "home" },
  { key: "reembolsável", label: "Reembolsável", icon: "coin" },
] as const;
import { parseMoney, toMoneyInput } from "../utils/money";

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
  ownerUserId: string | null;
}

interface MemberRow {
  id: string;
  displayName: string;
}

interface CardOption {
  id: string;
  name: string;
}

// Mesmas opções de parcelas que a tela de Cartões aceita.
const INSTALLMENT_OPTIONS = [1, 2, 3, 4, 6, 12];

interface CategoryRow {
  id: string;
  name: string;
  emoji: string | null;
  type?: CategoryType;
  parentId?: string | null;
}

// "Hoje", "Ontem" ou "15 de dezembro".
function dayWord(date: string): string {
  if (!date) return "Sem data";
  const day = new Date(`${date}T00:00:00`);
  const diff = Math.round((new Date(`${todayISO()}T00:00:00`).getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Ontem";
  return day.toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
}

export function NewTransactionPage() {
  const { user, token } = useAuth();
  // Função Planilha ligada: marcações no lançamento (e subcategorias na lista).
  const sheetOn = useModules()("sheet");
  const [tagsText, setTagsText] = useState("");
  const [quickTags, setQuickTags] = useState<string[]>([]);
  // Comprovante escolhido (já reduzido) -- vai depois que o lançamento for criado.
  const [receipt, setReceipt] = useState<{ dataUrl: string; name: string } | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [isReadingReceipt, setIsReadingReceipt] = useState(false);

  async function handleReceipt(file: File | undefined) {
    if (!file) return;
    setReceiptError(null);
    setIsReadingReceipt(true);
    try {
      setReceipt({ dataUrl: await fileToReceiptDataUrl(file), name: file.name });
    } catch (err) {
      setReceipt(null);
      setReceiptError(err instanceof ReceiptFileError ? err.message : "Não consegui ler esse arquivo.");
    } finally {
      setIsReadingReceipt(false);
    }
  }
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();

  // Fechar sem salvar: volta pra tela de onde veio (ou pro Painel, se abriu
  // direto pelo link). Funciona pelo X, pelo Esc no PC e arrastando o card
  // pra baixo no celular.
  const close = useCallback(() => {
    if (location.key !== "default") navigate(-1);
    else navigate("/dashboard");
  }, [location.key, navigate]);
  const cardRef = useRef<HTMLDivElement>(null);
  useSwipeDownToClose(cardRef, close);
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [close]);

  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);

  // O atalho "Receita" do Painel abre isso com ?tipo=receita; o "Repetir"
  // do extrato manda o lançamento inteiro na URL (utils/quickEntry.ts).
  const [prefill] = useState(() => new URLSearchParams(window.location.search));
  const isRepeat = prefill.get("repetir") === "1";
  const [transactionType, setTransactionType] = useState<"expense" | "income">(() =>
    prefill.get("tipo") === "receita" ? "income" : "expense"
  );
  const [description, setDescription] = useState(() => prefill.get("d") ?? "");
  const [amount, setAmount] = useState(() => (prefill.get("v") ? toMoneyInput(Number(prefill.get("v"))) : ""));
  const [accountId, setAccountId] = useState(() => prefill.get("a") ?? "");
  const [categoryId, setCategoryId] = useState(() => prefill.get("c") ?? "");
  // Depois que a pessoa escolhe a categoria na mão, a sugestão automática
  // não mexe mais nela. O ref deixa a resposta do servidor (que chega
  // depois) saber disso na hora em que chega.
  const [categoryTouched, setCategoryTouchedState] = useState(isRepeat);
  const categoryTouchedRef = useRef(isRepeat);
  function setCategoryTouched(touched: boolean) {
    categoryTouchedRef.current = touched;
    setCategoryTouchedState(touched);
  }
  // A categoria marcada veio de uma sugestão (mostra o selo "sugerida").
  const [categorySuggested, setCategorySuggested] = useState(false);
  const [showMore, setShowMore] = useState(false);
  // No celular: data, conta, quem e como pagou ficam numa linha de resumo.
  const [showDetails, setShowDetails] = useState(false);
  const isDesktop = useIsDesktop();
  const [frequent] = useState(() => frequentCategories(user?.id ?? ""));
  const [knownDescriptions] = useState(() => recentDescriptions(user?.id ?? ""));
  const [payerId, setPayerId] = useState(user?.id ?? "");
  const [occurredAt, setOccurredAt] = useState(() => todayISO());
  // "Dividir" dos Primeiros passos abre já com a divisão ligada.
  const [splitType, setSplitType] = useState<"none" | "equal">(() => (prefill.get("dividir") === "1" ? "equal" : "none"));
  const [isPrivate, setIsPrivate] = useState(false);
  // Vem do "Repetir" (p=) ou é a última forma que a pessoa usou.
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | "">(
    () => (prefill.get("p") as PaymentMethod | null) ?? (user ? readLastPaymentMethod(user.id) : null) ?? ""
  );
  const [isRecurring, setIsRecurring] = useState(false);

  // Crédito -> cartão: na primeira compra no crédito pergunta em qual
  // cartão lançar (ou se é pra não lançar em nenhum); a resposta vira o
  // padrão das próximas, e sempre dá pra trocar aqui mesmo.
  const [cards, setCards] = useState<CardOption[]>([]);
  // null = ainda não respondeu; "none" = não lançar em cartão; senão, o id.
  const [cardChoice, setCardChoice] = useState<string | null>(null);
  const [installments, setInstallments] = useState("1");
  const [isSaving, setIsSaving] = useState(false);
  const [recurringMonths, setRecurringMonths] = useState("12");

  const isIncome = transactionType === "income";
  const isCredit = !isIncome && paymentMethod === "credit";
  // No crédito a compra vai pro cartão: entra na fatura e já conta como gasto.
  const selectedCard = isCredit && cards.length > 0 ? cards.find((card) => card.id === cardChoice) ?? cards[0] : null;
  // O que já foi escolhido lá dentro, pra dar pra conferir sem abrir.
  const moreChosen = [
      isRecurring ? "repete todo mês" : null,
      ...QUICK_TAGS.filter((tag) => quickTags.includes(tag.key)).map((tag) => tag.label.toLowerCase()),
      receipt ? "com comprovante" : null,
      isPrivate ? "privada" : null,
    ]
      .filter(Boolean)
      .join(", ");
  const moreOptionsSummary = moreChosen || "Repetir, marcar, comprovante";
  // A linha de resumo: "Hoje, no Pix" e, embaixo, quem pagou e de qual conta.
  const partner = members.length === 2 ? members.find((m) => m.id !== user?.id)?.displayName : null;
  const payerName = payerId === user?.id ? "Você" : (members.find((m) => m.id === payerId)?.displayName ?? "Alguém");
  const howLabel = selectedCard
    ? `no cartão ${selectedCard.name}${!isRecurring && Number(installments) > 1 ? ` em ${installments}x` : ""}`
    : paymentMethod
      ? { pix: "no Pix", credit: "no crédito", debit: "no débito", cash: "em dinheiro" }[paymentMethod]
      : null;
  const summaryMain = [dayWord(occurredAt), howLabel].filter(Boolean).join(", ");
  const summaryRest = [
    members.length < 2
      ? null
      : splitType === "equal" && !isIncome && !selectedCard
        ? `Dividido ${partner ? `com ${partner}` : "com o grupo"}`
        : `${payerName} ${isIncome ? "recebeu" : "pagou"}`,
    selectedCard ? null : accounts.find((account) => account.id === accountId)?.name,
    moreChosen || null,
  ]
    .filter(Boolean)
    .join(", ");
  // Só a prévia na tela -- a divisão de verdade (com o tratamento exato dos
  // centavos que sobram) é calculada no servidor pelo splitEvenly() quando o
  // lançamento é salvo.
  const parsedAmountPreview = parseMoney(amount);
  const perPersonAmount =
    splitType === "equal" && members.length > 0 && parsedAmountPreview > 0
      ? parsedAmountPreview / members.length
      : null;

  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryEmoji, setNewCategoryEmoji] = useState("");
  const [isSavingCategory, setIsSavingCategory] = useState(false);

  const [error, setError] = useState<string | null>(null);

  // Receita mostra só as categorias de receita (começa com "Receita" marcada);
  // despesa, só as de despesa.
  const typedCategories = useMemo(() => categoriesFor(categories, transactionType), [categories, transactionType]);
  const typedCategoriesRef = useRef(typedCategories);
  typedCategoriesRef.current = typedCategories;
  useEffect(() => {
    if (categories.length === 0) return;
    setCategoryId((current) => {
      if (current && typedCategories.some((category) => category.id === current)) return current;
      return defaultCategoryFor(categories, transactionType);
    });
  }, [categories, typedCategories, transactionType]);

  async function loadCategories() {
    const categoriesRes = await apiRequest<CategoryRow[]>("/categories", { token });
    setCategories(categoriesRes);
    return categoriesRes;
  }

  useEffect(() => {
    async function load() {
      const [groupRes] = await Promise.all([
        apiRequest<{ accounts: AccountRow[]; members: MemberRow[] }>("/groups/me", { token }),
        loadCategories(),
      ]);
      setAccounts(groupRes.accounts);
      setMembers(groupRes.members);
      setAccountId(
        (current) =>
          current ||
          groupRes.accounts.find((a) => a.type === "personal" && a.ownerUserId === user?.id)?.id ||
          groupRes.accounts.find((a) => a.type === "joint")?.id ||
          ""
      );
      setPayerId((current) => current || user?.id || "");
    }
    load();
    apiRequest<CardOption[]>("/cards", { token })
      .then((result) => {
        const options = result.map((card) => ({ id: card.id, name: card.name }));
        setCards(options);
        setCardChoice(
          resolveCreditCardPreference(
            readCreditCardPreference(user?.id ?? ""),
            options.map((card) => card.id)
          )
        );
      })
      .catch(() => setCards([]));
  }, [token, user?.id]);

  // Sugestão do servidor (histórico do grupo e palavras-chave), ~300 ms
  // depois que a pessoa para de digitar. Só pré-seleciona: escolheu na mão,
  // a sugestão não mexe mais.
  const suggestSeq = useRef(0);
  useEffect(() => {
    const text = description.trim();
    if (categoryTouched || text.length < 2) return;
    const timer = window.setTimeout(() => {
      const seq = ++suggestSeq.current;
      apiRequest<{ categoryId: string | null; source: "history" | "keyword" | null }>(
        `/categories/suggest?description=${encodeURIComponent(text)}&type=${transactionType}`,
        { token }
      )
        .then((res) => {
          if (seq !== suggestSeq.current || categoryTouchedRef.current || !res?.categoryId) return;
          const suggested = res.categoryId;
          if (!typedCategoriesRef.current.some((c) => c.id === suggested)) return;
          setCategoryId(suggested);
          setCategorySuggested(true);
        })
        .catch(() => {
          // Sem sugestão: fica a categoria que já estava.
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [description, transactionType, categoryTouched, token]);

  function handleDescriptionChange(value: string) {
    setDescription(value);
    if (categoryTouched) return;
    const suggestion = suggestFor(user?.id ?? "", value);
    if (!suggestion) return;
    if (suggestion.categoryId && typedCategories.some((c) => c.id === suggestion.categoryId)) {
      setCategoryId(suggestion.categoryId);
      setCategorySuggested(true);
    }
    if (suggestion.paymentMethod) setPaymentMethod(suggestion.paymentMethod);
    if (suggestion.accountId && accounts.some((a) => a.id === suggestion.accountId)) setAccountId(suggestion.accountId);
  }

  async function handleAddCategory() {
    if (!newCategoryName.trim()) return;
    setError(null);
    setIsSavingCategory(true);
    try {
      const created = await apiRequest<CategoryRow>("/categories", {
        method: "POST",
        token,
        body: { name: newCategoryName.trim(), emoji: newCategoryEmoji.trim() || null, type: transactionType },
      });
      await loadCategories();
      setCategoryId(created.id);
      setCategoryTouched(true);
      setCategorySuggested(false);
      setNewCategoryName("");
      setNewCategoryEmoji("");
      setIsAddingCategory(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a categoria");
    } finally {
      setIsSavingCategory(false);
    }
  }

  function chooseCard(value: string) {
    setCardChoice(value);
    saveCreditCardPreference(user?.id ?? "", value);
  }

  async function saveCardPurchase(card: CardOption, parsedAmount: number) {
    setIsSaving(true);
    try {
      await apiRequest(`/cards/${card.id}/purchases`, {
        method: "POST",
        token,
        body: {
          description: description.trim(),
          amount: parsedAmount,
          categoryId: categoryId || null,
          buyerId: payerId,
          purchaseDate: occurredAt,
          installments: isRecurring ? 1 : Number(installments),
          ...(isRecurring ? { repeatMonths: Number(recurringMonths) } : {}),
        },
      });
      showToast(`Compra lançada no cartão ${card.name}`, {
        description: isRecurring
          ? `Todo mês por ${recurringMonths} meses, em cada fatura`
          : Number(installments) > 1
            ? `Em ${installments}x, uma parcela por fatura. Já conta como gasto.`
            : "Entrou na fatura e já conta como gasto.",
      });
      navigate("/dashboard");
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? "A fatura desse mês já foi paga. Mude a data ou reabra a fatura em Cartões."
          : err instanceof ApiError
            ? err.message
            : "Não foi possível lançar no cartão"
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const parsedAmount = parseMoney(amount);
    const parsedMonths = Number(recurringMonths);
    if (!description.trim() || !accountId || !payerId || !occurredAt || !(parsedAmount > 0)) {
      setError(
        !(parsedAmount > 0)
          ? "Coloque o valor."
          : !description.trim()
            ? isIncome
              ? "Diga de onde veio."
              : "Diga com o que foi o gasto."
            : "Confira a data, a conta e quem pagou."
      );
      // O que falta pode estar na parte fechada.
      if (!accountId || !payerId || !occurredAt) setShowDetails(true);
      return;
    }
    if (isRecurring && (!Number.isInteger(parsedMonths) || parsedMonths < 2 || parsedMonths > 36)) {
      setError("A repetição precisa ser entre 2 e 36 meses.");
      return;
    }

    if (selectedCard) {
      rememberEntry(user?.id ?? "", {
        description,
        categoryId: categoryId || null,
        accountId,
        paymentMethod: paymentMethod || null,
      });
      saveLastPaymentMethod(user?.id ?? "", "credit");
      await saveCardPurchase(selectedCard, parsedAmount);
      return;
    }

    // Gravação otimista: sai do formulário e mostra o resultado na hora, o POST
    // termina em segundo plano (e oferece "Tentar de novo" se o servidor
    // recusar) -- ver utils/optimisticTransactions.ts.
    const account = accounts.find((a) => a.id === accountId);
    const category = categories.find((c) => c.id === categoryId);
    rememberEntry(user?.id ?? "", {
      description,
      categoryId: categoryId || null,
      accountId,
      paymentMethod: paymentMethod || null,
    });
    const allTags = [...new Set([...quickTags, ...(sheetOn ? parseTagsInput(tagsText) : [])])].slice(0, 10);
    const payload = {
      description: description.trim(),
      amount: parsedAmount,
      accountId,
      categoryId: categoryId || null,
      payerId,
      transactionType,
      occurredAt,
      splitType: isIncome ? "none" : splitType,
      isPrivate: isIncome ? false : isPrivate,
      paymentMethod: paymentMethod || null,
      recurringMonths: isRecurring ? parsedMonths : null,
      ...(allTags.length > 0 ? { tags: allTags } : {}),
    };
    saveTransactionInBackground({
      token,
      userId: user?.id ?? "",
      payload,
      showToast,
      afterSave: receipt
        ? (created) => {
            const id = createdTransactionId(created);
            if (!id) return;
            apiRequest(`/transactions/${id}/receipt`, { method: "PUT", token, body: receipt }).catch((err) =>
              showToast("Não salvou o comprovante", {
                variant: "error",
                description: err instanceof ApiError ? err.message : "Adicione de novo editando o lançamento.",
              })
            );
          }
        : undefined,
      optimistic: {
        id: `${PENDING_ID_PREFIX}${Date.now()}`,
        description: payload.description,
        amount: String(parsedAmount),
        transactionType,
        occurredAt,
        categoryId: categoryId || null,
        categoryName: category?.name ?? null,
        categoryEmoji: category?.emoji ?? null,
        isPrivate: payload.isPrivate,
        recurringGroupId: null,
        splitType: payload.splitType,
        isSettled: false,
        accountId,
        accountType: account?.type ?? "personal",
        paymentMethod: paymentMethod || null,
        payerId,
      },
    });
    saveLastPaymentMethod(user?.id ?? "", paymentMethod || null);
    showToast(
      isRecurring ? `${isIncome ? "Receita" : "Despesa"} recorrente salva` : isIncome ? "Receita salva" : "Despesa salva",
      isRecurring ? { description: `Repete por ${parsedMonths} meses` } : undefined
    );
    navigate("/dashboard");
  }

  const typeToggle = (
    <div className="ui-type-toggle" role="group" aria-label="Tipo">
      <button
        type="button"
        className={`is-expense${!isIncome ? " active" : ""}`}
        aria-pressed={!isIncome}
        onClick={() => setTransactionType("expense")}
      >
        <span aria-hidden="true">↗</span> Despesa
      </button>
      <button
        type="button"
        className={`is-income${isIncome ? " active" : ""}`}
        aria-pressed={isIncome}
        onClick={() => setTransactionType("income")}
      >
        <span aria-hidden="true">↙</span> Receita
      </button>
    </div>
  );

  // Data, conta, quem e como pagou, e as opções que nem todo gasto usa. No
  // celular ficam atrás da linha de resumo; no PC, na coluna da direita.
  const details = (
    <div className="ui-tx-details">
      <div className="ui-form-row">
      <div className="field">
        <label htmlFor="occurredAt">Data</label>
        <input id="occurredAt" type="date" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} required />
      </div>

      <div className="field">
        <label htmlFor="account">Conta</label>
        <select id="account" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
          <option value="" disabled>
            Selecione a conta
          </option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
      </div>
      </div>

      {/* Com mais gente no grupo: quem pagou, e "Ambos" divide igual. */}
      {members.length > 1 && (
        <div className="field">
          <span className="field-label" id="payer-label">
            {isIncome ? "Quem recebeu?" : "Quem pagou?"}
          </span>
          <div className="ui-payer-chips" role="group" aria-labelledby="payer-label">
            {!isIncome && !selectedCard && (
              <button
                type="button"
                className={splitType === "equal" ? "active" : undefined}
                aria-pressed={splitType === "equal"}
                aria-label={
                  members.length === 2
                    ? `Dividir com ${members.find((m) => m.id !== user?.id)?.displayName ?? "seu par"}`
                    : "Dividir com o grupo"
                }
                onClick={() => {
                  setSplitType((current) => (current === "equal" ? "none" : "equal"));
                  if (user) setPayerId(user.id);
                }}
              >
                <Icon name="users" />
                {members.length === 2 ? "Ambos" : "Todos"}
                {splitType === "equal" && <Icon name="check" className="icon ui-payer-check" />}
              </button>
            )}
            {members.map((member) => {
              const active = splitType !== "equal" && payerId === member.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  className={active ? "active" : undefined}
                  aria-pressed={active}
                  onClick={() => {
                    setSplitType("none");
                    setPayerId(member.id);
                  }}
                >
                  <Icon name="user" />
                  {member.id === user?.id ? "Você" : member.displayName}
                  {active && <Icon name="check" className="icon ui-payer-check" />}
                </button>
              );
            })}
          </div>
          {splitType === "equal" && perPersonAmount !== null && (
            <p className="field-hint">{formatCurrency(perPersonAmount)} pra cada um.</p>
          )}
        </div>
      )}

      <div className="field">
        <span className="field-label" id="payment-label">
          {isIncome ? "Como recebeu?" : "Como pagou?"}
        </span>
        <div className="ui-pay-chips" role="group" aria-labelledby="payment-label">
          {PAYMENT_METHOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={paymentMethod === option.value ? "active" : undefined}
              aria-pressed={paymentMethod === option.value}
              // Só marca (tocar de novo não desmarca): a tela abre com a última
              // forma usada, e desmarcar sem querer tirava a compra do cartão.
              onClick={() => setPaymentMethod(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {isCredit && cards.length === 0 && (
          <p className="field-hint">
            Cadastre o cartão em <a href="/cards">Cartões</a> pra compra entrar na fatura. Sem cartão, ela conta como gasto hoje.
          </p>
        )}
      </div>

      {selectedCard && (
        <div className="ui-card-pick">
          <div className="field">
            <span className="field-label" id="card-label">Cartão</span>
            <div className="ui-pay-chips" role="group" aria-labelledby="card-label">
              {cards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={selectedCard.id === card.id ? "active" : undefined}
                  aria-pressed={selectedCard.id === card.id}
                  onClick={() => chooseCard(card.id)}
                >
                  {card.name}
                </button>
              ))}
            </div>
          </div>
          {!isRecurring && (
            <div className="field">
              <label htmlFor="installments">Parcelas</label>
              <select id="installments" value={installments} onChange={(e) => setInstallments(e.target.value)}>
                {INSTALLMENT_OPTIONS.map((count) => (
                  <option key={count} value={count}>
                    {count === 1 ? "À vista" : `${count}x`}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p className="field-hint ui-card-pick-hint">
            Entra na fatura do {selectedCard.name} e já conta como gasto
            {!isRecurring && Number(installments) > 1 ? " (uma parcela por mês)" : ""}. O dinheiro sai da conta quando você pagar a fatura.
          </p>
        </div>
      )}

      {/* Marcações, repetição, comprovante e privada: nem todo gasto usa.
          Ficam escondidos pra o lançamento do dia a dia caber numa tela. */}
      <button
        type="button"
        className="more-options-toggle"
        aria-expanded={showMore}
        onClick={() => setShowMore((current) => !current)}
      >
        <span>
          <strong>Mais opções</strong>
          <small>{moreOptionsSummary}</small>
        </span>
        <Icon name="chevron" />
      </button>

      {showMore && (
        <div className="more-options">
        <div className="field">
          <span className="field-label" id="quick-tags-label">
            Marcação <small className="ui-optional">(opcional)</small>
          </span>
          <div className="ui-tag-chips" role="group" aria-labelledby="quick-tags-label">
            {QUICK_TAGS.slice(0, 1).map((tag) => (
              <button
                key={tag.key}
                type="button"
                className={quickTags.includes(tag.key) ? "active" : undefined}
                aria-pressed={quickTags.includes(tag.key)}
                onClick={() => setQuickTags((current) => (current.includes(tag.key) ? current.filter((t) => t !== tag.key) : [...current, tag.key]))}
              >
                <Icon name={tag.icon} />
                {tag.label}
              </button>
            ))}
            {(
              <button
                type="button"
                className={isRecurring ? "active" : undefined}
                aria-pressed={isRecurring}
                onClick={() => {
                  setIsRecurring((current) => !current);
                  setInstallments("1");
                }}
              >
                <Icon name="repeat" />
                Recorrente
              </button>
            )}
            {!isIncome && (
              <button
                type="button"
                className={paymentMethod === "credit" && Number(installments) > 1 ? "active" : undefined}
                aria-pressed={paymentMethod === "credit" && Number(installments) > 1}
                onClick={() => {
                  if (paymentMethod === "credit" && Number(installments) > 1) {
                    setInstallments("1");
                  } else {
                    setPaymentMethod("credit");
                    setIsRecurring(false);
                    if (Number(installments) < 2) setInstallments("2");
                  }
                }}
              >
                <Icon name="card" />
                Parcelado
              </button>
            )}
            {QUICK_TAGS.slice(1).map((tag) => (
              <button
                key={tag.key}
                type="button"
                className={quickTags.includes(tag.key) ? "active" : undefined}
                aria-pressed={quickTags.includes(tag.key)}
                onClick={() => setQuickTags((current) => (current.includes(tag.key) ? current.filter((t) => t !== tag.key) : [...current, tag.key]))}
              >
                <Icon name={tag.icon} />
                {tag.label}
              </button>
            ))}
          </div>
          {!isIncome && paymentMethod === "credit" && Number(installments) > 1 && cards.length === 0 && (
            <p className="field-hint">
              Pra parcelar, cadastre o cartão em <a href="/cards">Cartões</a>. Sem cartão, a compra entra inteira hoje.
            </p>
          )}
        </div>

        {isRecurring && (
          <div className="field">
            <label htmlFor="recurringMonths">Repetir por quantos meses</label>
            <input
              id="recurringMonths"
              type="number"
              inputMode="numeric"
              min={2}
              max={36}
              value={recurringMonths}
              onChange={(e) => setRecurringMonths(e.target.value)}
            />
            <p className="field-hint">
              Já lança todos os meses, a partir de{" "}
              {occurredAt ? new Date(`${occurredAt}T00:00:00`).toLocaleDateString("pt-BR") : "hoje"}.
            </p>
          </div>
        )}

        {!selectedCard && (
          <div className="field">
            <span className="field-label">
              Foto / Comprovante <small className="ui-optional">(opcional)</small>
            </span>
            {receipt ? (
              <div className="ui-receipt-picked">
                {receipt.dataUrl.startsWith("data:image/") ? (
                  <img src={receipt.dataUrl} alt="" />
                ) : (
                  <span className="ui-receipt-icon">
                    <Icon name="file" />
                  </span>
                )}
                <span className="ui-receipt-name">{receipt.name}</span>
                <button type="button" className="link-button" onClick={() => setReceipt(null)}>
                  Tirar
                </button>
              </div>
            ) : (
              <label className="ui-receipt-drop">
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  aria-label="Adicionar foto ou comprovante"
                  onChange={(e) => void handleReceipt(e.target.files?.[0])}
                />
                <span className="ui-receipt-icon">
                  <Icon name="file" />
                </span>
                <span>
                  <strong>{isReadingReceipt ? "Preparando…" : "Adicionar foto ou comprovante"}</strong>
                  <small>JPG, PNG ou PDF (até 5 MB). Fotos são reduzidas sozinhas.</small>
                </span>
                <span className="ui-receipt-cam" aria-hidden="true">
                  <Icon name="upload" />
                </span>
              </label>
            )}
            {receiptError && <p className="field-hint ui-receipt-error">{receiptError}</p>}
          </div>
        )}

        {sheetOn && !selectedCard && (
          <div className="field">
            <label htmlFor="tags">Marcações</label>
            <input
              id="tags"
              placeholder="Ex.: remédio, mãe"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
            />
            <p className="field-hint">Separe por vírgula. Aparecem na Planilha, somadas.</p>
          </div>
        )}
        {!isIncome && !selectedCard && (
          <label className="checkbox-field">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            Privada (só você vê o nome)
          </label>
        )}
        </div>
      )}
    </div>
  );

  return (
    <AppLayout wide>
      <div className={`card form-card sheet-card ui-tx-form${isDesktop ? " is-pc" : ""}`} ref={cardRef}>
        <span className="sheet-handle" data-swipe-handle aria-hidden="true" />
        <div className="sheet-head ui-tx-form-head" data-swipe-handle>
          <h1 className="ui-tx-form-title">{isIncome ? "Nova entrada" : "Nova despesa"}</h1>
          {isDesktop && typeToggle}
          <button type="button" className="sheet-close" onClick={close} aria-label="Fechar" title="Fechar (Esc)">
            <Icon name="x" />
          </button>
        </div>

        {!isDesktop && typeToggle}

        <form onSubmit={handleSubmit}>
          <div className="ui-tx-main-fields">
          <div className="ui-amount-row">
          {/* Valor primeiro, grande e já com o cursor: o lançamento do dia a
              dia é valor, o que foi e salvar. */}
          <div className="field">
            <label htmlFor="amount" className="visually-hidden">Valor (R$)</label>
            <div className="ui-amount-box">
            <span className="ui-amount-prefix" aria-hidden="true">R$</span>
            <input
              id="amount"
              className="amount-input amount-input-hero"
              inputMode="decimal"
              placeholder="0,00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              // Do tamanho do número, pra ele ficar no meio.
              style={{ width: `${Math.max(4, amount.length) + 0.5}ch` }}
              autoFocus={!isRepeat}
              required
            />
            </div>
          </div>
          </div>

          <div className="field">
            <label htmlFor="description">{isIncome ? "De onde veio" : "Com o quê"}</label>
            <input
              id="description"
              placeholder={isIncome ? "Ex.: salário" : "Ex.: mercado"}
              value={description}
              onChange={(e) => handleDescriptionChange(e.target.value)}
              list="known-descriptions"
              autoComplete="off"
              required
            />
            <datalist id="known-descriptions">
              {knownDescriptions.map((text) => (
                <option key={text} value={text} />
              ))}
            </datalist>
          </div>

          <div className="field">
            <div className="field-label-row">
              <span className="field-label" id="category-label">
                Categoria
                {categorySuggested && !categoryTouched && <span className="badge suggested-badge">sugerida</span>}
              </span>
            </div>
            <CategoryPicker
              categories={typedCategories}
              value={categoryId}
              frequent={frequent}
              isAdding={isAddingCategory}
              onAdd={() => setIsAddingCategory((current) => !current)}
              onChange={(id) => {
                setCategoryId(id);
                setCategoryTouched(true);
                setCategorySuggested(false);
              }}
            />
            {isAddingCategory && (
              <div className="inline-add-row">
                <input
                  aria-label={isIncome ? "Nome da nova fonte de receita" : "Nome da nova categoria"}
                  placeholder={isIncome ? "Nova fonte de receita" : "Nova categoria"}
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={isSavingCategory || !newCategoryName.trim()}
                  onClick={handleAddCategory}
                >
                  {isSavingCategory ? "..." : "Adicionar"}
                </button>
              </div>
            )}
          </div>
          {!isDesktop && (
            <button
              type="button"
              className="ui-tx-summary"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((current) => !current)}
            >
              <span>
                <strong>{summaryMain}</strong>
                {summaryRest && <small>{summaryRest}</small>}
              </span>
              <span className="ui-tx-summary-action">
                {showDetails ? "Fechar" : "Mudar"}
                <Icon name="chevron" />
              </span>
            </button>
          )}
          </div>

          {(isDesktop || showDetails) && details}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}

          <div className="ui-tx-form-footer">
            <button type="submit" className="btn btn-primary" disabled={isSaving}>
              {isSaving ? "Salvando..." : selectedCard ? "Lançar no cartão" : isIncome ? "Salvar entrada" : "Salvar despesa"}
            </button>
          </div>
        </form>
      </div>
    </AppLayout>
  );
}
