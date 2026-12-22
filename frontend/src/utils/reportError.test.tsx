import { FirebaseError } from "firebase/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authErrorMessage } from "../auth/firebaseErrors";
import { cleanPath, reportError, resetReports } from "./reportError";

const bodies = () => vi.mocked(window.fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

describe("erro da tela vai pro servidor", () => {
  beforeEach(() => {
    resetReports();
    vi.spyOn(window, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("manda uma vez, sem e-mail nem código de convite", () => {
    const error = new TypeError("não achou ana@exemplo.com em /invite/segredo123");
    reportError(error);
    reportError(error);
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({ message: "TypeError: não achou (email) em /invite/...", version: __APP_VERSION__ });
    expect(JSON.stringify(bodies()[0])).not.toContain("segredo123");
    expect(cleanPath("/r/abc123")).toBe("/r/...");
    expect(cleanPath("/cards/c1/fatura")).toBe("/cards/c1/fatura");
  });

  it("não manda queda de internet, e para depois de cinco", () => {
    reportError(new TypeError("Failed to fetch"));
    reportError(new TypeError("Load failed"));
    reportError(undefined);
    expect(bodies()).toHaveLength(0);
    for (let i = 0; i < 9; i++) reportError(new Error(`erro ${i}`));
    expect(bodies()).toHaveLength(5);
  });

  it("login: só o erro que o app não conhece", () => {
    authErrorMessage(new FirebaseError("auth/invalid-credential", "senha"), "Não foi possível entrar");
    expect(bodies()).toHaveLength(0);
    expect(authErrorMessage(new FirebaseError("auth/internal-error", "quebrou"), "Não foi possível entrar")).toBe("Não foi possível entrar");
    expect(bodies()[0].message).toContain("quebrou");
  });
});
