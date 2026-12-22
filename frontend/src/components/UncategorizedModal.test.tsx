// "Sem categoria" só diz que salvou quando o servidor mudou de verdade.
import { describe, expect, it, vi } from "vitest";
import { onApi } from "../test/fakeApi";
import { renderPage } from "../test/render";
import { UncategorizedModal } from "./UncategorizedModal";

function setup(updated: number) {
  onApi("GET", "/transactions/uncategorized?month=2026-12", {
    groups: [{ key: "feira", label: "Feira", count: 1, total: "20.00", transactionIds: ["t1"], suggestedCategoryId: "cat-1" }],
  });
  onApi("GET", "/categories", [{ id: "cat-1", name: "Mercado", emoji: null, type: "expense" }]);
  onApi("POST", "/transactions/categorize", { updated });
}

describe("gastos sem categoria", () => {
  it("salvou: avisa e fecha", async () => {
    setup(1);
    const onClose = vi.fn();
    const screen = await renderPage(<UncategorizedModal month="2026-12" onClose={onClose} onSaved={vi.fn()} />);
    await screen.getByRole("button", { name: "Salvar 1 de 1" }).click();
    await expect.element(screen.getByText("1 lançamento categorizado")).toBeVisible();
    expect(onClose).toHaveBeenCalled();
  });

  it("o servidor não mudou nada: mostra o erro e continua aberta", async () => {
    setup(0);
    const onClose = vi.fn();
    const screen = await renderPage(<UncategorizedModal month="2026-12" onClose={onClose} onSaved={vi.fn()} />);
    await screen.getByRole("button", { name: "Salvar 1 de 1" }).click();
    await expect.element(screen.getByText("1 lançamento não pôde ser alterado. Tente de novo.")).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});
