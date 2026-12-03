// Pagar a fatura do cartão: tudo ou só uma parte. O dinheiro sai da conta
// escolhida na hora (mesmo que ela fique negativa) e não conta como gasto de
// novo -- cada compra no crédito já contou no dia dela. O que faltar depois
// do vencimento vai pra próxima fatura.
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { formatCurrency, monthLongName, todayISO } from "../utils/format";
import { parseMoney, toMoneyInput } from "../utils/money";
import { Sheet } from "./Sheet";
import { useToast } from "./ToastProvider";

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  ownerUserId: string | null;
}

export function CardPaySheet({
  cardId,
  cardName,
  month,
  remaining,
  defaultAccountOwner,
  onClose,
  onPaid,
}: {
  cardId: string;
  cardName: string;
  month: string;
  remaining: number;
  // Dono do cartão (null = do grupo): a conta que já vem marcada.
  defaultAccountOwner: string | null;
  onClose: () => void;
  onPaid: () => void;
}) {
  const { token, user } = useAuth();
  const { showToast } = useToast();
  const [isPartial, setIsPartial] = useState(false);
  const [amount, setAmount] = useState(toMoneyInput(remaining));
  const [paidAt, setPaidAt] = useState(todayISO());
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    apiRequest<{ accounts: AccountRow[] }>("/groups/me", { token })
      .then((group) => {
        const usable = group.accounts.filter((account) => account.type === "joint" || account.ownerUserId === user?.id);
        setAccounts(usable);
        const preferred =
          usable.find((account) => (defaultAccountOwner ? account.ownerUserId === defaultAccountOwner : account.type === "joint")) ?? usable[0];
        if (preferred) setAccountId(preferred.id);
      })
      .catch(() => setAccounts([]));
  }, [token, user?.id, defaultAccountOwner]);

  const value = isPartial ? parseMoney(amount) : remaining;
  const left = Math.max(0, remaining - (Number.isFinite(value) ? value : 0));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!(value > 0)) return setError("Informe quanto você pagou.");
    if (value > remaining + 0.001) return setError(`Falta só ${formatCurrency(remaining)} nessa fatura.`);
    setError(null);
    setIsSaving(true);
    try {
      await apiRequest(`/cards/${encodeURIComponent(cardId)}/statements/${encodeURIComponent(month)}/payments`, {
        method: "POST",
        token,
        body: { amount: Math.round(value * 100) / 100, paidAt, accountId: accountId || null },
      });
      showToast(left > 0 ? `Pago ${formatCurrency(value)}` : "Fatura paga", {
        description: left > 0 ? `Falta ${formatCurrency(left)}. Se não pagar até vencer, vai pra próxima fatura.` : undefined,
      });
      onPaid();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra registrar o pagamento.");
      setIsSaving(false);
    }
  }

  return (
    <Sheet onClose={onClose}>
      <h1>Pagar fatura {cardName}</h1>
      <p className="card-subtitle">
        Fatura de {monthLongName(month)}: falta {formatCurrency(remaining)}. O dinheiro sai da conta agora; não conta como gasto de novo,
        porque cada compra já contou.
      </p>
      <form onSubmit={handleSubmit}>
        <div className="segmented" role="radiogroup" aria-label="Quanto pagou">
          <button type="button" role="radio" aria-checked={!isPartial} className={`segmented-option${!isPartial ? " active" : ""}`} onClick={() => setIsPartial(false)}>
            Paguei tudo
          </button>
          <button type="button" role="radio" aria-checked={isPartial} className={`segmented-option${isPartial ? " active" : ""}`} onClick={() => setIsPartial(true)}>
            Só uma parte
          </button>
        </div>
        <div className="field-row">
          {isPartial && (
            <div className="field">
              <label htmlFor="card-pay-amount">Valor (R$)</label>
              <input id="card-pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </div>
          )}
          <div className="field">
            <label htmlFor="card-pay-date">Quando</label>
            <input id="card-pay-date" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="card-pay-account">Saiu de qual conta</label>
          <select id="card-pay-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </div>
        {isPartial && value > 0 && left > 0 && (
          <p className="field-hint">
            Vai faltar {formatCurrency(left)}. Se não pagar até o vencimento, isso vai pra próxima fatura (o banco costuma cobrar juros).
          </p>
        )}
        {error && <p className="form-error">{error}</p>}
        <button type="submit" className="btn btn-primary" disabled={isSaving}>
          {isSaving ? "Salvando…" : `Pagar ${formatCurrency(Number.isFinite(value) && value > 0 ? value : 0)}`}
        </button>
      </form>
    </Sheet>
  );
}
