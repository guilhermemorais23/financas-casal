import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { PAYMENT_METHOD_OPTIONS, type PaymentMethod } from "../utils/paymentMethod";
import { INBOX_CHANGED_EVENT } from "./NotificationBell";
import { useToast } from "./ToastProvider";
import { Sheet } from "./Sheet";
import { isLinkedTransaction, linkedHint, type LinkKind } from "../utils/linkedTransaction";
import { categoriesFor, parseTagsInput, withSubcategories, type CategoryType } from "../utils/categories";
import { useModules } from "../hooks/useModules";
import { ReceiptControl } from "./ReceiptControl";
import { parseMoney, toMoneyInput } from "../utils/money";

interface CategoryRow {
  id: string;
  name: string;
  emoji: string | null;
  type?: CategoryType;
  parentId?: string | null;
}

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
}

interface MemberRow {
  id: string;
  displayName: string;
}

export interface EditableTransaction {
  id: string;
  description: string;
  amount: string;
  transactionType: "expense" | "income";
  categoryId: string | null;
  occurredAt: string;
  accountId: string;
  payerId: string;
  paymentMethod: PaymentMethod | null;
  splitType?: string;
  linkKind?: LinkKind | null;
  tags?: string[];
  hasReceipt?: boolean;
}

export function EditTransactionModal({
  transaction,
  onClose,
  onSaved,
}: {
  transaction: EditableTransaction;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);

  const [description, setDescription] = useState(transaction.description);
  const sheetOn = useModules()("sheet");
  const [tagsText, setTagsText] = useState((transaction.tags ?? []).join(", "));
  // Marcações aparecem com a Planilha ligada ou quando o lançamento já tem
  // alguma (Essencial, Reembolsável...).
  const showTags = sheetOn || (transaction.tags ?? []).length > 0;
  const tagsBody = showTags ? { tags: parseTagsInput(tagsText) } : {};
  const [amount, setAmount] = useState(() => toMoneyInput(Number(transaction.amount)));
  const [transactionType, setTransactionType] = useState<"expense" | "income">(
    transaction.transactionType
  );
  const [categoryId, setCategoryId] = useState(transaction.categoryId ?? "");
  const [occurredAt, setOccurredAt] = useState(transaction.occurredAt.slice(0, 10));
  const [accountId, setAccountId] = useState(transaction.accountId);
  const [payerId, setPayerId] = useState(transaction.payerId);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | "">(transaction.paymentMethod ?? "");

  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Fatura paga, parcela, reembolso: aqui só nome,
  // categoria e forma de pagamento.
  const locked = isLinkedTransaction(transaction);

  useEffect(() => {
    const failed = () => setError("Não deu pra carregar as contas e categorias. Feche e abra de novo.");
    apiRequest<CategoryRow[]>("/categories", { token }).then(setCategories).catch(failed);
    apiRequest<{ accounts: AccountRow[]; members: MemberRow[] }>("/groups/me", { token })
      .then((res) => {
        setAccounts(res.accounts);
        setMembers(res.members);
      })
      .catch(failed);
  }, [token]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const parsedAmount = parseMoney(amount);
    if (!description.trim() || !occurredAt || !(parsedAmount > 0)) {
      setError("Preencha descrição, valor e data.");
      return;
    }

    setIsSubmitting(true);
    try {
      await apiRequest(`/transactions/${transaction.id}`, {
        method: "PATCH",
        token,
        body: locked
          ? { description: description.trim(), categoryId: categoryId || null, paymentMethod: paymentMethod || null, ...tagsBody }
          : {
              description: description.trim(),
              amount: parsedAmount,
              transactionType,
              categoryId: categoryId || null,
              occurredAt,
              accountId,
              payerId,
              paymentMethod: paymentMethod || null,
              ...tagsBody,
            },
      });
      showToast("Lançamento atualizado");
      onSaved();
      // Pôs a categoria por aqui: a pergunta do sininho some junto.
      window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar as alterações");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet onClose={onClose}>
      <h1>Editar lançamento</h1>

      <div className="segmented">
        <button
          type="button"
          className={`segmented-option${transactionType === "expense" ? " active" : ""}`}
          disabled={locked}
          onClick={() => setTransactionType("expense")}
        >
          Despesa
        </button>
        <button
          type="button"
          className={`segmented-option${transactionType === "income" ? " active" : ""}`}
          disabled={locked}
          onClick={() => setTransactionType("income")}
        >
          Receita
        </button>
      </div>

      {locked && <p className="refresh-note">{linkedHint(transaction)}</p>}

      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="edit-description">Descrição</label>
          <input
            id="edit-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
          />
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="edit-amount">Valor (R$)</label>
            <input
              id="edit-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={locked}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="edit-date">Data</label>
            <input
              id="edit-date"
              type="date"
              value={occurredAt}
              onChange={(e) => setOccurredAt(e.target.value)}
              disabled={locked}
              required
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="edit-category">Categoria</label>
          <select id="edit-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Sem categoria</option>
            {withSubcategories(
              categoriesFor(categories, transactionType).concat(
                // Lançamento antigo com categoria do outro tipo: continua aparecendo pra não sumir.
                categories.filter((c) => c.id === transaction.categoryId && categoriesFor([c], transactionType).length === 0)
              )
            ).map((category) => (
              <option key={category.id} value={category.id}>
                {category.label}
              </option>
            ))}
          </select>
        </div>

        {showTags && (
          <div className="field">
            <label htmlFor="edit-tags">Marcações</label>
            <input id="edit-tags" placeholder="Ex.: remédio, mãe" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
          </div>
        )}

        <ReceiptControl transactionId={transaction.id} hasReceipt={Boolean(transaction.hasReceipt)} onChanged={() => onSaved()} />

        <div className="field-row">
          <div className="field">
            <label htmlFor="edit-account">Conta</label>
            <select id="edit-account" value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={locked}>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="edit-payer">{transactionType === "income" ? "Quem recebeu" : "Quem pagou"}</label>
            <select id="edit-payer" value={payerId} onChange={(e) => setPayerId(e.target.value)} disabled={locked}>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.id === user?.id ? "Você" : member.displayName}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field">
          <label htmlFor="edit-payment-method">
            {transactionType === "income" ? "Forma de recebimento" : "Forma de pagamento"}
          </label>
          <select
            id="edit-payment-method"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod | "")}
          >
            <option value="">Não informado</option>
            {PAYMENT_METHOD_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
            {isSubmitting ? "Salvando..." : "Salvar alterações"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
