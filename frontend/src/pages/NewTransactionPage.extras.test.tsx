// Lançar: marcações rápidas (Essencial, Recorrente, Parcelado, Reembolsável)
// e o comprovante, que vai pro lançamento depois que o servidor cria.
import { describe, expect, it } from "vitest";
import { callsTo, onApi } from "../test/fakeApi";
import { members } from "../test/fakeAuth";
import { openDetails, renderPage } from "../test/render";
import { NewTransactionPage } from "./NewTransactionPage";

// PNG de 1x1.
const PNG_BYTES = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0)
);

function setup() {
  onApi("GET", "/groups/me", {
    accounts: [{ id: "acc-me", type: "personal", name: "Eu", emoji: null, ownerUserId: "user-me" }],
    members: members.slice(0, 1),
  });
  onApi("GET", "/categories", [{ id: "cat-saude", name: "Saúde", emoji: null, type: "expense" }]);
  onApi("GET", "/cards", []);
  onApi("GET", /^\/categories\/suggest\?/, { categoryId: null, source: null });
  onApi("POST", "/transactions", (call) => ({ id: "tx-new", ...(call.body as object) }));
  onApi("PUT", "/transactions/tx-new/receipt", { ok: true });
}

async function fillBasics(screen: Awaited<ReturnType<typeof renderPage>>) {
  await screen.getByLabelText("Valor (R$)").fill("87,40");
  await screen.getByLabelText("Com o quê").fill("Farmácia");
}

describe("marcações rápidas", () => {
  it("Essencial e Reembolsável viram marcações do lançamento", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await fillBasics(screen);
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByRole("button", { name: "Essencial" }).click();
    await screen.getByRole("button", { name: "Reembolsável" }).click();
    await expect.element(screen.getByRole("button", { name: "Essencial" })).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Salvar despesa" }).click();
    await expect.poll(() => callsTo("POST", "/transactions").length).toBe(1);
    expect(callsTo("POST", "/transactions")[0].body).toMatchObject({ tags: ["essencial", "reembolsável"] });
  });

  it("Recorrente abre o 'repetir por quantos meses' e manda os meses", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await fillBasics(screen);
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByRole("button", { name: "Recorrente" }).click();
    await screen.getByLabelText("Repetir por quantos meses").fill("6");
    await screen.getByRole("button", { name: "Salvar despesa" }).click();
    await expect.poll(() => callsTo("POST", "/transactions").length).toBe(1);
    expect(callsTo("POST", "/transactions")[0].body).toMatchObject({ recurringMonths: 6 });
  });

  it("Parcelado sem cartão cadastrado explica onde cadastrar", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByRole("button", { name: "Parcelado" }).click();
    await expect.element(screen.getByText(/Pra parcelar, cadastre o cartão/)).toBeVisible();
  });
});

describe("comprovante", () => {
  it("a foto vai pro lançamento depois que ele é criado", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await fillBasics(screen);
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByLabelText("Adicionar foto ou comprovante").upload(new File([PNG_BYTES], "nota.png", { type: "image/png" }));
    await expect.element(screen.getByText("nota.png")).toBeVisible();
    await screen.getByRole("button", { name: "Salvar despesa" }).click();
    await expect.poll(() => callsTo("PUT", "/transactions/tx-new/receipt").length).toBe(1);
    const body = callsTo("PUT", "/transactions/tx-new/receipt")[0].body as { dataUrl: string; name: string };
    expect(body.name).toBe("nota.png");
    expect(body.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("arquivo que não é foto nem PDF é recusado na hora", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    await screen.getByLabelText("Adicionar foto ou comprovante").upload(new File(["oi"], "nota.txt", { type: "text/plain" }));
    await expect.element(screen.getByText("Use uma foto (JPG, PNG) ou um PDF.")).toBeVisible();
  });
});

describe("comprovante em PDF", () => {
  it("PDF de 2 MB passa; de 6 MB é recusado com o limite", async () => {
    setup();
    const screen = await renderPage(<NewTransactionPage />, { route: "/transactions/new" });
    await openDetails(screen);
    await screen.getByRole("button", { name: /Mais opções/ }).click();
    const input = screen.getByLabelText("Adicionar foto ou comprovante");
    await input.upload(new File([new Uint8Array(6 * 1024 * 1024)], "grande.pdf", { type: "application/pdf" }));
    await expect.element(screen.getByText("PDF grande demais. O comprovante pode ter até 5 MB.")).toBeVisible();
    await input.upload(new File([new Uint8Array(2 * 1024 * 1024)], "nota.pdf", { type: "application/pdf" }));
    await expect.element(screen.getByText("nota.pdf")).toBeVisible();
  });
});
