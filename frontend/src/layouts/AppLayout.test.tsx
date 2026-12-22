// Moldura do app: a versão no ar aparece ao lado da logo, no celular e no
// PC, sem empurrar nem cobrir o resto do topo.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { members } from "../test/fakeAuth";
import { overlaps, renderPage } from "../test/render";

vi.unmock("../layouts/AppLayout");
// O Firebase de verdade não sobe nos testes (sem chave); a moldura só
// precisa que o módulo exista.
vi.mock("../firebase", () => ({ firebaseAuth: {} }));

const { AppLayout } = await import("./AppLayout");
const { resetNotificationBell } = await import("../components/NotificationBell");
beforeEach(() => resetNotificationBell());

function prepare() {
  onApi("GET", "/groups/me", { members, accounts: [] });
  onApi("GET", "/groups", { groups: [{ id: "group-1", name: "Nós", memberCount: 2 }] });
  onApi("GET", "/feedback/unread", { unread: 0 });
  onApi("GET", "/notifications", { unread: 0, items: [] });
  onApi("GET", "/feedback", { messages: [] });
  onApi("GET", "/assistant/greeting", { text: "Oi" });
}

describe("versão no topo", () => {
  for (const [width, header] of [[390, ".app-mobile-topbar"], [1280, ".app-topnav"]] as const) {
    it(`aparece ao lado da logo sem cobrir nada (${width}px)`, async () => {
      prepare();
      const screen = await renderPage(<AppLayout><p>conteúdo</p></AppLayout>, { width });
      await expect.element(screen.getByText("conteúdo")).toBeVisible();

      const bar = document.querySelector(header)!;
      const version = bar.querySelector(".app-version")!;
      expect(version.textContent).toBe(`v${__APP_VERSION__}`);
      expect(getComputedStyle(version).display).not.toBe("none");
      expect(version.getBoundingClientRect().width).toBeGreaterThan(0);

      // Não cobre a logo nem os outros itens do topo.
      for (const other of bar.querySelectorAll(":scope > *")) {
        if (other !== version && other.getBoundingClientRect().width > 0) expect(overlaps(version, other)).toBe(false);
      }
      // E fica dentro da barra (não vaza da tela).
      expect(version.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    });
  }
});

describe("link do e-mail de resposta (?feedback=1)", () => {
  it("abre o chat uma vez e tira o ?feedback=1 do endereço (senão reabre a cada troca de mês)", async () => {
    prepare();
    const { useLocation } = await import("react-router-dom");
    function Where() {
      const loc = useLocation();
      return <p data-testid="where">{`[${loc.pathname}${loc.search}]`}</p>;
    }
    const screen = await renderPage(
      <AppLayout>
        <Where />
      </AppLayout>,
      { route: "/dashboard?month=2026-11&feedback=1" }
    );
    await expect.element(screen.getByTestId("where")).toHaveTextContent("[/dashboard?month=2026-11]");
    expect(screen.getByTestId("where").element().textContent).not.toContain("feedback");
  });
});

describe("sininho de avisos", () => {
  it("com o topo azul, o texto dos avisos continua na cor do tema (não branco no branco)", async () => {
    prepare();
    onApi("GET", "/notifications", { unread: 0, items: [{ id: "n1", title: "Conta vence amanhã", body: "R$ 10,00", url: "/contas", createdAt: Date.now(), read: false }] });
    const screen = await renderPage(<AppLayout><section className="arc-hero">topo</section></AppLayout>, { width: 390 });
    await screen.getByRole("button", { name: "Avisos" }).click();
    const title = screen.getByText("Conta vence amanhã");
    await expect.element(title).toBeVisible();
    const color = getComputedStyle(title.element()).color;
    const background = getComputedStyle(document.querySelector(".notif-panel")!).backgroundColor;
    expect(color).not.toBe("rgb(255, 255, 255)");
    expect(color).not.toBe(background);
  });

  const now = Date.now();
  const items = [
    { id: "n1", title: "3 lançamentos novos no Nubank", body: "Toque pra revisar e importar pro PAR.", url: "/transacoes", createdAt: now - 5 * 60000, read: false },
    { id: "n2", title: "Conta de luz vence amanhã", body: "R$ 120,00", url: "/contas", createdAt: now - 26 * 3600000, read: true },
  ];

  for (const [width, header] of [[390, ".app-mobile-topbar"], [1280, ".app-topnav"]] as const) {
    it(`aparece no topo com quantos avisos não vistos (${width}px)`, async () => {
      prepare();
      onApi("GET", "/notifications", { unread: 1, items });
      const screen = await renderPage(<AppLayout><p>conteúdo</p></AppLayout>, { width });
      await expect.element(screen.getByText("conteúdo")).toBeVisible();
      const bell = document.querySelector(`${header} .notif-bell`) as HTMLElement;
      expect(bell).toBeTruthy();
      await expect.poll(() => bell.querySelector(".notif-count")?.textContent).toBe("1");
      // Cabe na barra, sem cobrir os vizinhos.
      const bar = document.querySelector(header)!;
      expect(bell.getBoundingClientRect().right).toBeLessThanOrEqual(width);
      for (const other of bar.querySelectorAll(":scope > *")) {
        if (!other.contains(bell) && other.getBoundingClientRect().width > 0) expect(overlaps(bell, other)).toBe(false);
      }

      bell.click();
      await expect.poll(() => document.querySelector(`${header} .notif-panel`)).toBeTruthy();
      const panelRect = document.querySelector(`${header} .notif-panel`)!.getBoundingClientRect();
      expect(panelRect.left).toBeGreaterThanOrEqual(0);
      expect(panelRect.right).toBeLessThanOrEqual(width);
    });
  }

  it("clicar no aviso abre a tela dele e marca como visto", async () => {
    prepare();
    onApi("GET", "/notifications", { unread: 1, items });
    onApi("POST", "/notifications/read", null);
    const { useLocation } = await import("react-router-dom");
    function Where() {
      return <p data-testid="where">{useLocation().pathname}</p>;
    }
    const screen = await renderPage(<AppLayout><Where /></AppLayout>, { width: 1280 });
    const bell = () => document.querySelector(".app-topnav .notif-bell") as HTMLElement;
    await expect.poll(() => bell()?.querySelector(".notif-count")?.textContent).toBe("1");
    bell().click();
    await screen.getByRole("button", { name: /3 lançamentos novos no Nubank/ }).click();
    await expect.element(screen.getByTestId("where")).toHaveTextContent("/transacoes");
    await expect.poll(() => callsTo("POST", "/notifications/read").at(-1)?.body).toEqual({ id: "n1" });
    expect(bell().querySelector(".notif-count")).toBeNull();
  });

  it("aviso do banco mostra os lançamentos ali mesmo (entrou/saiu, valor, nome) sem sair da tela", async () => {
    prepare();
    onApi("GET", "/notifications", {
      unread: 1,
      items: [{
        id: "b1", title: "2 lançamentos novos no Nubank", body: "", url: "/dashboard?importar=banco", createdAt: Date.now(), read: false, more: 1,
        lines: [
          { in: true, amountCents: 5000, name: "Maria Silva", kind: "Pix recebido", date: "2026-12-06" },
          { in: false, amountCents: 3290, name: "Mercado Bom Preço", date: "2026-12-05" },
        ],
      }],
    });
    onApi("POST", "/notifications/read", null);
    const { useLocation } = await import("react-router-dom");
    function Where() {
      return <p data-testid="where">{useLocation().pathname}</p>;
    }
    const screen = await renderPage(<AppLayout><Where /></AppLayout>, { width: 390, route: "/contas" });
    const bell = () => document.querySelector(".app-mobile-topbar .notif-bell") as HTMLElement;
    await expect.poll(() => bell()?.querySelector(".notif-count")?.textContent).toBe("1");
    bell().click();
    await expect.element(screen.getByText("Maria Silva")).toBeVisible();
    await expect.element(screen.getByText(/\+R\$\s?50,00/)).toBeVisible();
    await expect.element(screen.getByText(/−R\$\s?32,90/)).toBeVisible();
    await expect.element(screen.getByText("e mais 1 esperando")).toBeVisible();
    // Tocar no aviso marca como visto e continua na mesma tela.
    await screen.getByText("Mercado Bom Preço").click();
    await expect.poll(() => callsTo("POST", "/notifications/read").at(-1)?.body).toEqual({ id: "b1" });
    expect(screen.getByTestId("where").element().textContent).toBe("/contas");
    // Lançar é só pelo botão.
    await screen.getByRole("button", { name: "Lançar no PAR." }).click();
    await expect.element(screen.getByTestId("where")).toHaveTextContent("/dashboard");
  });

  it("lançou sozinho e não sabe a categoria: pergunta ali mesmo (categoria, descrição, sempre usar)", async () => {
    prepare();
    onApi("GET", "/notifications", {
      unread: 1,
      items: [{
        id: "q1", title: "Entrou R$ 50,00 · qual a categoria?", body: "", url: "/transacoes", createdAt: Date.now(), read: false,
        lines: [{ in: true, amountCents: 5000, name: "Maria Silva", kind: "Pix recebido", date: "2026-12-06", transactionId: "tx-1", ask: true, categoryId: null }],
      }],
    });
    onApi("GET", "/categories", [
      { id: "c-mercado", name: "Mercado", emoji: null, type: "expense" },
      { id: "c-familia", name: "Família", emoji: null, type: "income" },
    ]);
    onApi("POST", "/open-finance/auto/categorize", { ok: true });
    const screen = await renderPage(<AppLayout><p>conteúdo</p></AppLayout>, { width: 390 });
    const bell = () => document.querySelector(".app-mobile-topbar .notif-bell") as HTMLElement;
    await expect.poll(() => bell()?.querySelector(".notif-count")?.textContent).toBe("1");
    bell().click();
    await expect.element(screen.getByText("Já entrou no seu saldo.")).toBeVisible();
    // Entrada: só categorias de receita.
    const select = screen.getByRole("combobox", { name: "Categoria de Maria Silva" });
    await expect.poll(() => Array.from((select.element() as HTMLSelectElement).options).map((o) => o.text)).toEqual(["Escolha a categoria", "Família"]);
    expect(screen.getByRole("button", { name: "Lançar no PAR." }).query()).toBeNull();
    await select.selectOptions("c-familia");
    await screen.getByRole("textbox", { name: "Descrição de Maria Silva" }).fill("Mesada");
    await screen.getByRole("button", { name: "Salvar" }).click();
    await expect.poll(() => callsTo("POST", "/open-finance/auto/categorize").at(-1)?.body).toEqual({
      notificationId: "q1", index: 0, categoryId: "c-familia", description: "Mesada", remember: true,
    });
    await expect.element(screen.getByText(/Família/)).toBeVisible();
    await expect.element(screen.getByText("Mesada")).toBeVisible();
    await expect.poll(() => bell().querySelector(".notif-count")).toBeNull();
  });

  it("sem avisos: explica o que vai aparecer ali", async () => {
    prepare();
    const screen = await renderPage(<AppLayout><p>conteúdo</p></AppLayout>, { width: 1280 });
    await expect.element(screen.getByText("conteúdo")).toBeVisible();
    (document.querySelector(".app-topnav .notif-bell") as HTMLElement).click();
    await expect.element(screen.getByText(/Nenhum aviso por enquanto/)).toBeVisible();
  });
});
