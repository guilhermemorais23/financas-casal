// ============================================================================
// COMPROVANTE DO LANÇAMENTO (foto ou PDF)
// ============================================================================
// Fica à parte (receipts/<id do lançamento>), e não dentro do lançamento: a
// lista de lançamentos é lida o tempo todo e não pode carregar os arquivos
// junto. No lançamento só vai `hasReceipt: true`, pra tela saber que tem.
//
// O arquivo vai como data URL (igual às fotos de perfil e de meta). A foto já
// chega reduzida do celular; o PDF pode ter até 5 MB -- o normal é bem menos:
// comprovante de Pix 30-200 KB, boleto/nota fiscal 100-500 KB, recibo
// escaneado 0,5-3 MB. Como o Firestore só aceita 1 MB por documento, o texto
// é guardado em pedaços (receipts/<id>/parts/0, 1, 2...) e remontado ao ler.
//
// Quem vê o lançamento (conta conjunta, ou a conta pessoal da própria pessoa)
// vê e troca o comprovante. Apagar o lançamento apaga o comprovante e os
// pedaços junto (transactions.repository.ts).
// ============================================================================
import { Router, type Request, type Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../../db/firestore";
import { asyncHandler } from "../../middleware/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { NoGroupError, requireGroupId } from "../groups/groups.service";
import { findTransactionById } from "../transactions/transactions.repository";
import { invalidateTransactionReads } from "../../utils/readCache";

// 5 MB de arquivo viram ~6,7 milhões de caracteres em base64.
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const MAX_RECEIPT_DATA_URL_LENGTH = Math.ceil((MAX_RECEIPT_BYTES * 4) / 3) + 100;
// Tamanho de cada pedaço: folga boa abaixo do 1 MB por documento.
export const RECEIPT_PART_CHARS = 900_000;
const ALLOWED = /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,[A-Za-z0-9+/=]+$/;

export const receiptsCol = db.collection("receipts");
export const receiptParts = (transactionId: string) => receiptsCol.doc(transactionId).collection("parts");

export class ReceiptAccessError extends Error {}

export function validateReceiptDataUrl(value: unknown): string | null {
  if (typeof value !== "string") return "Envie o arquivo do comprovante.";
  if (value.length > MAX_RECEIPT_DATA_URL_LENGTH) return "Arquivo grande demais. O comprovante pode ter até 5 MB.";
  if (!ALLOWED.test(value)) return "Use uma foto (JPG, PNG) ou um PDF.";
  return null;
}

async function requireVisibleTransaction(userId: string, transactionId: string) {
  const groupId = await requireGroupId(userId);
  const tx = await findTransactionById(transactionId);
  const visible = tx && tx.groupId === groupId && (tx.accountType === "joint" || tx.accountOwnerId === userId || tx.createdBy === userId);
  if (!tx || !visible || (tx.isPrivate && tx.createdBy !== userId)) throw new ReceiptAccessError();
  return tx;
}

function sendError(res: Response, err: unknown): boolean {
  if (err instanceof ReceiptAccessError || err instanceof NoGroupError) {
    res.status(404).json({ error: "Lançamento não encontrado." });
    return true;
  }
  return false;
}

// ---- regras (testadas em receipts.test.ts) ----

export async function getReceipt(userId: string, transactionId: string): Promise<{ dataUrl: string; name: string | null } | null> {
  await requireVisibleTransaction(userId, transactionId);
  const doc = await receiptsCol.doc(transactionId).get();
  if (!doc.exists) return null;
  const data = doc.data()!;
  // Comprovante antigo (antes dos pedaços) tinha o arquivo no próprio documento.
  if (typeof data.dataUrl === "string") return { dataUrl: data.dataUrl, name: data.name ?? null };
  const parts = await receiptParts(transactionId).orderBy("index").get();
  return { dataUrl: parts.docs.map((part) => part.data().text as string).join(""), name: data.name ?? null };
}

export async function saveReceipt(userId: string, transactionId: string, dataUrl: string, name: string | null): Promise<void> {
  const tx = await requireVisibleTransaction(userId, transactionId);
  const old = await receiptParts(tx.id).get();
  const pieces: string[] = [];
  for (let start = 0; start < dataUrl.length; start += RECEIPT_PART_CHARS) pieces.push(dataUrl.slice(start, start + RECEIPT_PART_CHARS));
  // Até ~8 pedaços de ~900 KB: cabe num lote só (o limite é 10 MB por lote).
  const batch = db.batch();
  old.docs.forEach((part) => batch.delete(part.ref));
  pieces.forEach((text, index) => batch.set(receiptParts(tx.id).doc(String(index)), { index, text }));
  batch.set(receiptsCol.doc(tx.id), {
    groupId: tx.groupId,
    transactionId: tx.id,
    createdBy: userId,
    name: name ? name.slice(0, 120) : null,
    parts: pieces.length,
    size: dataUrl.length,
    createdAt: FieldValue.serverTimestamp(),
  });
  batch.update(db.collection("transactions").doc(tx.id), { hasReceipt: true });
  await batch.commit();
  invalidateTransactionReads(tx.groupId);
}

export async function removeReceipt(userId: string, transactionId: string): Promise<void> {
  const tx = await requireVisibleTransaction(userId, transactionId);
  const parts = await receiptParts(tx.id).get();
  const batch = db.batch();
  parts.docs.forEach((part) => batch.delete(part.ref));
  batch.delete(receiptsCol.doc(tx.id));
  batch.update(db.collection("transactions").doc(tx.id), { hasReceipt: false });
  await batch.commit();
  invalidateTransactionReads(tx.groupId);
}

export const receiptsRouter = Router({ mergeParams: true });
receiptsRouter.use(requireAuth);

receiptsRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const receipt = await getReceipt(req.user!.id, req.params.id);
      if (!receipt) {
        res.status(404).json({ error: "Esse lançamento não tem comprovante." });
        return;
      }
      res.status(200).json(receipt);
    } catch (err) {
      if (!sendError(res, err)) throw err;
    }
  })
);

receiptsRouter.put(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { dataUrl, name } = req.body ?? {};
    const problem = validateReceiptDataUrl(dataUrl);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    try {
      await saveReceipt(req.user!.id, req.params.id, dataUrl, typeof name === "string" ? name : null);
      res.status(200).json({ ok: true });
    } catch (err) {
      if (!sendError(res, err)) throw err;
    }
  })
);

receiptsRouter.delete(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    try {
      await removeReceipt(req.user!.id, req.params.id);
      res.status(204).send();
    } catch (err) {
      if (!sendError(res, err)) throw err;
    }
  })
);
