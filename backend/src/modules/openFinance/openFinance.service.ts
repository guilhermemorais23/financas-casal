import { isAdminEmail } from "../admin/admin.service";
import { requireGroupId } from "../groups/groups.service";
import { previewBankRows } from "../statements/statements.service";
import type { ParsedStatementRow } from "../../utils/statementParser";
import { pluggy, pluggyConfigured, type PluggyAccount, type PluggyTransaction } from "../../utils/pluggy";
import { claimSync, deleteItem, findItem, findItemsByUser, markSynced, saveItem, savePending, type OpenFinanceItem } from "./openFinance.repository";
import { INBOX_LINES, notifyUser, type InboxLine } from "../notifications/notifications.service";
import { formatBRL } from "../../utils/money";
import { AutoLineNotFoundError, autoImportRows, ensureAuto, notifyAutoAsks, setAutoAccount } from "./autoImport";
import { logError } from "../../utils/errorLog";
import { todayInBrazil } from "../../utils/month";
import { detectPaymentMethod } from "../../utils/paymentDetect";
import { toCents } from "../../utils/money";

export class OpenFinanceUnavailableError extends Error {}
export class OpenFinanceItemNotFoundError extends Error {}
export class OpenFinanceNotYoursError extends Error {}

// Plano grátis do Pluggy é pra uso pessoal: por enquanto só quem está em
// PLUGGY_ALLOWED_EMAILS (ou, sem ela, os admins) vê o "Conectar conta".
export function canUseOpenFinance(email: string): boolean {
  if (!pluggyConfigured()) return false;
  const allowed = (process.env.PLUGGY_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.length > 0 ? allowed.includes(email.trim().toLowerCase()) : isAdminEmail(email);
}

function requireAccess(email: string) {
  if (!canUseOpenFinance(email)) throw new OpenFinanceUnavailableError();
}

async function requireOwnItem(userId: string, itemId: string) {
  const item = await findItem(itemId);
  if (!item || item.userId !== userId) throw new OpenFinanceItemNotFoundError();
  return item;
}

const accountLabel = (a: PluggyAccount) =>
  `${a.marketingName || a.name}${a.type === "CREDIT" ? " (cartão)" : ""}${a.number ? ` · ${a.number.slice(-4)}` : ""}`;

export async function getOpenFinanceStatus(userId: string, email: string) {
  const configured = pluggyConfigured();
  const allowed = canUseOpenFinance(email);
  if (!allowed) return { configured, allowed, items: [] };
  const items = await findItemsByUser(userId);
  const detailed = await Promise.all(
    items.map(async (item) => {
      try {
        const [live, accounts] = await Promise.all([pluggy.getItem(item.itemId), pluggy.listAccounts(item.itemId)]);
        return {
          itemId: item.itemId,
          connectorName: live.connector?.name ?? item.connectorName,
          status: live.status,
          // Conta corrente: lança sozinho nesta conta do PAR. (null = desligado).
          autoAccountId: item.auto?.accountId ?? null,
          autoSince: item.auto?.since ?? null,
          accounts: accounts.map((a) => ({
            id: a.id,
            label: accountLabel(a),
            type: a.type,
            syncedUntil: item.syncedUntil?.[a.id] ?? null,
            // Lançamentos novos que o Pluggy avisou e ainda não foram importados.
            pending: item.pending?.accounts?.[a.id] ?? 0,
          })),
        };
      } catch {
        return { itemId: item.itemId, connectorName: item.connectorName, status: "UNAVAILABLE", accounts: [] };
      }
    })
  );
  return { configured, allowed, items: detailed };
}

export async function createConnectToken(userId: string, email: string, itemId?: string) {
  requireAccess(email);
  if (itemId) await requireOwnItem(userId, itemId);
  return { accessToken: await pluggy.createConnectToken(userId, itemId, pluggyWebhookUrl()) };
}

// Depois da janela do Pluggy: guarda a conexão. Confere no Pluggy que ela foi
// criada com o token DESTA pessoa (clientUserId), senão alguém poderia
// registrar a conexão bancária de outra pessoa.
export async function registerItem(userId: string, email: string, itemId: string) {
  requireAccess(email);
  if (typeof itemId !== "string" || !itemId.trim() || itemId.includes("/")) throw new OpenFinanceItemNotFoundError();
  const live = await pluggy.getItem(itemId);
  if (live.clientUserId !== userId) throw new OpenFinanceNotYoursError();
  const existing = await findItem(itemId);
  if (existing && existing.userId !== userId) throw new OpenFinanceNotYoursError();
  const webhookUrl = pluggyWebhookUrl();
  if (webhookUrl) {
    await pluggy.setItemWebhook(itemId, webhookUrl).catch((err) => logError("pluggy-webhook", err, { userId }));
  }
  await saveItem({
    itemId,
    userId,
    groupId: await requireGroupId(userId),
    connectorName: live.connector?.name ?? "Banco",
    createdAt: existing?.createdAt ?? Date.now(),
    syncedUntil: existing?.syncedUntil ?? {},
    ...(existing?.pending ? { pending: existing.pending } : {}),
    ...(existing?.auto ? { auto: existing.auto } : {}),
  });
  const saved = await findItem(itemId);
  if (saved) await ensureAuto(saved).catch((err) => logError("open-finance-auto", err, { userId }));
  return { itemId, connectorName: live.connector?.name ?? "Banco" };
}

const DEFAULT_DAYS = 60;
// Automático: olha só os últimos dias (o banco às vezes lança com atraso).
const AUTO_LOOKBACK_DAYS = 7;
const OVERLAP_DAYS = 3; // o banco às vezes lança com atraso; os repetidos o app já marca

function daysAgo(n: number, from = new Date()): string {
  return todayInBrazil(from.getTime() - n * 86_400_000);
}

// Data no fuso do Brasil (a API manda em UTC, 03:00Z = meia-noite aqui).
function brazilDate(iso: string): string {
  return todayInBrazil(new Date(iso));
}

// Transação do Pluggy -> linha da importação. DEBIT = saiu, CREDIT = entrou.
// Nome: loja ou pessoa do Pix quando o banco manda; o texto do banco vira o
// tipo. No cartão de crédito, crédito é pagamento da fatura/estorno: fica de
// fora (o pagamento já aparece como saída na conta corrente).
export function toStatementRows(transactions: PluggyTransaction[], account: Pick<PluggyAccount, "type">): ParsedStatementRow[] {
  const rows: ParsedStatementRow[] = [];
  for (const tx of transactions) {
    if (tx.status === "PENDING") continue;
    if (account.type === "CREDIT" && tx.type === "CREDIT") continue;
    const cents = toCents(Math.abs(tx.amount));
    if (!cents) continue;
    const counterpart = tx.type === "DEBIT" ? tx.paymentData?.receiver?.name : tx.paymentData?.payer?.name;
    const name = (tx.merchant?.name || counterpart || "").trim();
    const bankText = (tx.description || tx.descriptionRaw || "").trim();
    rows.push({
      date: brazilDate(tx.date),
      description: name || bankText || "Lançamento do banco",
      kind: name && bankText && name.toLowerCase() !== bankText.toLowerCase() ? bankText : null,
      amountCents: tx.type === "DEBIT" ? -cents : cents,
      externalId: tx.id,
      // Conta de cartão: tudo é crédito. Conta corrente: pelo texto ("PIX").
      paymentMethod:
        account.type === "CREDIT"
          ? "credit"
          : detectPaymentMethod([bankText, name], tx.type === "DEBIT" ? "expense" : "income"),
    });
  }
  return rows;
}

export async function previewFromBank(userId: string, email: string, itemId: string, accountId: string) {
  requireAccess(email);
  const item = await requireOwnItem(userId, itemId);
  const accounts = await pluggy.listAccounts(itemId);
  const account = accounts.find((a) => a.id === accountId);
  if (!account) throw new OpenFinanceItemNotFoundError();
  const synced = item.syncedUntil?.[accountId];
  const dateFrom = synced ? daysAgo(OVERLAP_DAYS, new Date(`${synced}T12:00:00Z`)) : daysAgo(DEFAULT_DAYS);
  const transactions = await pluggy.listTransactions(accountId, dateFrom);
  const preview = await previewBankRows(userId, toStatementRows(transactions, account));
  return { ...preview, source: { itemId, accountId, label: accountLabel(account), from: dateFrom, until: daysAgo(0) } };
}

export async function markBankSynced(userId: string, email: string, itemId: string, accountId: string, until: string) {
  requireAccess(email);
  await requireOwnItem(userId, itemId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new OpenFinanceItemNotFoundError();
  await markSynced(itemId, accountId, until);
  // Importou: o que estava esperando nessa conta já entrou.
  const item = await findItem(itemId);
  if (item?.pending?.accounts?.[accountId]) {
    const accounts = { ...item.pending.accounts, [accountId]: 0 };
    const total = Object.values(accounts).reduce((sum, n) => sum + n, 0);
    await savePending(itemId, { accounts, total, notified: Math.min(item.pending.notified, total), updatedAt: Date.now() });
  }
}

export class OpenFinanceRefreshError extends Error {}

// "Atualizar agora": pede pro Pluggy buscar no banco já. Quando terminar, o
// Pluggy manda o aviso (webhook) e o sininho conta os lançamentos novos.
export async function refreshBankConnection(userId: string, email: string, itemId: string) {
  requireAccess(email);
  const item = await requireOwnItem(userId, itemId);
  // Pede pro Pluggy buscar no banco; se ele recusar (o Meu Pluggy às vezes
  // recusa), segue e busca o que já está lá.
  const refreshed = await pluggy.updateItem(itemId).then(
    () => true,
    () => false
  );
  try {
    const { imported } = await syncItem(item);
    return { ok: true, refreshed, imported };
  } catch (err) {
    throw new OpenFinanceRefreshError(err instanceof Error ? err.message : String(err));
  }
}

export async function setBankAutoAccount(userId: string, email: string, itemId: string, accountId: unknown) {
  requireAccess(email);
  const item = await requireOwnItem(userId, itemId);
  if (typeof accountId !== "string" || !accountId) throw new OpenFinanceItemNotFoundError();
  try {
    const auto = await setAutoAccount(item, userId, accountId);
    return { autoAccountId: auto.accountId };
  } catch (err) {
    if (err instanceof AutoLineNotFoundError) throw new OpenFinanceItemNotFoundError();
    throw err;
  }
}

export async function removeBankConnection(userId: string, email: string, itemId: string) {
  requireAccess(email);
  await requireOwnItem(userId, itemId);
  await disconnectItem(itemId);
}

// Desfaz a conexão no Pluggy (senão ele segue lendo o banco e mandando
// avisos) e apaga aqui. Já apagada no Pluggy, ou o Pluggy fora do ar: segue
// e apaga aqui do mesmo jeito.
async function disconnectItem(itemId: string): Promise<void> {
  if (pluggyConfigured()) await pluggy.deleteItem(itemId).catch(() => undefined);
  await deleteItem(itemId);
}

// Excluir a conta: todas as conexões da pessoa.
export async function disconnectAllBanks(userId: string): Promise<void> {
  const items = await findItemsByUser(userId);
  await Promise.all(items.map((item) => disconnectItem(item.itemId)));
}

// ---------------------------------------------------------------------------
// Aviso do Pluggy (webhook): quando a conexão atualiza ou chegam lançamentos,
// conta quantos ainda não foram importados em cada conta e avisa a pessoa no
// celular. Não importa sozinho -- a revisão (categorias, repetidos, "não é
// gasto") continua sendo da pessoa.
// ---------------------------------------------------------------------------

// Endereço que o Pluggy chama. Precisa do endereço público do servidor (o
// Render dá RENDER_EXTERNAL_URL sozinho) e de um segredo no próprio endereço
// (o Pluggy não assina os avisos).
export function pluggyWebhookUrl(): string | null {
  const base = (process.env.API_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").trim().replace(/\/+$/, "");
  const secret = process.env.PLUGGY_WEBHOOK_SECRET?.trim();
  if (!base.startsWith("https://") || !secret) return null;
  return `${base}/api/open-finance/webhook?token=${encodeURIComponent(secret)}`;
}

const WEBHOOK_EVENTS = new Set(["item/updated", "transactions/created", "transactions/updated"]);

// O que está esperando pra entrar no PAR., por conta, e as linhas em si.
async function pendingForItem(
  item: OpenFinanceItem,
  accounts?: PluggyAccount[]
): Promise<{ counts: Record<string, number>; rows: ParsedStatementRow[] }> {
  accounts ??= await pluggy.listAccounts(item.itemId);
  const counts: Record<string, number> = {};
  const rows: ParsedStatementRow[] = [];
  for (const account of accounts) {
    const synced = item.syncedUntil?.[account.id];
    const transactions = await pluggy.listTransactions(account.id, synced ?? daysAgo(DEFAULT_DAYS));
    const waiting = toStatementRows(transactions, account).filter((row) => !synced || row.date > synced);
    counts[account.id] = waiting.length;
    rows.push(...waiting);
  }
  return { counts, rows };
}

export async function countPendingForItem(item: OpenFinanceItem): Promise<Record<string, number>> {
  return (await pendingForItem(item)).counts;
}

const toLine = (row: ParsedStatementRow): InboxLine => ({
  in: row.amountCents > 0,
  amountCents: Math.abs(row.amountCents),
  name: row.description,
  date: row.date,
  ...(row.kind ? { kind: row.kind } : {}),
});
const money = (cents: number) => formatBRL(cents / 100);
const signed = (line: InboxLine) => `${line.in ? "+" : "−"}${money(line.amountCents)} ${line.name}`;

export async function processPluggyEvent(body: unknown): Promise<void> {
  const event = (body ?? {}) as { event?: unknown; itemId?: unknown };
  if (typeof event.event !== "string" || !WEBHOOK_EVENTS.has(event.event)) return;
  if (typeof event.itemId !== "string") return;
  const item = await findItem(event.itemId);
  if (!item) return;
  await syncItem(item);
}

// Busca no Pluggy o que tem de novo nessa conexão: conta corrente entra
// sozinha no saldo; cartão fica esperando revisão. Chamado pelo aviso do
// Pluggy, ao abrir o app e pelo "Atualizar agora" -- o aviso do Meu Pluggy
// nem sempre chega, então o app não depende só dele.
export async function syncItem(item: OpenFinanceItem): Promise<{ imported: number }> {
  let imported = 0;
  const all = await pluggy.listAccounts(item.itemId);
  // Conta corrente: lança sozinho no saldo e só pergunta a categoria do que
  // não conhece. Cartão (e conta corrente sem automático): segue esperando
  // revisão, como antes.
  const auto = await ensureAuto(item).catch((err) => {
    logError("open-finance-auto", err, { userId: item.userId });
    return null;
  });
  const bank = auto ? all.filter((account) => account.type === "BANK") : [];
  if (auto && bank.length) {
    const from = auto.since > daysAgo(AUTO_LOOKBACK_DAYS) ? auto.since : daysAgo(AUTO_LOOKBACK_DAYS);
    const rows: ParsedStatementRow[] = [];
    for (const account of bank) rows.push(...toStatementRows(await pluggy.listTransactions(account.id, from), account));
    const { created, asks } = await autoImportRows(item, auto, rows);
    imported = created;
    await notifyAutoAsks(item, asks);
  }
  const { counts: accounts, rows } = await pendingForItem(item, all.filter((account) => !bank.includes(account)));
  const total = Object.values(accounts).reduce((sum, n) => sum + n, 0);
  const notified = item.pending?.notified ?? 0;
  await savePending(item.itemId, { accounts, total, notified: Math.max(notified, total), updatedAt: Date.now() });
  if (total > notified) {
    const fresh = total - notified;
    // Os mais novos primeiro: entrou/saiu, valor e de quem/pra quem, já no
    // aviso -- dá pra ver sem abrir o importar.
    const lines = [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, INBOX_LINES).map(toLine);
    const only = fresh === 1 && lines.length === 1 ? lines[0] : null;
    await notifyUser(
      item.userId,
      {
        title: only
          ? `${only.in ? "Entrou" : "Saiu"} ${money(only.amountCents)} no ${item.connectorName}`
          : `${fresh} ${fresh === 1 ? "lançamento novo" : "lançamentos novos"} no ${item.connectorName}`,
        body: only
          ? `${only.in ? "De" : "Para"} ${only.name}${only.kind ? ` · ${only.kind}` : ""}`
          : lines.slice(0, 3).map(signed).join(" · ") + (total > 3 ? ` e mais ${total - 3}` : ""),
        url: "/dashboard?importar=banco",
        tag: `pluggy-${item.itemId}`,
      },
      { lines, more: Math.max(0, total - lines.length) }
    );
  }
  return { imported };
}

const SYNC_GAP_MS = 10 * 60 * 1000;
const SYNC_WAIT_MS = 8000;

// Ao abrir o app: pergunta ao Pluggy (no máximo a cada 10 min por conexão) e
// espera um pouco pela resposta; o que demorar termina sozinho depois.
async function syncOnOpen(items: OpenFinanceItem[]): Promise<{ imported: number; synced: boolean }> {
  let imported = 0;
  let synced = false;
  await Promise.all(
    items.map(async (item) => {
      if (!(await claimSync(item.itemId, SYNC_GAP_MS).catch(() => false))) return;
      synced = true;
      const run = syncItem(item)
        .then((result) => {
          imported += result.imported;
        })
        .catch((err) => logError("open-finance-sync", err, { userId: item.userId }));
      await Promise.race([run, new Promise((resolve) => setTimeout(resolve, SYNC_WAIT_MS))]);
    })
  );
  return { imported, synced };
}

// Painel: quantos lançamentos do banco estão esperando revisão. Só lê o que
// o aviso do Pluggy já contou (não chama o Pluggy a cada abertura do app).
export async function getPendingSummary(userId: string, email: string) {
  if (!canUseOpenFinance(email)) return { total: 0, banks: [] as string[], imported: 0 };
  let items = await findItemsByUser(userId);
  const { imported, synced } = await syncOnOpen(items);
  if (synced) items = await findItemsByUser(userId);
  const waiting = items.filter((item) => (item.pending?.total ?? 0) > 0);
  return {
    total: waiting.reduce((sum, item) => sum + (item.pending?.total ?? 0), 0),
    banks: waiting.map((item) => item.connectorName),
    // Lançamentos da conta corrente que acabaram de entrar sozinhos.
    imported,
  };
}
