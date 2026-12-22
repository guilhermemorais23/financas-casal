// Cartões: o que falta pagar em destaque e o resto dentro de "Opções".
import { beforeEach, describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { ME, members } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { CardsPage } from "./CardsPage";

const CARD = {
  id: "card-1",
  scope: "personal",
  name: "Cartão Inter",
  closingDay: 28,
  dueDay: 5,
  limit: "170.00",
  limitUsed: "167.46",
  limitType: "secured",
  securedFromAccount: false,
  limitReleases: [{ month: "2026-12", dueDate: "2027-01-05", amount: "167.46", availableAfter: "170.00" }],
  currentStatement: {
    month: "2026-12",
    dueDate: "2027-01-05",
    total: "327.46",
    paid: "160.00",
    remaining: "167.46",
    isPaid: false,
    byPerson: [{ userId: ME, total: "327.46" }],
  },
};

beforeEach(() => {
  onApi("GET", "/groups/me", { members });
  onApi("GET", "/cards", [CARD]);
});

describe("cartões", () => {
  it("fatura paga em parte: mostra só o que falta", async () => {
    const screen = await renderPage(<CardsPage />);
    const card = screen.getByRole("article", { name: "Cartão Inter" });
    const text = () => card.query()?.textContent?.replace(/\s/g, " ") ?? "";
    await expect.poll(text).toContain("Fatura de dezembroR$ 167,46");
    expect(text()).toContain("já pagou R$ 160,00");
    expect(text()).toContain("Ainda dá pra usarR$ 2,54");
    expect(text()).not.toContain("327,46");
  });

  it("guardar mais fica em Opções e manda o valor", async () => {
    onApi("POST", "/cards/card-1/secured-limit", {});
    const screen = await renderPage(<CardsPage />);
    await screen.getByRole("button", { name: "Opções" }).click();
    await screen.getByRole("button", { name: "Guardar mais" }).click();
    await screen.getByLabelText("Quanto vai guardar (R$)").fill("50");
    await screen.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect.poll(() => callsTo("POST", "/cards/card-1/secured-limit").length).toBe(1);
    expect(callsTo("POST", "/cards/card-1/secured-limit")[0].body).toEqual({ direction: "deposit", amount: 50 });
  });

  it("sem cartão nenhum: o formulário é a tela", async () => {
    onApi("GET", "/cards", []);
    const screen = await renderPage(<CardsPage />);
    await expect.element(screen.getByText("Seu primeiro cartão")).toBeVisible();
    await expect.element(screen.getByLabelText("Qual cartão?")).toBeVisible();
  });
});
