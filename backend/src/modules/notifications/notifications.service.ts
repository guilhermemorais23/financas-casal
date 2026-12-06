import { randomUUID } from "node:crypto";
import { db } from "../../db/firestore";
import { logError } from "../../utils/errorLog";
import { sendPushToUser, type PushMessage } from "../push/push.service";

// O SININHO: todo aviso que vira notificação no celular também fica guardado
// aqui, pra quem não ligou as notificações (ou estava no PC) ver depois.
// Um documento só por pessoa (notificationInbox/{userId}) com os últimos
// avisos: abrir o app custa 1 leitura, e não precisa de índice.
const col = db.collection("notificationInbox");
export const INBOX_MAX = 30;
export const INBOX_LINES = 5;

// Uma linha de lançamento do banco dentro do aviso: entrou ou saiu, quanto,
// de quem / pra quem. Aparece direto no sininho, sem abrir o importar.
export interface InboxLine {
  in: boolean;
  amountCents: number;
  name: string;
  kind?: string;
  date: string;
}

export interface InboxExtra {
  lines?: InboxLine[];
  // Quantos lançamentos a mais esperando, além das linhas mostradas.
  more?: number;
}

export interface InboxItem extends InboxExtra {
  id: string;
  title: string;
  body: string;
  url: string;
  tag?: string;
  createdAt: number;
  read: boolean;
}

const safeUrl = (url?: string) => (url && url.startsWith("/") && !url.startsWith("//") ? url : "/dashboard");

// Guarda o aviso. Mesma tag = substitui o anterior (sobe pro topo e volta a
// ficar "não visto"), como a notificação do celular. Nunca lança.
export async function addToInbox(userId: string, message: PushMessage, extra: InboxExtra = {}): Promise<boolean> {
  try {
    const item: InboxItem = {
      id: randomUUID(),
      title: message.title.slice(0, 120),
      body: message.body.slice(0, 300),
      url: safeUrl(message.url),
      createdAt: Date.now(),
      read: false,
      ...(message.tag ? { tag: message.tag } : {}),
      ...(extra.lines?.length
        ? {
            lines: extra.lines.slice(0, INBOX_LINES).map((line) => ({
              in: line.in,
              amountCents: Math.abs(Math.round(line.amountCents)),
              name: line.name.slice(0, 80),
              date: line.date,
              ...(line.kind ? { kind: line.kind.slice(0, 60) } : {}),
            })),
          }
        : {}),
      ...(extra.more ? { more: extra.more } : {}),
    };
    const ref = col.doc(userId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const items = ((snap.get("items") as InboxItem[] | undefined) ?? []).filter((old) => !item.tag || old.tag !== item.tag);
      tx.set(ref, { userId, items: [item, ...items].slice(0, INBOX_MAX), updatedAt: item.createdAt });
    });
    return true;
  } catch (err) {
    logError("notifications", err, { userId });
    return false;
  }
}

// Avisa a pessoa: guarda no sininho e manda pro celular (se ligado).
export async function notifyUser(userId: string, message: PushMessage, extra: InboxExtra = {}): Promise<{ push: number; inbox: boolean }> {
  const [inbox, push] = await Promise.all([addToInbox(userId, message, extra), sendPushToUser(userId, message)]);
  return { push, inbox };
}

export async function getInbox(userId: string): Promise<{ unread: number; items: InboxItem[] }> {
  const snap = await col.doc(userId).get();
  const items = (snap.get("items") as InboxItem[] | undefined) ?? [];
  return { unread: items.filter((item) => !item.read).length, items };
}

// Marca como visto: um aviso (id) ou todos.
export async function markInboxRead(userId: string, id?: string): Promise<void> {
  const ref = col.doc(userId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const items = (snap.get("items") as InboxItem[] | undefined) ?? [];
    if (!items.some((item) => !item.read && (!id || item.id === id))) return;
    tx.update(ref, { items: items.map((item) => (!id || item.id === id ? { ...item, read: true } : item)) });
  });
}

export async function clearInbox(userId: string): Promise<void> {
  await col.doc(userId).delete();
}
