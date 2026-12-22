// Erros que acontecem na tela da pessoa (o app quebrou, o login não abriu).
// O app manda pra cá (frontend/src/utils/reportError.ts) e eles entram no
// mesmo log dos erros do servidor: aparecem em Admin > Logs como "tela" e
// avisam o dono por e-mail (utils/opsAlerts.ts).
//
// Sem login de propósito: o erro que mais importa é o de quem não consegue
// entrar. Por isso o texto é tratado como vindo de qualquer um: tamanho
// cortado, limite por IP (app.ts) e um teto por hora pra não gastar a cota de
// gravações do Firestore.
import type { Request, Response } from "express";
import { logError } from "../../utils/errorLog";

const HOUR = 60 * 60 * 1000;
export const MAX_PER_HOUR = 60;
let received: number[] = [];

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export function clientErrorHandler(req: Request, res: Response) {
  const message = text(req.body?.message, 300);
  if (!message) {
    res.status(400).json({ error: "Falta a mensagem do erro." });
    return;
  }
  const now = Date.now();
  received = received.filter((at) => at > now - HOUR);
  if (received.length < MAX_PER_HOUR) {
    received.push(now);
    const version = text(req.body?.version, 20);
    const device = text(req.header("user-agent"), 200);
    const err = new Error(message);
    err.stack = [version && `Versão ${version}`, device, text(req.body?.stack, 2000)].filter(Boolean).join("\n");
    logError("tela", err, { path: text(req.body?.page, 100) || undefined });
  }
  res.status(204).end();
}
