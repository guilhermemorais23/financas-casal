import { db } from "../../db/firestore";

// Uma conexão do Pluggy (item) por documento: de quem é e até quando já
// foi importado em cada conta do banco.
export interface OpenFinanceItem {
  itemId: string;
  userId: string;
  groupId: string;
  connectorName: string;
  createdAt: number;
  // accountId do Pluggy -> última data (AAAA-MM-DD) já importada.
  syncedUntil: Record<string, string>;
  // Lançamentos no banco depois do syncedUntil, contados quando o Pluggy
  // avisa (webhook). notified = total que já virou notificação.
  pending?: { accounts: Record<string, number>; total: number; notified: number; updatedAt: number };
  // Lançamento automático (conta corrente): em qual conta do PAR. entra, a
  // partir de que dia, e os ids do Pluggy já vistos (pra não lançar duas vezes).
  auto?: OpenFinanceAuto;
  // Última vez que o PAR. foi perguntar ao Pluggy (sem esperar o aviso).
  lastSyncAt?: number;
}

export interface OpenFinanceAuto {
  accountId: string;
  since: string;
  seen: string[];
}

const col = db.collection("openFinanceItems");

export async function saveItem(item: OpenFinanceItem): Promise<void> {
  await col.doc(item.itemId).set(item);
}

export async function findItem(itemId: string): Promise<OpenFinanceItem | null> {
  if (!itemId || itemId.includes("/")) return null;
  const snap = await col.doc(itemId).get();
  return snap.exists ? (snap.data() as OpenFinanceItem) : null;
}

export async function findItemsByUser(userId: string): Promise<OpenFinanceItem[]> {
  const snap = await col.where("userId", "==", userId).get();
  return snap.docs.map((doc) => doc.data() as OpenFinanceItem).sort((a, b) => a.createdAt - b.createdAt);
}

export async function markSynced(itemId: string, accountId: string, until: string): Promise<void> {
  await col.doc(itemId).set({ syncedUntil: { [accountId]: until } }, { merge: true });
}

export async function deleteItem(itemId: string): Promise<void> {
  await col.doc(itemId).delete();
}

// Marca os ids do Pluggy como vistos e devolve só os que ainda não estavam
// (numa transação: dois avisos ao mesmo tempo não pegam o mesmo).
export async function claimAutoIds(itemId: string, ids: string[]): Promise<string[]> {
  const ref = col.doc(itemId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const auto = snap.get("auto") as OpenFinanceAuto | undefined;
    if (!snap.exists || !auto) return [];
    const seen = new Set(auto.seen ?? []);
    const fresh = [...new Set(ids)].filter((id) => !seen.has(id));
    if (fresh.length) tx.update(ref, { "auto.seen": [...(auto.seen ?? []), ...fresh].slice(-1000) });
    return fresh;
  });
}

// Vez de perguntar ao Pluggy: no máximo uma a cada `gapMs` por conexão
// (abrir o app várias vezes não sai chamando o banco toda hora).
export async function claimSync(itemId: string, gapMs: number): Promise<boolean> {
  const ref = col.doc(itemId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const last = (snap.get("lastSyncAt") as number | undefined) ?? 0;
    if (Date.now() - last < gapMs) return false;
    tx.update(ref, { lastSyncAt: Date.now() });
    return true;
  });
}

export async function saveAuto(itemId: string, auto: OpenFinanceAuto): Promise<void> {
  await col.doc(itemId).set({ auto }, { merge: true });
}

export async function savePending(itemId: string, pending: NonNullable<OpenFinanceItem["pending"]>): Promise<void> {
  await col.doc(itemId).set({ pending }, { merge: true });
}
