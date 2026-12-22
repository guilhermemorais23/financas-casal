import { useEffect, useMemo, useState } from "react";
import { ApiError, apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { splitBankName } from "../utils/bankName";
import { formatCurrency } from "../utils/format";
import { INBOX_CHANGED_EVENT } from "./NotificationBell";
import { Sheet } from "./Sheet";
import { useToast } from "./ToastProvider";
import { categoriesFor, type CategoryType } from "../utils/categories";

interface UncategorizedGroup {
  key: string;
  label: string;
  count: number;
  total: string;
  transactionIds: string[];
  suggestedCategoryId: string | null;
}

interface CategoryRow {
  id: string;
  name: string;
  emoji: string | null;
  type?: CategoryType;
}

// "Sem categoria": um nome por linha (todos os lançamentos com esse nome de
// uma vez), escolhe a categoria e salva. Marcado "lembrar", a próxima
// importação já traz esse nome categorizado.
export function UncategorizedModal({ month, onClose, onSaved }: { month: string; onClose: () => void; onSaved: () => void }) {
  const { token } = useAuth();
  const { showToast } = useToast();
  const [groups, setGroups] = useState<UncategorizedGroup[] | null>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Quantos nomes já foram salvos; null = não está salvando.
  const [saved, setSaved] = useState<number | null>(null);
  const isSaving = saved !== null;
  // Criar categoria na hora (grupo novo ainda não tem nenhuma).
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  const [newName, setNewName] = useState("");

  async function createCategory(groupKey: string) {
    const name = newName.trim();
    if (!name) return;
    try {
      const created = await apiRequest<CategoryRow>("/categories", { method: "POST", token, body: { name, type: "expense" } });
      setCategories((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")));
      setChoice((prev) => ({ ...prev, [groupKey]: created.id }));
      setCreatingFor(null);
      setNewName("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra criar a categoria.");
    }
  }

  useEffect(() => {
    Promise.all([
      apiRequest<{ groups: UncategorizedGroup[] }>(`/transactions/uncategorized?month=${month}`, { token }),
      apiRequest<CategoryRow[]>("/categories", { token }),
    ])
      .then(([list, cats]) => {
        setGroups(list.groups);
        setCategories(cats);
        setChoice(Object.fromEntries(list.groups.filter((g) => g.suggestedCategoryId).map((g) => [g.key, g.suggestedCategoryId!])));
      })
      .catch(() => setError("Não deu pra carregar os lançamentos."));
  }, [month, token]);

  const chosen = useMemo(() => (groups ?? []).filter((g) => choice[g.key]), [groups, choice]);

  async function save() {
    setSaved(0);
    setError(null);
    let updated = 0;
    const expected = chosen.reduce((sum, group) => sum + group.transactionIds.length, 0);
    // Todos de uma vez, de 5 em 5: um por um demorava com muitos nomes.
    const queue = [...chosen];
    async function worker() {
      for (let group = queue.shift(); group; group = queue.shift()) {
        const res = await apiRequest<{ updated: number }>("/transactions/categorize", {
          method: "POST",
          token,
          body: { transactionIds: group.transactionIds, categoryId: choice[group.key], remember, label: group.label },
        });
        updated += res.updated;
        setSaved((count) => (count ?? 0) + 1);
      }
    }
    try {
      const results = await Promise.allSettled(Array.from({ length: 5 }, worker));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
      // Nada de dizer que salvou o que o servidor não mudou.
      if (updated < expected) {
        const missing = expected - updated;
        setError(`${missing} ${missing === 1 ? "lançamento não pôde" : "lançamentos não puderam"} ser alterado${missing === 1 ? "" : "s"}. Tente de novo.`);
        if (updated > 0) onSaved();
        return;
      }
      showToast(`${updated} ${updated === 1 ? "lançamento categorizado" : "lançamentos categorizados"}`, {
        description: remember ? "Na próxima importação, esses nomes já vêm com a categoria." : undefined,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não deu pra salvar.");
      if (updated > 0) onSaved();
    } finally {
      setSaved(null);
    }
  }

  return (
    <Sheet onClose={onClose} className="uncat-sheet" labelledBy="uncat-title">
      <header className="uncat-head">
        <h1 id="uncat-title">Gastos sem categoria</h1>
        <p className="ui-muted">Escolha uma vez por nome.</p>
      </header>

      {!groups && !error && <p className="field-hint">Carregando...</p>}
      {groups && groups.length === 0 && <p className="field-hint">Tudo categorizado neste mês.</p>}

      {groups && groups.length > 0 && (
        <ul className="uncat-list">
          {groups.map((group) => {
            const { name, via } = splitBankName(group.label);
            const details = [via, group.count > 1 ? `${group.count} lançamentos` : null].filter(Boolean).join(", ");
            return (
            <li key={group.key} className="uncat-row">
              <div className="uncat-row-text">
                <strong>{name}</strong>
                {details && <small>{details}</small>}
              </div>
              <b>{formatCurrency(Number(group.total))}</b>
              <select
                aria-label={`Categoria de ${name}`}
                className={choice[group.key] ? "is-chosen" : undefined}
                value={choice[group.key] ?? ""}
                onChange={(e) => {
                  if (e.target.value === "__new") {
                    setCreatingFor(group.key);
                    setNewName("");
                    return;
                  }
                  setChoice((prev) => ({ ...prev, [group.key]: e.target.value }));
                }}
              >
                <option value="">Escolher categoria</option>
                <option value="__new">+ Criar categoria</option>
                {categoriesFor(categories, "expense").map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.emoji ? `${category.emoji} ` : ""}
                    {category.name}
                  </option>
                ))}
              </select>
              {creatingFor === group.key && (
                <div className="uncat-new">
                  <input
                    autoFocus
                    value={newName}
                    maxLength={40}
                    placeholder="Nome da categoria (ex.: Mercado)"
                    aria-label="Nome da nova categoria"
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void createCategory(group.key);
                      }
                    }}
                  />
                  <button type="button" className="btn btn-primary btn-sm" disabled={!newName.trim()} onClick={() => void createCategory(group.key)}>
                    Criar
                  </button>
                  <button type="button" className="link-button" onClick={() => setCreatingFor(null)}>
                    Cancelar
                  </button>
                </div>
              )}
            </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {groups && groups.length > 0 && (
        <footer className="uncat-foot">
          <label className="uncat-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Lembrar nas próximas importações
          </label>
          <button type="button" className="btn btn-primary" disabled={isSaving || chosen.length === 0} onClick={() => void save()}>
            {isSaving
              ? `Salvando ${saved} de ${chosen.length}`
              : chosen.length > 0
                ? `Salvar ${chosen.length} de ${groups.length}`
                : "Salvar"}
          </button>
        </footer>
      )}
    </Sheet>
  );
}
