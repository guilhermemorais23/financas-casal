// Comprovante do lançamento: guarda, lê, troca, apaga junto com o lançamento,
// e quem não vê o lançamento também não vê o comprovante.
import { describe, expect, it } from "vitest";
import { createTestGroup } from "../../test-helpers";
import { createTransaction, deleteTransactionForUser, listTransactions } from "../transactions/transactions.service";
import { ReceiptAccessError, getReceipt, receiptsCol, removeReceipt, saveReceipt, validateReceiptDataUrl } from "./receipts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function setup() {
  const group = await createTestGroup();
  const tx = await createTransaction(group.userAId, {
    accountId: group.personalAccountId,
    categoryId: null,
    payerId: group.userAId,
    description: "Farmácia",
    amount: 42,
    transactionType: "expense",
    occurredAt: "2026-11-10",
    isPrivate: false,
    splitType: "none",
  });
  return { ...group, txId: (Array.isArray(tx) ? tx[0] : tx).id as string };
}

describe("validateReceiptDataUrl", () => {
  it("aceita foto e PDF; recusa outro tipo e arquivo grande", () => {
    expect(validateReceiptDataUrl(PNG)).toBeNull();
    expect(validateReceiptDataUrl("data:application/pdf;base64,JVBERi0=")).toBeNull();
    expect(validateReceiptDataUrl("data:text/html;base64,PGI+")).toMatch(/foto/);
    expect(validateReceiptDataUrl(`data:image/png;base64,${"A".repeat(900_001)}`)).toMatch(/grande/);
    expect(validateReceiptDataUrl(undefined)).toMatch(/Envie/);
  });
});

describe("comprovante", () => {
  it("guarda, marca o lançamento, troca e tira", async () => {
    const { userAId, txId } = await setup();
    await saveReceipt(userAId, txId, PNG, "nota.png");
    expect(await getReceipt(userAId, txId)).toEqual({ dataUrl: PNG, name: "nota.png" });
    const list = await listTransactions(userAId, 10);
    expect(list.find((row) => row.id === txId)?.hasReceipt).toBe(true);

    await removeReceipt(userAId, txId);
    expect(await getReceipt(userAId, txId)).toBeNull();
    expect((await listTransactions(userAId, 10)).find((row) => row.id === txId)?.hasReceipt).toBe(false);
  });

  it("o par não vê o comprovante de um gasto da conta pessoal de outra pessoa", async () => {
    const { userAId, userBId, txId } = await setup();
    await saveReceipt(userAId, txId, PNG, null);
    await expect(getReceipt(userBId, txId)).rejects.toBeInstanceOf(ReceiptAccessError);
    await expect(saveReceipt(userBId, txId, PNG, null)).rejects.toBeInstanceOf(ReceiptAccessError);
  });

  it("apagar o lançamento apaga o comprovante", async () => {
    const { userAId, txId } = await setup();
    await saveReceipt(userAId, txId, PNG, null);
    await deleteTransactionForUser(userAId, txId);
    expect((await receiptsCol.doc(txId).get()).exists).toBe(false);
  });
});
