// Comprovante (foto ou PDF) pronto pra enviar: a foto é reduzida no próprio
// aparelho (lado maior até 1600 px, JPEG); o PDF vai como está, até 5 MB
// (comprovante de Pix costuma ter 30-200 KB, nota fiscal 100-500 KB, recibo
// escaneado 0,5-3 MB).
export const MAX_RECEIPT_CHARS = 880_000;
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

export class ReceiptFileError extends Error {}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new ReceiptFileError("Não consegui ler essa imagem."));
    img.src = src;
  });
}

export async function fileToReceiptDataUrl(file: File): Promise<string> {
  if (file.type === "application/pdf") {
    if (file.size > MAX_PDF_BYTES) throw new ReceiptFileError("PDF grande demais. O comprovante pode ter até 5 MB.");
    return readAsDataUrl(file);
  }
  if (!file.type.startsWith("image/")) throw new ReceiptFileError("Use uma foto (JPG, PNG) ou um PDF.");
  const img = await loadImage(await readAsDataUrl(file));
  let side = 1600;
  for (let attempt = 0; attempt < 6; attempt++) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ReceiptFileError("Não consegui preparar a imagem.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", attempt < 3 ? 0.78 : 0.6);
    if (dataUrl.length <= MAX_RECEIPT_CHARS) return dataUrl;
    side = Math.round(side * 0.75);
  }
  throw new ReceiptFileError("Não consegui reduzir essa imagem o bastante.");
}

// Id do lançamento criado (o POST devolve um lançamento, ou a lista quando repete).
export function createdTransactionId(created: unknown): string | null {
  const first = Array.isArray(created) ? created[0] : created;
  return first && typeof first === "object" && typeof (first as { id?: unknown }).id === "string" ? (first as { id: string }).id : null;
}
