// Empréstimos: total de cada lado no topo e as opções na folha da pessoa.
import { beforeEach, describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { ME, members } from "../test/fakeAuth";
import { renderPage } from "../test/render";
import { LoansPage } from "./LoansPage";

const loan = {
  id: "l1",
  direction: "lent",
  personName: "João",
  amount: "300.00",
  lentAt: "2026-01-12",
  dueDate: null,
  note: "Conserto do carro",
  accountId: null,
  repayments: [{ id: "r1", amount: "100.00", receivedAt: "2026-02-05", accountId: null }],
  status: "open",
  received: "100.00",
  interest: "0.00",
  totalOwed: "300.00",
  interestRateMonthly: null,
  installmentAmount: null,
  remaining: "200.00",
  remainingAtDue: null,
  isOverdue: false,
  ownerUserId: ME,
  isMine: true,
};
const summary = { outstanding: "200.00", overdue: "0", overdueCount: 0, dueSoon: "0", noDueDate: "200.00", openCount: 1 };

beforeEach(() => {
  onApi("GET", "/loans", {
    loans: [
      loan,
      { ...loan, id: "l2", direction: "borrowed", personName: "Tia Rosa", repayments: [], received: "0.00", remaining: "50.00" },
      { ...loan, id: "l3", personName: "Bia", status: "forgiven" },
    ],
    summary,
    owedSummary: { ...summary, outstanding: "50.00" },
    moneyToday: 1000,
    paymentsAhead: [],
  });
  onApi("GET", "/groups/me", { accounts: [], members });
});

describe("empréstimos", () => {
  it("troca de lado, soma o acerto e recolhe os resolvidos", async () => {
    const screen = await renderPage(<LoansPage />);
    await expect.element(screen.getByText(/Já voltaram R\$\s?100,00/)).toBeVisible();
    await expect.element(screen.getByText(/R\$\s?1\.150,00/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bia/ }).query()).toBeNull();
    await screen.getByRole("button", { name: "Ver resolvidos (1)" }).click();
    await expect.element(screen.getByRole("button", { name: /Bia.*Perdoado/ })).toBeInTheDocument();
    await screen.getByRole("tab", { name: /Eu devo/ }).click();
    await expect.element(screen.getByRole("button", { name: /Tia Rosa/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /João/ }).query()).toBeNull();
  });

  it("a folha tem Recebi, desfaz um recebimento e perdoa com confirmação", async () => {
    onApi("PATCH", "/loans/l1", { ...loan, status: "forgiven" });
    onApi("DELETE", "/loans/l1/repayments/r1", { ...loan, repayments: [] });
    const screen = await renderPage(<LoansPage />);
    await screen.getByRole("button", { name: /João/ }).click();
    await expect.element(screen.getByRole("dialog").getByRole("button", { name: "Recebi" })).toBeVisible();
    await screen.getByRole("button", { name: "Desfazer" }).click();
    await screen.getByRole("alertdialog").getByRole("button", { name: "Desfazer" }).click();
    await expect.poll(() => callsTo("DELETE", "/loans/l1/repayments/r1").length).toBe(1);
    await screen.getByRole("dialog").getByRole("button", { name: "Perdoar" }).click();
    await screen.getByRole("alertdialog").getByRole("button", { name: "Perdoar" }).click();
    await expect.poll(() => callsTo("PATCH", "/loans/l1")[0]?.body).toEqual({ status: "forgiven" });
  });
});
