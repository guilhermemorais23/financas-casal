import { describe, expect, it } from "vitest";
import { INBOX_MAX, addToInbox, getInbox, markInboxRead, notifyUser } from "./notifications.service";

const RUN = Date.now().toString(36);
let n = 0;
const newUser = () => `inbox-${RUN}-${++n}`;

describe("sininho (caixa de avisos)", () => {
  it("guarda o aviso mesmo sem notificação no celular ligada", async () => {
    const userId = newUser();
    delete process.env.VAPID_PUBLIC_KEY;
    const sent = await notifyUser(userId, { title: "Conta de luz vence amanhã", body: "R$ 120,00", url: "/contas" });
    expect(sent).toEqual({ push: 0, inbox: true });
    const inbox = await getInbox(userId);
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0]).toMatchObject({ title: "Conta de luz vence amanhã", body: "R$ 120,00", url: "/contas", read: false });
  });

  it("começa vazio e não aceita endereço de fora do app", async () => {
    const userId = newUser();
    expect(await getInbox(userId)).toEqual({ unread: 0, items: [] });
    await addToInbox(userId, { title: "x", body: "y", url: "https://golpe.test" });
    await addToInbox(userId, { title: "x", body: "y", url: "//golpe.test" });
    expect((await getInbox(userId)).items.map((item) => item.url)).toEqual(["/dashboard", "/dashboard"]);
  });

  it("mesma tag substitui o aviso anterior; o mais novo fica em cima", async () => {
    const userId = newUser();
    await addToInbox(userId, { title: "1 lançamento novo", body: "", tag: "pluggy-1" });
    await addToInbox(userId, { title: "Fatura fecha amanhã", body: "" });
    await addToInbox(userId, { title: "3 lançamentos novos", body: "", tag: "pluggy-1" });
    const inbox = await getInbox(userId);
    expect(inbox.items.map((item) => item.title)).toEqual(["3 lançamentos novos", "Fatura fecha amanhã"]);
    expect(inbox.unread).toBe(2);
  });

  it(`guarda só os ${INBOX_MAX} mais novos`, async () => {
    const userId = newUser();
    for (let i = 1; i <= INBOX_MAX + 3; i++) await addToInbox(userId, { title: `aviso ${i}`, body: "" });
    const inbox = await getInbox(userId);
    expect(inbox.items).toHaveLength(INBOX_MAX);
    expect(inbox.items[0].title).toBe(`aviso ${INBOX_MAX + 3}`);
    expect(inbox.items.at(-1)!.title).toBe("aviso 4");
  });

  it("marca um como visto, ou todos", async () => {
    const userId = newUser();
    await addToInbox(userId, { title: "a", body: "" });
    await addToInbox(userId, { title: "b", body: "" });
    await addToInbox(userId, { title: "c", body: "" });
    const [c] = (await getInbox(userId)).items;
    await markInboxRead(userId, c.id);
    let inbox = await getInbox(userId);
    expect(inbox.unread).toBe(2);
    expect(inbox.items.find((item) => item.id === c.id)?.read).toBe(true);

    await markInboxRead(userId);
    inbox = await getInbox(userId);
    expect(inbox.unread).toBe(0);
    // Sem caixa ainda: não quebra.
    await expect(markInboxRead(newUser())).resolves.toBeUndefined();
  });
});
