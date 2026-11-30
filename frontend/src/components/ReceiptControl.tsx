// Comprovante de um lançamento já salvo: ver, trocar ou tirar (Editar
// lançamento), e o "ver" sozinho pra lista de Transações.
import { useState } from "react";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { fileToReceiptDataUrl, ReceiptFileError } from "../utils/receiptFile";
import { Icon } from "./Icon";
import { useToast } from "./ToastProvider";

// Abre numa aba nova (como blob: o navegador não abre data: de PDF direto).
export async function openReceipt(token: string | null, transactionId: string): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const { dataUrl } = await apiRequest<{ dataUrl: string }>(`/transactions/${transactionId}/receipt`, { token });
    const blob = await (await fetch(dataUrl)).blob();
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
}

export function ReceiptControl({
  transactionId,
  hasReceipt,
  onChanged,
}: {
  transactionId: string;
  hasReceipt: boolean;
  onChanged?: (hasReceipt: boolean) => void;
}) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [has, setHas] = useState(hasReceipt);
  const [busy, setBusy] = useState(false);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const dataUrl = await fileToReceiptDataUrl(file);
      await apiRequest(`/transactions/${transactionId}/receipt`, { method: "PUT", token, body: { dataUrl, name: file.name } });
      setHas(true);
      onChanged?.(true);
      showToast("Comprovante salvo");
    } catch (err) {
      showToast("Não salvou o comprovante", {
        variant: "error",
        description: err instanceof ReceiptFileError || err instanceof ApiError ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await apiRequest(`/transactions/${transactionId}/receipt`, { method: "DELETE", token });
      setHas(false);
      onChanged?.(false);
      showToast("Comprovante removido");
    } catch (err) {
      showToast("Não deu pra tirar o comprovante", { variant: "error", description: err instanceof ApiError ? err.message : undefined });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field">
      <span className="field-label">Comprovante</span>
      <div className="ui-receipt-actions">
        {has && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy}
            onClick={() => openReceipt(token, transactionId).catch(() => showToast("Não abriu o comprovante", { variant: "error" }))}
          >
            <Icon name="file" /> Ver
          </button>
        )}
        <label className={`btn btn-outline btn-sm${busy ? " is-disabled" : ""}`}>
          <input
            type="file"
            accept="image/*,application/pdf"
            hidden
            disabled={busy}
            aria-label={has ? "Trocar comprovante" : "Adicionar comprovante"}
            onChange={(e) => void upload(e.target.files?.[0])}
          />
          <Icon name="upload" /> {busy ? "Enviando…" : has ? "Trocar" : "Adicionar foto ou PDF"}
        </label>
        {has && (
          <button type="button" className="link-button" disabled={busy} onClick={() => void remove()}>
            Tirar
          </button>
        )}
      </div>
    </div>
  );
}
