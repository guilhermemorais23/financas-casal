import { useState } from "react";
import { withSubcategories } from "../utils/categories";
import { CategoryIcon } from "./CategoryIcon";
import { Icon } from "./Icon";

interface PickerCategory {
  id: string;
  name: string;
  emoji: string | null;
  parentId?: string | null;
}

// Duas linhas de quatro: sete categorias e o "Mais".
const SHORT_LIST = 7;
// Quem ainda não lançou nada neste aparelho começa pelas do dia a dia.
const EVERYDAY = ["Alimentação", "Mercado", "Transporte", "Moradia", "Saúde", "Lazer", "Compras"];

// Categoria em botões com ícone, no lugar da lista de abrir. Mostra as mais
// usadas; "Mais" abre todas e o botão de criar. Tocar na marcada desmarca.
export function CategoryPicker({
  categories,
  value,
  frequent,
  isAdding,
  onChange,
  onAdd,
}: {
  categories: PickerCategory[];
  value: string;
  // Ids da mais usada pra menos usada.
  frequent: string[];
  isAdding: boolean;
  onChange: (id: string) => void;
  onAdd: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const all = withSubcategories(categories);
  const fits = all.length <= SHORT_LIST;

  const rank = (category: PickerCategory) => {
    const used = frequent.indexOf(category.id);
    if (used >= 0) return used;
    const everyday = EVERYDAY.indexOf(category.name);
    return frequent.length + (everyday >= 0 ? everyday : EVERYDAY.length);
  };
  let shown = all;
  if (!fits && !showAll) {
    const ranked = [...all].sort((a, b) => rank(a) - rank(b));
    shown = ranked.slice(0, SHORT_LIST);
    // A marcada (ou sugerida) sempre aparece.
    const selected = ranked.find((category) => category.id === value);
    if (selected && !shown.includes(selected)) shown = [...shown.slice(0, -1), selected];
  }

  return (
    <div className="cat-picker" role="group" aria-labelledby="category-label">
      {shown.map((category) => (
        <button
          key={category.id}
          type="button"
          aria-label={category.label}
          aria-pressed={category.id === value}
          onClick={() => {
            onChange(category.id === value ? "" : category.id);
            setShowAll(false);
          }}
        >
          <CategoryIcon categoryId={category.id} name={category.name} emoji={category.emoji} />
          <span>{category.name}</span>
        </button>
      ))}
      {fits || showAll ? (
        <button type="button" className="is-extra" aria-expanded={isAdding} aria-label="Nova categoria" onClick={onAdd}>
          <span className="transaction-icon cat-icon is-none" aria-hidden="true">
            <Icon name="plus" />
          </span>
          <span>Nova</span>
        </button>
      ) : (
        <button type="button" className="is-extra" aria-label="Mais categorias" onClick={() => setShowAll(true)}>
          <span className="transaction-icon cat-icon is-none" aria-hidden="true">
            <Icon name="grid" />
          </span>
          <span>Mais</span>
        </button>
      )}
    </div>
  );
}
