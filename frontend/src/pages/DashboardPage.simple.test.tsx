// Painel: a sobra do mês no topo, um aviso só (o mais urgente) e os blocos
// Próximas contas, Seus gastos e Últimos lançamentos. Funções desligadas não
// aparecem.
import { describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { fakeAuth, ME, PARTNER } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { currentMonthParam, previousMonthParam } from "../utils/format";
import { MODULE_KEYS, type ModuleKey, type Preferences } from "../utils/preferences";
import { DashboardPage } from "./DashboardPage";

const MONTH = currentMonthParam();

function setup(extra: Record<string, unknown> = {}) {
  onApi("GET", /^\/dashboard\?month=/, {
    group: {
      accounts: [{ id: "acc-me", type: "personal", name: "Eu", balance: 500 }],
      members: [{ id: ME, displayName: "Eu" }, { id: PARTNER, displayName: "Ana" }],
    },
    recent: [], debts: [], summary: { total: "0", byCategory: [] }, balance: { balances: [] },
    budget: { budget: null, spent: 0 }, personalMonthTotals: { income: 3000, expense: 1000 }, trend6m: [], alerts: [],
    ...extra,
  });
  onApi("GET", /^\/transactions\?limit=1/, [{}]);
  onApi("GET", "/open-finance/pending", { total: 0, banks: [] });
  onApi("GET", /^\/transactions\/uncategorized/, { count: 0 });
  onApi("GET", /^\/month-close/, { hasActivity: false });
  onApi("GET", "/recurring-bills/reminders", []);
  onApi("POST", "/onboarding/checklist/dismiss", null);
}

// O valor vem com espaço que não quebra linha: vira espaço comum pra comparar.
const text = (locator: { query: () => Element | null }) => locator.query()?.textContent?.replace(/\s/g, " ") ?? "";
const region = (name: string) => document.querySelector(`[aria-label="${name}"]`);

function prefsWithout(...off: ModuleKey[]): Preferences {
  const modules = Object.fromEntries(MODULE_KEYS.map((key) => [key, !off.includes(key)])) as Preferences["modules"];
  return { usage: "solo", goals: [], modules };
}

const bill = (id: string, title: string, daysUntil: number, extra: Record<string, unknown> = {}) => ({
  id, kind: "recurring", direction: "pay", title, detail: "Conta fixa", amount: 100, dueDate: `${MONTH}-20`, daysUntil, link: "/a-pagar", ...extra,
});

describe("Painel: o topo", () => {
  it("sobra = entrou menos saiu da conta; compra no crédito só conta quando paga a fatura", async () => {
    setup({ personalMonthTotals: { income: 3000, expense: 1000, onCard: 400, cardPaid: 100, savedInCards: 200, lentOut: 0 } });
    const screen = await renderPage(<DashboardPage />);
    const hero = screen.getByRole("region", { name: /^Sobra em/ });
    await expect.poll(() => text(hero)).toContain("R$ 2.100,00");
    await expect.poll(() => text(hero)).toContain("70% do que entrou");
    await expect.poll(() => text(hero)).toContain("Saiu da contaR$ 900,00");
    await expect.poll(() => text(hero)).toContain("Pode gastar R$");
  });

  it("gastou mais do que entrou: não manda gastar", async () => {
    setup({ personalMonthTotals: { income: 1000, expense: 1500 } });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText("Você já gastou tudo que entrou este mês")).toBeVisible();
    expect(screen.getByText(/Pode gastar/).query()).toBeNull();
  });

  it("esconder valores tira todo dinheiro da tela e é lembrado", async () => {
    setup({ upcoming: [bill("u1", "Internet", 1)] });
    const screen = await renderPage(<DashboardPage />);
    await screen.getByRole("button", { name: "Esconder valores" }).click();
    await expect.element(screen.getByRole("button", { name: "Mostrar valores" })).toBeVisible();
    expect(document.body.textContent).not.toMatch(/R\$\s?\d/);
    expect(localStorage.getItem(`par:painel-valores-escondidos:${ME}`)).toBe("1");
  });

  it("Quanto você tem: dia a dia e onde está", async () => {
    setup({
      accountsDaily: [{ day: `${MONTH}-01`, balance: 200 }, { day: `${MONTH}-02`, balance: 500 }],
      savedInGoals: 1500,
      owedOnCards: 300,
    });
    const screen = await renderPage(<DashboardPage />);
    await screen.getByRole("button", { name: /Você tem .* nas contas/ }).click();
    const sheet = screen.getByRole("dialog", { name: "Quanto você tem" });
    await expect.poll(() => text(sheet)).toContain("Nas contas hojeR$ 500,00");
    await sheet.getByRole("button", { name: "Onde está" }).click();
    await expect.poll(() => text(sheet)).toContain("R$ 2.000,00");
    await expect.poll(() => text(sheet)).toContain("Tirando o que você deveR$ 1.700,00");
  });

  it("mês passado: só a sobra e os gastos", async () => {
    setup();
    const screen = await renderPage(<DashboardPage />, { route: `/dashboard?month=${previousMonthParam(MONTH)}` });
    await expect.element(screen.getByRole("region", { name: /^Sobrou em/ })).toBeVisible();
    expect(region("Seus gastos")).not.toBeNull();
    for (const name of ["Aviso do dia", "Próximas contas", "Últimos lançamentos"]) expect(region(name)).toBeNull();
  });
});

describe("Painel: aviso do dia", () => {
  it("mostra só o mais urgente; os outros abrem no toque", async () => {
    setup({
      upcoming: [bill("u1", "Internet", -1), bill("u2", "Aluguel", 1)],
      balance: { balances: [{ fromUserId: ME, toUserId: PARTNER, amount: 90.65 }] },
      budget: { budget: { capAmount: "1000" }, spent: 960 },
    });
    const screen = await renderPage(<DashboardPage />);
    const notice = screen.getByRole("region", { name: "Aviso do dia" });
    await expect.poll(() => text(notice)).toBe("Internet venceu há 1 dia, R$ 100,00Mais 3 avisos");
    // A vencida já está no aviso: a lista não repete.
    await expect.poll(() => text(screen.getByRole("region", { name: "Próximas contas" }))).not.toContain("Internet");
    await notice.getByRole("button", { name: "Mais 3 avisos" }).click();
    await expect.poll(() => text(notice)).toContain("Aluguel vence amanhã");
    await expect.poll(() => text(notice)).toContain("Você deve R$ 90,65 pra Ana");
    await expect.poll(() => text(notice)).toContain("96% do orçamento do mês já foi");
  });

  it("sem nada pra resolver: tudo em dia", async () => {
    setup();
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText("Tudo em dia. Nada para resolver hoje.")).toBeVisible();
  });

  it("conta sem valor certo abre o Já paguei, com o Me lembre mais tarde", async () => {
    const reminder = {
      billId: "b1", title: "Luz", month: MONTH, dueDate: `${MONTH}-20`, daysUntil: 0, amountMode: "estimate", expectedAmount: 100, lastPaidAmount: null,
    };
    setup({ upcoming: [bill("u1", "Luz", 0, { amountMode: "estimate", billId: "b1" })] });
    onApi("GET", /^\/recurring-bills\/reminders/, [reminder]);
    const screen = await renderPage(<DashboardPage />, { route: "/dashboard", path: "/dashboard" });
    await screen.getByRole("button", { name: /Luz vence hoje/ }).click();
    await expect.element(screen.getByRole("dialog", { name: "Quanto foi o Luz?" })).toBeVisible();
    await screen.getByRole("button", { name: "Me lembre mais tarde" }).click();
    await expect.element(screen.getByRole("dialog", { name: "Lembrar quando?" })).toBeVisible();
  });

  it("conta adiada não vira aviso", async () => {
    setup({ upcoming: [bill("u1", "Luz", 0, { amountMode: "estimate", billId: "b1" })] });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText("Tudo em dia. Nada para resolver hoje.")).toBeVisible();
  });
});

describe("Painel: seus gastos", () => {
  const spend = (id: string, description: string, amount: string, paymentMethod: string, extra: Record<string, unknown> = {}) => ({
    id, description, amount, transactionType: "expense", occurredAt: `${MONTH}-05`, categoryName: "Mercado", accountType: "personal", paymentMethod, payerId: ME, ...extra,
  });

  it("tocar na categoria lista os gastos por forma de pagamento", async () => {
    setup({ summary: { total: "400", byCategory: [{ categoryId: "c1", categoryName: "Mercado", categoryEmoji: null, total: "300" }, { categoryId: "c2", categoryName: "Lazer", categoryEmoji: null, total: "100" }] } });
    onApi("GET", /^\/transactions\?month=/, [
      spend("t1", "Feira", "200", "credit"),
      spend("t2", "Padaria", "100", "pix", { accountType: "joint", payerId: PARTNER }),
      spend("t3", "Cinema", "100", "pix", { categoryName: "Lazer" }),
      spend("t4", "Guardado", "50", "pix", { transferKind: "goal" }),
    ]);
    const screen = await renderPage(<DashboardPage />);
    await screen.getByRole("region", { name: "Seus gastos" }).getByRole("button", { name: /Mercado/ }).click();
    const sheet = screen.getByRole("dialog", { name: "Mercado" });
    await expect.poll(() => text(sheet)).toContain("75% dos gastos");
    await expect.poll(() => text(sheet.getByRole("region", { name: "Crédito" }))).toContain("Feira");
    await expect.poll(() => text(sheet.getByRole("region", { name: "Pix" }))).toContain("Nossa Conta, Ana pagou");
    expect(text(sheet)).not.toContain("Cinema");
    expect(text(sheet)).not.toContain("Guardado");
  });

  it("últimos 6 meses: tocar no mês troca os números", async () => {
    setup({ trend6m: [{ month: "2026-01", income: 1000, expense: 700, net: 300 }, { month: "2026-02", income: 2000, expense: 500, net: 1500 }] });
    const screen = await renderPage(<DashboardPage />);
    const card = screen.getByRole("region", { name: "Seus gastos" });
    await card.getByRole("button", { name: "Últimos 6 meses" }).click();
    await expect.poll(() => text(card)).toContain("SobrouR$ 1.500,00");
    await card.getByRole("button", { name: "janeiro" }).click();
    await expect.poll(() => text(card)).toContain("SobrouR$ 300,00");
  });
});

describe("Painel: primeiros passos", () => {
  const checklist = {
    steps: [
      { id: "first_transaction", done: true },
      { id: "invite_partner", done: false },
      { id: "set_budget", done: false },
    ],
    completedAt: null,
  };

  it("mostra o progresso e o atalho de cada passo", async () => {
    setup({ checklist });
    const screen = await renderPage(<DashboardPage />);
    const card = screen.getByRole("region", { name: "Primeiros passos" });
    await expect.element(card.getByText("1 de 3")).toBeVisible();
    await expect.element(card.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    await expect.element(card.getByRole("link", { name: "Convidar" })).toHaveAttribute("href", "/account#convite");
    await expect.element(card.getByRole("link", { name: "Definir" })).toHaveAttribute("href", "/account#orcamento");
    await expect.element(card.getByRole("link", { name: "Lançar" })).not.toBeInTheDocument();
  });

  it("Dispensar avisa o servidor e some na hora", async () => {
    setup({ checklist });
    const screen = await renderPage(<DashboardPage />);
    await screen.getByRole("button", { name: "Dispensar" }).click();
    await expect.element(screen.getByRole("region", { name: "Primeiros passos" })).not.toBeInTheDocument();
    await expect.poll(() => callsTo("POST", "/onboarding/checklist/dismiss").length).toBe(1);
  });

  it("tudo feito: parabéns e Fechar", async () => {
    setup({
      checklist: { steps: checklist.steps.map((step) => ({ ...step, done: true })), completedAt: "2026-11-12T10:00:00Z" },
    });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText("Parabéns! Tudo pronto.")).toBeVisible();
    await screen.getByRole("button", { name: "Fechar" }).click();
    await expect.element(screen.getByText("Parabéns! Tudo pronto.")).not.toBeInTheDocument();
    await expect.poll(() => callsTo("POST", "/onboarding/checklist/dismiss").length).toBe(1);
  });

  it("sem checklist (null) não mostra nada", async () => {
    setup({ checklist: null });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText(/Pode gastar/)).toBeVisible();
    expect(region("Primeiros passos")).toBeNull();
  });
});

describe("Painel: funções desligadas", () => {
  const upcoming = [bill("u1", "Fatura Nubank", 3, { kind: "card", link: "/cards/c1/fatura" }), bill("u2", "Internet", 4)];

  it("cartões desligados: a fatura some das próximas contas", async () => {
    fakeAuth.user.preferences = prefsWithout("cards");
    setup({ upcoming });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByText("Internet")).toBeVisible();
    expect(screen.getByText("Fatura Nubank").query()).toBeNull();
  });

  it("tudo ligado: a fatura aparece e abre a fatura do cartão", async () => {
    setup({ upcoming });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByRole("link", { name: /Fatura Nubank/ })).toHaveAttribute("href", "/cards/c1/fatura");
  });
});

describe("Painel no PC", () => {
  it("tem desenho próprio: sem arco, gráficos e listas à vista sem abas", async () => {
    setup({ accountsDaily: [{ day: `${MONTH}-01`, balance: 200 }], trend6m: [{ month: MONTH, income: 3000, expense: 1000, net: 2000 }] });
    const screen = await renderPage(<DashboardPage />, { width: 1280 });
    await expect.element(screen.getByRole("heading", { name: "Painel" })).toBeVisible();
    for (const name of ["Quanto você tem", "Próximas contas", "Seus gastos", "Últimos 6 meses", "Últimos lançamentos"]) expect(region(name)).not.toBeNull();
    expect(document.querySelector(".arc-hero")).toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
    await screen.getByRole("button", { name: "Esconder valores" }).click();
    expect(document.body.textContent).not.toMatch(/R\$\s?\d/);
  });
});

describe("Painel: limite dos cartões", () => {
  const card = (id: string, name: string, limit: string | null, limitUsed: string | null, color: string | null = null) => ({ id, name, limit, limitUsed, color });
  const cardsSummary = [
    card("c1", "Nubank", "2000.00", "500.00", "preto"),
    card("c2", "Inter", "1000.00", "996.00"),
    card("c3", "Loja", null, null),
    card("c4", "Visa", "1000.00", "0.00"),
  ];

  it("mostra a porcentagem do limite na cor do cartão, o mais usado primeiro", async () => {
    setup({ cardsSummary });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByRole("heading", { name: "Limite dos cartões" })).toBeVisible();
    const rows = [...region("Limite dos cartões")!.querySelectorAll("li")];
    // No celular só cabem três; o link diz quantos são.
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["Inter", "Nubank", "Visa"]);
    expect(rows.map((row) => row.querySelector("b")?.textContent)).toEqual(["99%", "25%", "0%"]);
    expect(rows[1].textContent?.replace(/\s/g, " ")).toContain("R$ 500,00 de R$ 2.000,00");
    const bar = rows[1].querySelector<HTMLElement>(".uso-cartao-bar i")!;
    expect(bar.style.width).toBe("25%");
    expect(getComputedStyle(bar).backgroundColor).toBe("rgb(17, 24, 39)");
    expect(rows[1].querySelector("a")?.getAttribute("href")).toBe("/cards/c1/fatura");
    await expect.element(screen.getByRole("link", { name: "Ver os 4" })).toHaveAttribute("href", "/cards");
  });

  it("sem limite cadastrado: pede o limite em vez de mostrar porcentagem", async () => {
    setup({ cardsSummary: [cardsSummary[2]] });
    const screen = await renderPage(<DashboardPage />);
    await expect.element(screen.getByRole("link", { name: /Loja.*Cadastre o limite/ })).toHaveAttribute("href", "/cards");
  });

  it("some sem cartão, com a função desligada e em mês passado", async () => {
    setup({ cardsSummary: [] });
    const empty = await renderPage(<DashboardPage />);
    await expect.element(empty.getByText(/Pode gastar/)).toBeVisible();
    expect(region("Limite dos cartões")).toBeNull();
    await empty.unmount();

    setup({ cardsSummary });
    const past = await renderPage(<DashboardPage />, { route: `/dashboard?month=${previousMonthParam(MONTH)}` });
    await expect.element(past.getByRole("region", { name: /^Sobr/ })).toBeVisible();
    expect(region("Limite dos cartões")).toBeNull();
    await past.unmount();

    fakeAuth.user.preferences = prefsWithout("cards");
    const off = await renderPage(<DashboardPage />);
    await expect.element(off.getByText(/Pode gastar/)).toBeVisible();
    expect(region("Limite dos cartões")).toBeNull();
  });
});
