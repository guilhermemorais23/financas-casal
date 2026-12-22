// Transações: selecionar vários (ou o dia inteiro) pra excluir de uma vez, o
// que não pode ser excluído por ali, e a recorrência.
import { beforeEach, describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { ME, members } from "../test/fakeAuth";
import { isInside, overlaps, renderPage } from "../test/render";
import { TransactionsPage } from "./TransactionsPage";

function tx(over: Record<string, unknown>) {
  return {
    id: "tx",
    description: "Lançamento",
    amount: "10.00",
    transactionType: "expense",
    occurredAt: "2026-11-01",
    categoryId: null,
    categoryName: null,
    categoryEmoji: null,
    recurringGroupId: null,
    splitType: "none",
    isSettled: false,
    accountId: "acc-me",
    accountType: "personal",
    paymentMethod: null,
    payerId: ME,
    linkKind: null,
    ...over,
  };
}

beforeEach(() => {
  onApi("GET", /^\/transactions\?month=2026-11/, [
    tx({ id: "red-bull", description: "Red bull", amount: "1148.12", occurredAt: "2026-11-17", paymentMethod: "pix" }),
    tx({ id: "salario", description: "Salário", amount: "2770.80", transactionType: "income", occurredAt: "2026-11-17" }),
    tx({ id: "nubank-1", description: "Nubank — parcela 1/5", amount: "57.79", linkKind: "debt_installment" }),
    tx({ id: "reembolso", description: "Reembolso da aisha", amount: "40.00", transactionType: "income", linkKind: "settlement" }),
    tx({ id: "pending-1", description: "Padaria" }),
    tx({ id: "luz", description: "Conta de luz", recurringGroupId: "g1" }),
  ]);
  onApi("GET", "/groups/me", { accounts: [{ id: "acc-me", name: "Eu", type: "personal" }], members });
});

async function open(width = 390) {
  const screen = await renderPage(<TransactionsPage />, { route: "/transacoes?month=2026-11", width });
  await expect.element(screen.getByRole("button", { name: /Red bull/ })).toBeInTheDocument();
  return screen;
}

describe("selecionar vários", () => {
  for (const width of [320, 390, 1280]) {
    it(`a barra cabe na tela sem um botão por cima do outro (${width}px)`, async () => {
      const screen = await open(width);
      await screen.getByRole("button", { name: "Selecionar", exact: true }).click();
      await screen.getByRole("button", { name: /Marcar o dia.*17/ }).click();
      await expect.element(screen.getByText("2 selecionados")).toBeInTheDocument();
      const bar = document.querySelector(".selection-bar")!;
      const parts = [
        bar.querySelector(".selection-bar-text")!,
        screen.getByRole("button", { name: "Cancelar", exact: true }).element(),
        screen.getByRole("button", { name: "Excluir", exact: true }).element(),
      ];
      for (const el of parts) expect(isInside(el, bar)).toBe(true);
      expect(overlaps(parts[0], parts[1])).toBe(false);
      expect(overlaps(parts[0], parts[2])).toBe(false);
      expect(overlaps(parts[1], parts[2])).toBe(false);
      expect(bar.getBoundingClientRect().right).toBeLessThanOrEqual(width);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    });
  }

  it("marca parcela de dívida, mas não reembolso nem o que ainda está sendo salvo", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Selecionar", exact: true }).click();
    await screen.getByRole("button", { name: /Marcar o dia: .*0?1 / }).click();
    await expect.element(screen.getByRole("checkbox", { name: /Nubank/ })).toBeChecked();
    await expect.element(screen.getByRole("checkbox", { name: /Reembolso/ })).toHaveAttribute("aria-disabled", "true");
    await expect.element(screen.getByRole("checkbox", { name: /Reembolso/ })).not.toBeChecked();
    await expect.element(screen.getByRole("checkbox", { name: /Padaria/ })).not.toBeChecked();
  });

  it("excluir avisa da parcela, some da lista e Desfazer traz de volta sem apagar nada", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Selecionar", exact: true }).click();
    await screen.getByRole("checkbox", { name: /Nubank/ }).click();
    await screen.getByRole("checkbox", { name: /Red bull/ }).click();
    await screen.getByRole("button", { name: "Excluir", exact: true }).click();
    const dialog = screen.getByRole("alertdialog");
    await expect.element(dialog).toMatchTextContent(/1 é parcela de dívida ou fatura paga: volta a ficar em aberto/);
    await dialog.getByRole("button", { name: "Excluir" }).click();
    await expect.element(screen.getByRole("button", { name: /Red bull/ })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Desfazer" }).click();
    await expect.element(screen.getByRole("button", { name: /Red bull/ })).toBeInTheDocument();
    expect(callsTo("POST", "/transactions/bulk-delete").length).toBe(0);
  });
});

describe("opções da linha", () => {
  it("reembolso não tem Excluir e o que está sendo salvo não tem Editar", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /Reembolso/ }).click();
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("dialog").getByRole("button", { name: "Excluir" }).query()).toBeNull();
    await screen.unmount();
    const again = await open();
    await again.getByRole("button", { name: /Padaria/ }).click();
    await expect.element(again.getByRole("dialog")).toBeVisible();
    expect(again.getByRole("dialog").getByRole("button", { name: "Editar" }).query()).toBeNull();
  });

  it("cancelar a recorrência pede confirmação e chama o servidor", async () => {
    onApi("DELETE", "/transactions/luz/recurring", {});
    const screen = await open();
    await screen.getByRole("button", { name: /Conta de luz/ }).click();
    await screen.getByRole("button", { name: "Cancelar recorrência" }).click();
    await screen.getByRole("alertdialog").getByRole("button", { name: "Cancelar recorrência" }).click();
    await expect.poll(() => callsTo("DELETE", "/transactions/luz/recurring").length).toBe(1);
  });

  it("filtra por entrada, saída e lançamento sem forma informada", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Filtros" }).click();
    await screen.getByLabelText("Entrada ou saída").selectOptions("income");
    await expect.element(screen.getByRole("button", { name: /Red bull/ })).not.toBeInTheDocument();
    await screen.getByLabelText("Entrada ou saída").selectOptions("expense");
    await screen.getByLabelText("Forma de pagamento").selectOptions("none");
    await expect.element(screen.getByRole("button", { name: /Red bull/ })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Informar a forma" })).toBeVisible();
  });
});
