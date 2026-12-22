import { useState, useSyncExternalStore } from "react";
import { isUpdateAvailable, setUpdateAvailable, subscribeUpdate } from "../utils/swUpdate";
import { Icon } from "./Icon";

// "Versão nova do PAR.": aparece quando sai uma atualização com o app aberto
// (utils/swUpdate.ts). Tocar em qualquer parte do aviso atualiza. Fechar deixa
// pra depois: volta a avisar na próxima vez que a pessoa entrar no app.
export function UpdateToast({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const available = useSyncExternalStore(subscribeUpdate, isUpdateAvailable);
  const [isUpdating, setIsUpdating] = useState(false);
  if (!available) return null;

  return (
    <div className="toast is-update">
      <button
        type="button"
        className="update-toast-main"
        disabled={isUpdating}
        onClick={() => {
          setIsUpdating(true);
          reload();
        }}
      >
        <span className="toast-icon" aria-hidden="true">
          <Icon name="download" />
        </span>
        <span className="toast-body">
          <span className="toast-message">Versão nova do PAR.</span>
        </span>
        <span className="toast-action">{isUpdating ? "Atualizando…" : "Atualizar"}</span>
      </button>
      <button type="button" className="update-toast-close" aria-label="Agora não" onClick={() => setUpdateAvailable(false)}>
        <Icon name="x" />
      </button>
    </div>
  );
}
