// ============================================================================
// MÓDULO notifications -- endereços /api/notifications
// ============================================================================
// O que faz: o sininho do topo -- lista os avisos guardados e marca como
//            vistos.
// Quem chama: components/NotificationBell.tsx.
// ============================================================================
import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../middleware/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { getInbox, markInboxRead } from "./notifications.service";

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);

notificationsRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await getInbox(req.user!.id));
  })
);

// Corpo { id } marca um; sem id, marca todos.
notificationsRouter.post(
  "/read",
  asyncHandler(async (req: Request, res: Response) => {
    const id = typeof req.body?.id === "string" && req.body.id ? req.body.id : undefined;
    await markInboxRead(req.user!.id, id);
    res.status(204).end();
  })
);
