// Metas do casal no Par: criar, ver quanto cada um guardou e guardar mais.
import { beforeEach, describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { ME, PARTNER, fakeAuth, members } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { ParPage } from "./ParPage";

const viagem = {
  id: "g1", name: "Viagem", emoji: null, photoDataUrl: null, targetAmount: "1000.00", currentAmount: "400.00",
  deadline: null, achievedAt: null, items: [],
};

beforeEach(() => {
  onApi("GET", "/groups/me", {
    accounts: [
      { id: "acc-joint", type: "joint", name: "Nossa Conta", balance: 0, ownerUserId: null },
      { id: "acc-me", type: "personal", name: "Eu", balance: 0, ownerUserId: ME },
    ],
    members,
  });
  onApi("GET", /^\/transactions\/summary\?month=/, { byPayer: [], byCategory: [] });
  onApi("GET", "/transactions/balance", { balances: [] });
  onApi("GET", /^\/budgets\/current/, { budget: null, spent: 0 });
  onApi("GET", /^\/transactions\?limit=50&accountId=acc-joint/, []);
});

describe("Par: metas do casal", () => {
  it("sem meta: convida a criar, e a meta criada aparece", async () => {
    let created = false;
    onApi("GET", "/goals", () => (created ? [{ ...viagem, currentAmount: "0.00" }] : []));
    onApi("POST", "/goals", () => {
      created = true;
      return viagem;
    });
    const screen = await renderPage(<ParPage />);
    await expect.element(screen.getByRole("heading", { name: "Metas do casal" })).toBeVisible();
    await screen.getByRole("button", { name: "Criar meta" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByLabelText("Nome").fill("Viagem");
    await dialog.getByLabelText("Valor alvo (R$)").fill("1000");
    await dialog.getByRole("button", { name: "Criar meta" }).click();
    await expect.element(screen.getByRole("button", { name: /Viagem, 0%/ })).toBeVisible();
    expect(callsTo("POST", "/goals")).toHaveLength(1);
  });

  it("tocar na meta mostra quanto cada um guardou e deixa guardar mais", async () => {
    onApi("GET", "/goals", [viagem]);
    onApi("GET", "/goals/g1/people", [{ userId: ME, amount: "250.00" }, { userId: PARTNER, amount: "100.00" }]);
    onApi("POST", "/goals/g1/money", { ...viagem, currentAmount: "450.00" });
    const screen = await renderPage(<ParPage />);
    await screen.getByRole("button", { name: /Viagem, 40%/ }).click();
    const list = screen.getByRole("list", { name: "Quanto cada um guardou" });
    await expect.element(list).toMatchTextContent(/Você\s*R\$\s250,00\s*aisha\s*R\$\s100,00\s*Já tinha\s*R\$\s50,00/);

    await screen.getByRole("button", { name: "Guardar", exact: true }).click();
    await screen.getByLabelText("Valor (R$)").fill("50");
    await screen.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect.poll(() => callsTo("POST", "/goals/g1/money").map((c) => c.body)).toEqual([
      { direction: "deposit", amount: 50, itemId: null, accountId: "acc-me" },
    ]);
    await expect.poll(() => callsTo("GET", "/goals").length).toBe(2);
  });

  it("Metas desligada na Conta: não aparece no Par", async () => {
    onApi("GET", "/goals", [viagem]);
    fakeAuth.user.preferences = {
      usage: "couple", goals: [],
      modules: { cards: true, payables: true, debts: true, loans: true, goals: false, investments: true, reports: true, sheet: false },
    };
    const screen = await renderPage(<ParPage />);
    await expect.element(screen.getByText("Últimos lançamentos")).toBeVisible();
    expect(screen.getByText("Metas do casal").query()).toBeNull();
  });
});
