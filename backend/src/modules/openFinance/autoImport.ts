// LANÇAMENTO AUTOMÁTICO da conta corrente conectada (Open Finance).
//
// Quando o Pluggy avisa que chegou lançamento novo, ele já entra no saldo,
// na conta do PAR. escolhida (padrão: a pessoal de quem conectou):
//   - o que a pessoa já lançou na mão (mesmo dia, valor e tipo) não entra de novo;
//   - nome com resposta guardada ("Sempre assim" do importar) entra com a
//     categoria dela -- e "Entre minhas contas" / "Guardei" / "Ignorar" valem;
//   - nome já usado antes entra com a mesma categoria;
//   - o resto entra sem categoria e vira pergunta no sininho.
// Só de `since` (o dia em que ligou) pra frente: o histórico não é puxado.
import { findAccountForOwner, findUsableAccount } from "../groups/groups.repository";
import { findRulesByGroup, normalizeStatementName, upsertRules } from "../statements/importRules.repository";
import { cleanStatementDescription, type ParsedStatementRow } from "../../utils/statementParser";
import { detectPaymentMethod } from "../../utils/paymentDetect";
import { moveGoalMoney } from "../goals/goals.service";
import { categoryIsVisibleTo } from "../categories/categories.repository";
import { requireGroupId } from "../groups/groups.service";
import { updateTransactionForUser } from "../transactions/transactions.service";
import {
  findCategoryForDescription,
  findGroupTransactionsBetween,
  insertTransactionsWithIds,
  type NewTransactionInput,
} from "../transactions/transactions.repository";
import { INBOX_LINES, findInboxLine, notifyUser, updateInboxLine, type InboxLine } from "../notifications/notifications.service";
import { claimAutoIds, saveAuto, type OpenFinanceAuto, type OpenFinanceItem } from "./openFinance.repository";
import { formatBRL, fromCents } from "../../utils/money";
import { todayInBrazil } from "../../utils/month";
import { logError } from "../../utils/errorLog";

export class AutoLineNotFoundError extends Error {}

// Liga o automático na conexão (na conta pessoal de quem conectou), a partir
// de hoje. Já ligado: devolve como está.
export async function ensureAuto(item: OpenFinanceItem): Promise<OpenFinanceAuto | null> {
  if (item.auto) return item.auto;
  const account = await findAccountForOwner(item.groupId, item.userId);
  if (!account) return null;
  const auto: OpenFinanceAuto = { accountId: account.id, since: todayInBrazil(), seen: [] };
  await saveAuto(item.itemId, auto);
  item.auto = auto;
  return auto;
}

const dupKey = (date: string, cents: number, type: string) => `${date}|${cents}|${type}`;

interface Planned {
  row: ParsedStatementRow;
  type: "expense" | "income";
  cents: number;
  description: string;
  groupKey: string;
  categoryId: string | null;
  transfer: "accounts" | { goalId: string } | null;
}

// Lança as linhas novas (já no formato do extrato). Devolve as que ficaram
// sem categoria (as perguntas do sininho).
export async function autoImportRows(item: OpenFinanceItem, auto: OpenFinanceAuto, rows: ParsedStatementRow[]): Promise<{ created: number; asks: InboxLine[] }> {
  const candidates = rows.filter((row) => row.externalId && row.date >= auto.since && !auto.seen.includes(row.externalId));
  if (candidates.length === 0) return { created: 0, asks: [] };
  // Reserva os ids antes de gravar: dois avisos do Pluggy ao mesmo tempo não
  // lançam o mesmo Pix duas vezes.
  const claimed = new Set(await claimAutoIds(item.itemId, candidates.map((row) => row.externalId!)));
  const fresh = candidates.filter((row) => claimed.has(row.externalId!)).sort((a, b) => a.date.localeCompare(b.date));
  if (fresh.length === 0) return { created: 0, asks: [] };

  const account = await findUsableAccount(item.groupId, item.userId, auto.accountId);
  if (!account) return { created: 0, asks: [] };

  const existing = await findGroupTransactionsBetween(item.groupId, fresh[0].date, fresh[fresh.length - 1].date);
  const already = new Map<string, number>();
  for (const tx of existing) {
    const key = dupKey(tx.occurredAt.slice(0, 10), tx.amountCents, tx.transactionType);
    already.set(key, (already.get(key) ?? 0) + 1);
  }
  const rules = new Map((await findRulesByGroup(item.groupId)).map((rule) => [rule.key, rule]));
  const hints = new Map<string, string | null>();
  async function hintFor(description: string): Promise<string | null> {
    if (!hints.has(description)) {
      const found = await findCategoryForDescription(item.groupId, description).catch(() => null);
      hints.set(description, found && (await categoryIsVisibleTo(found, item.groupId)) ? found : null);
    }
    return hints.get(description) ?? null;
  }

  const planned: Planned[] = [];
  for (const row of fresh) {
    const type = row.amountCents < 0 ? "expense" : "income";
    const cents = Math.abs(row.amountCents);
    // Já lançado na mão: não entra de novo (cada um que já existe cobre um).
    const key = dupKey(row.date, cents, type);
    const count = already.get(key) ?? 0;
    if (count > 0) {
      already.set(key, count - 1);
      continue;
    }
    const cleaned = cleanStatementDescription(row.description);
    const groupKey = normalizeStatementName(cleaned);
    const rule = rules.get(groupKey);
    const renamed = rule?.label?.trim() && normalizeStatementName(rule.label) !== rule.key;
    const description = (renamed ? rule!.label.trim() : cleaned).slice(0, 120) || "Lançamento do banco";
    if (rule?.notExpense) {
      const kind = rule.nonExpenseKind ?? "ignore";
      if (kind === "accounts") planned.push({ row, type, cents, description, groupKey, categoryId: null, transfer: "accounts" });
      else if (kind === "saved" && rule.goalId) planned.push({ row, type, cents, description, groupKey, categoryId: null, transfer: { goalId: rule.goalId } });
      // Fatura de cartão e "Ignorar": não entram (como no importar).
      continue;
    }
    const categoryId = rule?.categoryId ?? (await hintFor(description));
    planned.push({ row, type, cents, description, groupKey, categoryId, transfer: null });
  }

  const base = {
    groupId: item.groupId,
    accountId: account.id,
    accountType: account.type,
    accountOwnerId: account.ownerUserId,
    payerId: item.userId,
    createdBy: item.userId,
    isPrivate: false,
    splitType: "none" as const,
  };
  const plain = planned.filter((plan) => !(plan.transfer && typeof plan.transfer === "object"));
  const inputs: NewTransactionInput[] = plain.map((plan) => ({
    ...base,
    categoryId: plan.categoryId,
    description: plan.description,
    amount: Number(fromCents(plan.cents)),
    transactionType: plan.type,
    occurredAt: plan.row.date,
    paymentMethod: plan.transfer
      ? null
      : (rules.get(plan.groupKey)?.paymentMethod ?? plan.row.paymentMethod ?? detectPaymentMethod([plan.row.description, plan.row.kind], plan.type)),
    transferKind: plan.transfer === "accounts" ? ("accounts" as const) : null,
  }));
  const ids = await insertTransactionsWithIds(inputs);
  let created = ids.length;

  // "Guardei na meta": passa pela meta; se não der (meta apagada), entra como
  // transferência entre contas, pro saldo bater com o do banco.
  for (const plan of planned.filter((p) => p.transfer && typeof p.transfer === "object")) {
    const goalId = (plan.transfer as { goalId: string }).goalId;
    const amount = Number(fromCents(plan.cents));
    try {
      await moveGoalMoney(item.userId, goalId, {
        direction: plan.type === "expense" ? "deposit" : "withdraw",
        amount,
        accountId: account.id,
        occurredAt: plan.row.date,
        description: plan.description,
      });
    } catch {
      await insertTransactionsWithIds([
        { ...base, categoryId: null, description: plan.description, amount, transactionType: plan.type, occurredAt: plan.row.date, paymentMethod: null, transferKind: "accounts" },
      ]);
    }
    created++;
  }

  const asks: InboxLine[] = [];
  plain.forEach((plan, index) => {
    if (plan.transfer || plan.categoryId) return;
    asks.push({
      in: plan.type === "income",
      amountCents: plan.cents,
      name: plan.description,
      date: plan.row.date,
      transactionId: ids[index],
      ask: true,
      categoryId: null,
      groupKey: plan.groupKey,
      ...(plan.row.kind ? { kind: plan.row.kind } : {}),
    });
  });
  // Os mais novos primeiro no sininho.
  asks.reverse();
  return { created, asks };
}

const money = (cents: number) => formatBRL(cents / 100);

// Só avisa o que precisa de resposta: o que entrou com categoria não incomoda.
export async function notifyAutoAsks(item: OpenFinanceItem, asks: InboxLine[]): Promise<void> {
  if (asks.length === 0) return;
  const only = asks.length === 1 ? asks[0] : null;
  await notifyUser(
    item.userId,
    {
      title: only
        ? `${only.in ? "Entrou" : "Saiu"} ${money(only.amountCents)} · qual a categoria?`
        : `${asks.length} lançamentos do ${item.connectorName} sem categoria`,
      body: only
        ? `${only.in ? "De" : "Para"} ${only.name}. Já entrou no seu saldo; toque pra escolher a categoria.`
        : "Já entraram no seu saldo. Toque pra escolher a categoria de cada um.",
      url: "/transacoes",
    },
    { lines: asks.slice(0, INBOX_LINES), more: Math.max(0, asks.length - INBOX_LINES) }
  );
}

// Trocar a conta do PAR. em que o automático lança.
export async function setAutoAccount(item: OpenFinanceItem, userId: string, accountId: string): Promise<OpenFinanceAuto> {
  const account = await findUsableAccount(item.groupId, userId, accountId);
  if (!account) throw new AutoLineNotFoundError();
  const auto: OpenFinanceAuto = { ...(item.auto ?? { since: todayInBrazil(), seen: [] }), accountId: account.id };
  await saveAuto(item.itemId, auto);
  return auto;
}

// A resposta do sininho: categoria (e, se quiser, outro nome) do lançamento
// que entrou sozinho. "Sempre usar" vira resposta guardada pro nome.
export async function categorizeAutoLine(
  userId: string,
  input: { notificationId?: unknown; index?: unknown; categoryId?: unknown; description?: unknown; remember?: unknown }
): Promise<{ ok: true }> {
  const id = typeof input.notificationId === "string" ? input.notificationId : "";
  const index = typeof input.index === "number" && Number.isInteger(input.index) ? input.index : -1;
  const categoryId = typeof input.categoryId === "string" && input.categoryId ? input.categoryId : null;
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 120) : "";
  if (!id || index < 0 || !categoryId) throw new AutoLineNotFoundError();
  const line = await findInboxLine(userId, id, index);
  if (!line?.transactionId) throw new AutoLineNotFoundError();
  await updateTransactionForUser(userId, line.transactionId, { categoryId, ...(description ? { description } : {}) });
  if (input.remember === true && line.groupKey) {
    try {
      const groupId = await requireGroupId(userId);
      await upsertRules(groupId, userId, [{ key: line.groupKey, label: description || line.name, categoryId, notExpense: false }]);
    } catch (err) {
      logError("open-finance-auto", err, { userId });
    }
  }
  await updateInboxLine(userId, id, index, { ask: false, categoryId, ...(description ? { name: description } : {}) });
  return { ok: true };
}
