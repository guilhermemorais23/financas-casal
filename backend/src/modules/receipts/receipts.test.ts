// Comprovante do lançamento: guarda, lê, troca, apaga junto com o lançamento,
// e quem não vê o lançamento também não vê o comprovante.
import { describe, expect, it } from "vitest";
import { createTestGroup } from "../../test-helpers";
import { createTransaction, deleteTransactionForUser, listTransactions } from "../transactions/transactions.service";
import { MAX_RECEIPT_DATA_URL_LENGTH, ReceiptAccessError, getReceipt, receiptParts, receiptsCol, removeReceipt, saveReceipt, validateReceiptDataUrl } from "./receipts";

// PDF de ~2,5 MB (base64 válido), pra passar de 1 MB e cair em vários pedaços.
const BIG_PDF = `data:application/pdf;base64,${"JVBERi0x".repeat(420_000)}`;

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
  it("aceita foto e PDF de até 5 MB; recusa outro tipo e arquivo maior", () => {
    expect(validateReceiptDataUrl(PNG)).toBeNull();
    expect(validateReceiptDataUrl("data:application/pdf;base64,JVBERi0=")).toBeNull();
    expect(validateReceiptDataUrl("data:text/html;base64,PGI+")).toMatch(/foto/);
    expect(validateReceiptDataUrl(BIG_PDF)).toBeNull();
    expect(validateReceiptDataUrl(`data:application/pdf;base64,${"A".repeat(MAX_RECEIPT_DATA_URL_LENGTH)}`)).toMatch(/até 5 MB/);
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

  it("PDF maior que 1 MB vai em pedaços e volta inteiro; trocar apaga os pedaços velhos", async () => {
    const { userAId, txId } = await setup();
    await saveReceipt(userAId, txId, BIG_PDF, "nota.pdf");
    expect((await receiptParts(txId).get()).size).toBe(Math.ceil(BIG_PDF.length / 900_000));
    expect((await getReceipt(userAId, txId))?.dataUrl).toBe(BIG_PDF);
    await saveReceipt(userAId, txId, PNG, null);
    expect((await receiptParts(txId).get()).size).toBe(1);
    expect((await getReceipt(userAId, txId))?.dataUrl).toBe(PNG);
    await removeReceipt(userAId, txId);
    expect((await receiptParts(txId).get()).size).toBe(0);
  });

  it("apagar o lançamento apaga o comprovante e os pedaços", async () => {
    const { userAId, txId } = await setup();
    await saveReceipt(userAId, txId, BIG_PDF, null);
    await deleteTransactionForUser(userAId, txId);
    expect((await receiptsCol.doc(txId).get()).exists).toBe(false);
    expect((await receiptParts(txId).get()).size).toBe(0);
  });
});
