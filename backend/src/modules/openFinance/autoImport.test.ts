import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../db/firestore";
import * as push from "../push/push.service";
import { createTestGroup } from "../../test-helpers";
import { setPluggyFetch, type PluggyTransaction } from "../../utils/pluggy";
import { todayInBrazil } from "../../utils/month";
import { insertCategory } from "../categories/categories.repository";
import { createTransaction } from "../transactions/transactions.service";
import { findRulesByGroup, normalizeStatementName, upsertRules } from "../statements/importRules.repository";
import { getInbox } from "../notifications/notifications.service";
import { getPendingSummary, processPluggyEvent, refreshBankConnection, registerItem, setBankAutoAccount } from "./openFinance.service";
import { AutoLineNotFoundError, categorizeAutoLine } from "./autoImport";
import { findItem } from "./openFinance.repository";

const ENV = ["PLUGGY_CLIENT_ID", "PLUGGY_CLIENT_SECRET", "PLUGGY_ALLOWED_EMAILS", "ADMIN_EMAILS"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const RUN = Date.now().toString(36);
let n = 0;

const fake = { items: new Map<string, string>(), transactions: [] as PluggyTransaction[] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const today = todayInBrazil();
const at = (date: string) => `${date}T15:00:00.000Z`;
const tx = (id: string, type: "DEBIT" | "CREDIT", amount: number, description: string, extra: Partial<PluggyTransaction> = {}): PluggyTransaction => ({
  id: `${id}-${RUN}-${n}`,
  accountId: "acc-1",
  date: at(today),
  description,
  type,
  amount,
  ...extra,
});

async function groupTransactions(groupId: string) {
  const snap = await db.collection("transactions").where("groupId", "==", groupId).get();
  return snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Record<string, unknown>) })) as unknown as {
    id: string;
    description: string;
    amountCents: number;
    transactionType: string;
    categoryId: string | null;
    transferKind: string | null;
    accountId: string;
    occurredAt: string;
  }[];
}

describe("conta conectada: lança sozinho no saldo", () => {
  beforeEach(() => {
    n++;
    process.env.PLUGGY_CLIENT_ID = "id";
    process.env.PLUGGY_CLIENT_SECRET = "secret";
    process.env.ADMIN_EMAILS = "dono@test.com";
    delete process.env.PLUGGY_ALLOWED_EMAILS;
    fake.items.clear();
    fake.transactions = [];
    setPluggyFetch(async (url, init) => {
      const parsed = new URL(url);
      const path = parsed.pathname.slice(1);
      if (path === "auth") return json({ apiKey: "k" });
      const item = path.match(/^items\/(.+)$/);
      if (item && init?.method === "PATCH") return json({});
      if (item) return json({ id: item[1], clientUserId: fake.items.get(item[1]), status: "UPDATED", connector: { id: 1, name: "Nubank" } });
      if (path === "accounts")
        return json({
          results: [
            { id: "acc-1", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", number: "12345-6" },
            { id: "card-1", type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartão", number: "9999" },
          ],
        });
      if (path === "v2/transactions") {
        const accountId = parsed.searchParams.get("accountId");
        return json({ results: fake.transactions.filter((t) => t.accountId === accountId), next: null });
      }
      return json({ message: "?" }, 404);
    });
  });

  afterEach(() => {
    setPluggyFetch(null);
    vi.restoreAllMocks();
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("entra na conta pessoal; repetido não; com resposta guardada ou nome conhecido não pergunta; o resto pergunta no sininho", async () => {
    const { groupId, userAId, personalAccountId } = await createTestGroup();
    const transporte = await insertCategory({ groupId, name: "Transporte", emoji: null });
    const mercado = await insertCategory({ groupId, name: "Mercado", emoji: null });
    const familia = await insertCategory({ groupId, name: "Família", emoji: null });
    await upsertRules(groupId, userAId, [
      { key: normalizeStatementName("Uber"), label: "Uber", categoryId: transporte.id, notExpense: false },
      { key: normalizeStatementName("Minha poupanca"), label: "Minha poupanca", categoryId: null, notExpense: true, nonExpenseKind: "accounts" },
      { key: normalizeStatementName("PAG FATURA"), label: "PAG FATURA", categoryId: null, notExpense: true, nonExpenseKind: "card_payment" },
    ]);
    const manual = { accountId: personalAccountId, payerId: userAId, isPrivate: false, splitType: "none" as const };
    // Já usou esse nome antes, com categoria.
    await createTransaction(userAId, { ...manual, categoryId: mercado.id, description: "Mercado Bom Preço", amount: 10, transactionType: "expense", occurredAt: "2026-08-01" });
    // Já lançou esse Pix na mão hoje.
    await createTransaction(userAId, { ...manual, categoryId: null, description: "Pix pra Ana", amount: 25, transactionType: "expense", occurredAt: today });

    const ITEM = `item-auto-${RUN}-${n}`;
    fake.items.set(ITEM, userAId);
    await registerItem(userAId, "dono@test.com", ITEM);
    expect((await findItem(ITEM))?.auto).toMatchObject({ accountId: personalAccountId, since: today });

    fake.transactions = [
      tx("uber", "DEBIT", 18, "Uber"),
      tx("merc", "DEBIT", 32.9, "Mercado Bom Preço"),
      tx("ana", "DEBIT", 25, "PIX ENVIADO ANA"),
      tx("maria", "CREDIT", 50, "PIX RECEBIDO", { paymentData: { payer: { name: "Maria Silva" } } }),
      tx("poup", "DEBIT", 100, "Minha poupanca"),
      tx("fatura", "DEBIT", 300, "PAG FATURA"),
      tx("velho", "DEBIT", 77, "Antes de ligar", { date: at("2026-01-05") }),
      tx("cartao", "DEBIT", 40, "Loja", { accountId: "card-1" }),
    ];
    const sent = vi.spyOn(push, "sendPushToUser").mockResolvedValue(1);
    await processPluggyEvent({ event: "transactions/created", itemId: ITEM });

    const all = await groupTransactions(groupId);
    const auto = all.filter((t) => t.occurredAt === today && t.description !== "Pix pra Ana");
    expect(auto.map((t) => t.description).sort()).toEqual(["Maria Silva", "Mercado Bom Preço", "Minha poupanca", "Uber"]);
    expect(auto.every((t) => t.accountId === personalAccountId)).toBe(true);
    const by = (name: string) => auto.find((t) => t.description === name)!;
    expect(by("Uber")).toMatchObject({ categoryId: transporte.id, transactionType: "expense", amountCents: 1800 });
    expect(by("Mercado Bom Preço")).toMatchObject({ categoryId: mercado.id, amountCents: 3290 });
    expect(by("Minha poupanca")).toMatchObject({ transferKind: "accounts" });
    expect(by("Maria Silva")).toMatchObject({ categoryId: null, transactionType: "income", amountCents: 5000 });
    // Pix da Ana não entrou de novo; fatura e o de antes de ligar não entram.
    expect(all.filter((t) => t.amountCents === 2500)).toHaveLength(1);
    expect(all.some((t) => t.amountCents === 30000 || t.amountCents === 7700)).toBe(false);
    // O cartão segue esperando revisão.
    expect((await findItem(ITEM))?.pending?.accounts["card-1"]).toBe(1);

    // Só a Maria vira pergunta.
    const inbox = await getInbox(userAId);
    const ask = inbox.items.find((item) => item.url === "/transacoes")!;
    expect(ask.title).toMatch(/^Entrou R\$\s50,00 · qual a categoria\?$/);
    expect(ask.lines).toHaveLength(1);
    expect(ask.lines![0]).toMatchObject({ in: true, name: "Maria Silva", ask: true, transactionId: by("Maria Silva").id });
    expect(sent.mock.calls.some(([, msg]) => msg.title === ask.title)).toBe(true);

    // O mesmo aviso de novo: nada entra duas vezes, nada de pergunta nova.
    await processPluggyEvent({ event: "item/updated", itemId: ITEM });
    expect(await groupTransactions(groupId)).toHaveLength(all.length);
    expect((await getInbox(userAId)).items.filter((item) => item.url === "/transacoes")).toHaveLength(1);

    // Outra pessoa não responde a pergunta dele.
    const { userAId: stranger } = await createTestGroup();
    await expect(categorizeAutoLine(stranger, { notificationId: ask.id, index: 0, categoryId: familia.id })).rejects.toBeInstanceOf(AutoLineNotFoundError);

    // Responde no sininho: categoria, outro nome e "sempre usar".
    await categorizeAutoLine(userAId, { notificationId: ask.id, index: 0, categoryId: familia.id, description: "Mesada da Maria", remember: true });
    const answered = (await groupTransactions(groupId)).find((t) => t.id === by("Maria Silva").id)!;
    expect(answered).toMatchObject({ categoryId: familia.id, description: "Mesada da Maria" });
    const after = (await getInbox(userAId)).items.find((item) => item.id === ask.id)!;
    expect(after.lines![0]).toMatchObject({ ask: false, categoryId: familia.id, name: "Mesada da Maria" });
    expect(after.read).toBe(true);
    expect((await findRulesByGroup(groupId)).some((rule) => rule.key === normalizeStatementName("Maria Silva") && rule.categoryId === familia.id)).toBe(true);

    // Próximo Pix da Maria: entra com a categoria, sem perguntar.
    fake.transactions.push(tx("maria2", "CREDIT", 20, "PIX RECEBIDO", { paymentData: { payer: { name: "Maria Silva" } } }));
    await processPluggyEvent({ event: "transactions/created", itemId: ITEM });
    const second = (await groupTransactions(groupId)).find((t) => t.amountCents === 2000)!;
    expect(second).toMatchObject({ categoryId: familia.id, description: "Mesada da Maria", transactionType: "income" });
    expect((await getInbox(userAId)).items.filter((item) => item.url === "/transacoes")).toHaveLength(1);
  });

  it("sem aviso do Pluggy: abrir o app busca no banco e lança (no máximo a cada 10 min); Atualizar agora lança na hora", async () => {
    const { groupId, userAId } = await createTestGroup();
    const ITEM = `item-semaviso-${RUN}-${n}`;
    fake.items.set(ITEM, userAId);
    await registerItem(userAId, "dono@test.com", ITEM);
    vi.spyOn(push, "sendPushToUser").mockResolvedValue(0);
    // Ninguém buscou ainda: a primeira abertura do app já vai no banco.
    fake.transactions = [tx("pix", "CREDIT", 35, "PIX RECEBIDO", { paymentData: { payer: { name: "Carla Souza" } } })];
    const first = await getPendingSummary(userAId, "dono@test.com");
    expect(first.imported).toBe(1);
    const carla = (await groupTransactions(groupId)).filter((t) => t.description === "Carla Souza");
    expect(carla).toHaveLength(1);
    expect((await getInbox(userAId)).items[0].lines?.[0]).toMatchObject({ name: "Carla Souza", ask: true });

    // Abriu de novo logo depois: não chama o banco outra vez.
    fake.transactions.push(tx("pix2", "DEBIT", 12, "Padaria"));
    expect((await getPendingSummary(userAId, "dono@test.com")).imported).toBe(0);
    expect((await groupTransactions(groupId)).some((t) => t.description === "Padaria")).toBe(false);

    // "Atualizar agora" não espera os 10 minutos.
    await expect(refreshBankConnection(userAId, "dono@test.com", ITEM)).resolves.toMatchObject({ imported: 1 });
    expect((await groupTransactions(groupId)).filter((t) => t.description === "Padaria")).toHaveLength(1);
  });

  it("dá pra trocar a conta do PAR. em que entra (só uma que a pessoa pode usar)", async () => {
    const { userAId, userBId, jointAccountId } = await createTestGroup();
    const ITEM = `item-conta-${RUN}-${n}`;
    fake.items.set(ITEM, userAId);
    await registerItem(userAId, "dono@test.com", ITEM);
    await setBankAutoAccount(userAId, "dono@test.com", ITEM, jointAccountId);
    expect((await findItem(ITEM))?.auto?.accountId).toBe(jointAccountId);

    // A conta pessoal da outra pessoa, não.
    const other = (await db.collection("accounts").where("ownerUserId", "==", userBId).get()).docs[0];
    if (other) await expect(setBankAutoAccount(userAId, "dono@test.com", ITEM, other.id)).rejects.toThrow();

    fake.transactions = [tx("luz", "DEBIT", 120, "Conta de luz")];
    vi.spyOn(push, "sendPushToUser").mockResolvedValue(0);
    await processPluggyEvent({ event: "transactions/created", itemId: ITEM });
    const created = (await db.collection("transactions").where("accountId", "==", jointAccountId).where("description", "==", "Conta de luz").get()).docs;
    expect(created).toHaveLength(1);
  });
});
