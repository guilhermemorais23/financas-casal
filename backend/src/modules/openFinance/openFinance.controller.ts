import type { Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { PluggyError } from "../../utils/pluggy";
import { logError } from "../../utils/errorLog";
import { AutoLineNotFoundError, categorizeAutoLine } from "./autoImport";
import {
  OpenFinanceItemNotFoundError,
  OpenFinanceNotYoursError,
  OpenFinanceRefreshError,
  OpenFinanceUnavailableError,
  createConnectToken,
  getOpenFinanceStatus,
  getPendingSummary,
  markBankSynced,
  processPluggyEvent,
  previewFromBank,
  refreshBankConnection,
  setBankAutoAccount,
  registerItem,
  removeBankConnection,
} from "./openFinance.service";

async function handle(res: Response, work: () => Promise<unknown>, status = 200) {
  try {
    const body = await work();
    if (body === undefined) res.status(204).end();
    else res.status(status).json(body);
  } catch (err) {
    if (err instanceof OpenFinanceUnavailableError) {
      res.status(403).json({ error: "Conectar conta ainda não está disponível pra você.", code: "open_finance_unavailable" });
      return;
    }
    if (err instanceof OpenFinanceItemNotFoundError) {
      res.status(404).json({ error: "Conexão não encontrada." });
      return;
    }
    if (err instanceof OpenFinanceNotYoursError) {
      res.status(403).json({ error: "Essa conexão não foi criada por você." });
      return;
    }
    if (err instanceof OpenFinanceRefreshError) {
      res.status(409).json({ error: "O banco não aceitou atualizar agora. O Meu Pluggy atualiza sozinho algumas vezes por dia; tente de novo mais tarde.", detail: err.message });
      return;
    }
    if (err instanceof PluggyError) {
      res.status(502).json({ error: `O Pluggy não respondeu como esperado: ${err.message}` });
      return;
    }
    throw err;
  }
}

const who = (req: Request) => ({ userId: req.user!.id, email: req.user!.email });

export const statusHandler = (req: Request, res: Response) => handle(res, () => getOpenFinanceStatus(who(req).userId, who(req).email));

export const pendingHandler = (req: Request, res: Response) => handle(res, () => getPendingSummary(who(req).userId, who(req).email));

export const connectTokenHandler = (req: Request, res: Response) =>
  handle(res, () =>
    createConnectToken(who(req).userId, who(req).email, typeof req.body?.itemId === "string" ? req.body.itemId : undefined)
  );

export const registerItemHandler = (req: Request, res: Response) =>
  handle(res, () => registerItem(who(req).userId, who(req).email, String(req.body?.itemId ?? "")), 201);

export const previewHandler = (req: Request, res: Response) =>
  handle(res, () => previewFromBank(who(req).userId, who(req).email, String(req.params.itemId), String(req.body?.accountId ?? "")));

export const syncedHandler = (req: Request, res: Response) =>
  handle(res, async () => {
    await markBankSynced(who(req).userId, who(req).email, String(req.params.itemId), String(req.body?.accountId ?? ""), String(req.body?.until ?? ""));
    return undefined;
  });

export const autoAccountHandler = (req: Request, res: Response) =>
  handle(res, () => setBankAutoAccount(who(req).userId, who(req).email, String(req.params.itemId), req.body?.accountId));

// Resposta do sininho: a categoria do lançamento que entrou sozinho.
export const categorizeHandler = (req: Request, res: Response) =>
  handle(res, async () => {
    try {
      return await categorizeAutoLine(who(req).userId, req.body ?? {});
    } catch (err) {
      if (err instanceof AutoLineNotFoundError) throw new OpenFinanceItemNotFoundError();
      throw err;
    }
  });

export const refreshHandler = (req: Request, res: Response) =>
  handle(res, () => refreshBankConnection(who(req).userId, who(req).email, String(req.params.itemId)));

export const removeHandler = (req: Request, res: Response) =>
  handle(res, async () => {
    await removeBankConnection(who(req).userId, who(req).email, String(req.params.itemId));
    return undefined;
  });

// Chamado pelo Pluggy (sem login): confere o segredo do endereço, responde na
// hora (o Pluggy espera resposta rápida) e processa depois.
export async function webhookHandler(req: Request, res: Response) {
  const expected = process.env.PLUGGY_WEBHOOK_SECRET?.trim();
  const got = typeof req.query.token === "string" ? req.query.token : "";
  const ok = !!expected && got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  if (!ok) {
    res.status(expected ? 403 : 503).end();
    return;
  }
  res.status(200).json({ ok: true });
  void processPluggyEvent(req.body).catch((err) => logError("pluggy-webhook", err));
}
