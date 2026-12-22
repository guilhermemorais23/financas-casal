import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { db } from "../../db/firestore";
import * as mailer from "../../email/mailer";
import { listMemoryErrors } from "../../utils/errorLog";
import "../../utils/opsAlerts";
import { MAX_PER_HOUR, clientErrorHandler } from "./clientErrors.controller";

function send(body: unknown): number {
  let status = 0;
  const res = { status: (code: number) => ((status = code), res), end: () => res, json: () => res };
  clientErrorHandler({ body, header: () => "iPhone" } as unknown as Request, res as unknown as Response);
  return status;
}

describe("erro na tela", () => {
  it("entra no log, avisa o dono uma vez só e tem teto por hora", async () => {
    await db.collection("opsAlerts").doc("client-error").delete();
    const spy = vi.spyOn(mailer, "sendOwnerEmail").mockResolvedValue({ ok: true, provider: "brevo" });

    expect(send({})).toBe(400);
    expect(send({ message: "x".repeat(5000), page: "/dashboard", version: "1.68.0", stack: "at Painel" })).toBe(204);
    const [entry] = listMemoryErrors(1);
    expect(entry).toMatchObject({ source: "tela", path: "/dashboard" });
    expect(entry.message).toHaveLength(300);
    expect(entry.stack).toBe("Versão 1.68.0\niPhone\nat Painel");

    for (let i = 0; i < MAX_PER_HOUR + 5; i++) expect(send({ message: `<b>erro ${i}</b>` })).toBe(204);
    expect(listMemoryErrors(100).filter((e) => e.source === "tela")).toHaveLength(MAX_PER_HOUR);

    // Um aviso só, e sem o de "muitos erros seguidos": quem manda é qualquer um.
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), 3000);
    await new Promise((r) => setTimeout(r, 200));
    expect(spy.mock.calls.map(([subject]) => subject)).toEqual(["[PAR. alerta] O app deu erro na tela de alguém"]);
    spy.mockRestore();
  });
});
