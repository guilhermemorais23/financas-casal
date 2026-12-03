import type { Request, Response } from "express";
import { isValidMonthParam } from "../../utils/month";
import { NoGroupError } from "../groups/groups.service";
import {
  ALLOWED_INSTALLMENT_COUNTS,
  CardNotFoundError,
  ForbiddenError,
  InvalidBuyerError,
  InvalidCategoryError,
  InsufficientAvailableLimitError,
  InvalidInstallmentsError,
  InvalidLimitError,
  NotSecuredCardError,
  PurchaseNotFoundError,
  StatementAlreadyPaidError,
  addPurchase,
  adjustSecuredLimit,
  createCard,
  getStatement,
  listCards,
  listStatements,
  removeCard,
  removePurchase,
  updatePurchase,
  setCardScopeForUser,
  setSecuredSourceForUser,
  setStatementPaidForUser,
  setCardColorForUser,
  addStatementPayment,
  removeStatementPayment,
  InvalidPaymentError,
  PaymentNotFoundError,
  updateCardForUser,
  type CardScope,
} from "./cards.service";
import { CARD_COLORS, type CardColor } from "./cards.repository";
import { isIsoDate, isNonEmptyString, isValidAmount, MAX_DESCRIPTION_LENGTH } from "../../utils/validation";

function isValidDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 31;
}

// O limite é opcional de propósito -- undefined e null significam "sem
// limite"; fora isso, só aceita número positivo.
function isValidLimit(value: unknown): value is number | null {
  return value === null || value === undefined || isValidAmount(value);
}

export async function createCardHandler(req: Request, res: Response) {
  const { name, closingDay, dueDay, scope, limit, limitType, securedFromAccount, color } = req.body ?? {};

  if (
    !isNonEmptyString(name) ||
    !isValidDay(closingDay) ||
    !isValidDay(dueDay) ||
    (scope !== undefined && scope !== "personal" && scope !== "joint") ||
    !isValidLimit(limit) ||
    (limitType !== undefined && limitType !== "normal" && limitType !== "secured") ||
    (securedFromAccount !== undefined && typeof securedFromAccount !== "boolean")
  ) {
    res.status(400).json({
      error:
        "name, closingDay (1-31) and dueDay (1-31) are required; limit (if set) must be a positive number; limitType must be normal or secured",
    });
    return;
  }

  try {
    const card = await createCard(req.user!.id, {
      name: name.trim(),
      closingDay,
      dueDay,
      scope: (scope as CardScope) ?? "joint",
      limit: limit ?? null,
      limitType: limitType ?? "normal",
      securedFromAccount: securedFromAccount ?? true,
      color: (CARD_COLORS as readonly unknown[]).includes(color) ? (color as CardColor) : null,
    });
    res.status(201).json(card);
  } catch (err) {
    if (err instanceof InvalidLimitError) {
      res.status(400).json({ error: "invalid limit" });
      return;
    }
    throw err;
  }
}

export async function listCardsHandler(req: Request, res: Response) {
  try {
    const cards = await listCards(req.user!.id);
    res.status(200).json(cards);
  } catch (err) {
    throw err;
  }
}

export async function updateCardHandler(req: Request, res: Response) {
  const { name, closingDay, dueDay, limit } = req.body ?? {};

  if (
    !isNonEmptyString(name) ||
    !isValidDay(closingDay) ||
    !isValidDay(dueDay) ||
    (limit !== undefined && !isValidLimit(limit))
  ) {
    res.status(400).json({
      error: "name, closingDay (1-31) and dueDay (1-31) are required; limit (if set) must be a positive number",
    });
    return;
  }

  try {
    const card = await updateCardForUser(req.user!.id, req.params.id, {
      name: name.trim(),
      closingDay,
      dueDay,
      limit: limit !== undefined ? limit : undefined,
    });
    res.status(200).json(card);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof InvalidLimitError) {
      res.status(400).json({ error: "invalid limit" });
      return;
    }
    if (err instanceof NotSecuredCardError) {
      res.status(400).json({ error: "a secured card's limit only changes by depositing or withdrawing" });
      return;
    }
    throw err;
  }
}

export async function setSecuredSourceHandler(req: Request, res: Response) {
  const { fromAccount } = req.body ?? {};
  if (typeof fromAccount !== "boolean") {
    res.status(400).json({ error: "fromAccount (boolean) is required" });
    return;
  }

  try {
    const card = await setSecuredSourceForUser(req.user!.id, req.params.id, fromAccount);
    res.status(200).json(card);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof NotSecuredCardError) {
      res.status(400).json({ error: "this card doesn't have a secured limit" });
      return;
    }
    throw err;
  }
}

export async function setCardScopeHandler(req: Request, res: Response) {
  const { scope } = req.body ?? {};
  if (scope !== "personal" && scope !== "joint") {
    res.status(400).json({ error: "scope (personal | joint) is required" });
    return;
  }

  try {
    res.status(200).json(await setCardScopeForUser(req.user!.id, req.params.id, scope));
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    throw err;
  }
}

export async function adjustSecuredLimitHandler(req: Request, res: Response) {
  const { direction, amount } = req.body ?? {};
  if ((direction !== "deposit" && direction !== "withdraw") || !isValidAmount(amount)) {
    res.status(400).json({ error: "direction (deposit | withdraw) and a positive amount are required" });
    return;
  }

  try {
    const card = await adjustSecuredLimit(req.user!.id, req.params.id, { direction, amount });
    res.status(200).json(card);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof NotSecuredCardError) {
      res.status(400).json({ error: "this card doesn't have a secured limit" });
      return;
    }
    if (err instanceof InvalidLimitError) {
      res.status(400).json({ error: "invalid amount" });
      return;
    }
    if (err instanceof InsufficientAvailableLimitError) {
      res.status(409).json({ error: "Não dá pra resgatar mais do que está disponível agora." });
      return;
    }
    throw err;
  }
}

export async function deleteCardHandler(req: Request, res: Response) {
  try {
    await removeCard(req.user!.id, req.params.id);
    res.status(204).send();
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    throw err;
  }
}

export async function getStatementHandler(req: Request, res: Response) {
  const month = typeof req.query.month === "string" ? req.query.month : undefined;
  if (month !== undefined && !isValidMonthParam(month)) {
    res.status(400).json({ error: "invalid month" });
    return;
  }

  try {
    const statement = await getStatement(req.user!.id, req.params.id, month);
    res.status(200).json(statement);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to view this card" });
      return;
    }
    throw err;
  }
}

export async function addPurchaseHandler(req: Request, res: Response) {
  const { description, amount, categoryId, buyerId, purchaseDate, installments, repeatMonths } = req.body ?? {};

  if (
    !isNonEmptyString(description) ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    !isValidAmount(amount) ||
    !isNonEmptyString(buyerId) ||
    !isIsoDate(purchaseDate) ||
    (installments !== undefined && !ALLOWED_INSTALLMENT_COUNTS.includes(installments)) ||
    (repeatMonths !== undefined && repeatMonths !== null && (!Number.isInteger(repeatMonths) || repeatMonths < 1 || repeatMonths > 36))
  ) {
    res.status(400).json({
      error: `description, amount, buyerId and purchaseDate (YYYY-MM-DD) are required; installments (if set) must be one of ${ALLOWED_INSTALLMENT_COUNTS.join(", ")}`,
    });
    return;
  }

  try {
    const purchases = await addPurchase(req.user!.id, req.params.id, {
      description: description.trim(),
      amount,
      categoryId: isNonEmptyString(categoryId) ? categoryId : null,
      buyerId,
      purchaseDate,
      installments: installments ?? 1,
      repeatMonths: typeof repeatMonths === "number" ? repeatMonths : undefined,
    });
    res.status(201).json(purchases);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof InvalidBuyerError || err instanceof InvalidCategoryError || err instanceof InvalidInstallmentsError) {
      res.status(400).json({ error: err.constructor.name });
      return;
    }
    if (err instanceof StatementAlreadyPaidError) {
      res.status(409).json({ error: "statement already paid" });
      return;
    }
    throw err;
  }
}

export async function updatePurchaseHandler(req: Request, res: Response) {
  const { description, amount, categoryId, buyerId, purchaseDate } = req.body ?? {};

  if (
    !isNonEmptyString(description) ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    !isValidAmount(amount) ||
    !isNonEmptyString(buyerId) ||
    !isIsoDate(purchaseDate)
  ) {
    res.status(400).json({ error: "description, amount, buyerId and purchaseDate (YYYY-MM-DD) are required" });
    return;
  }

  try {
    const purchase = await updatePurchase(req.user!.id, req.params.id, req.params.purchaseId, {
      description: description.trim(),
      amount,
      categoryId: isNonEmptyString(categoryId) ? categoryId : null,
      buyerId,
      purchaseDate,
    });
    res.status(200).json(purchase);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError || err instanceof PurchaseNotFoundError) {
      res.status(404).json({ error: "card or purchase not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof InvalidBuyerError || err instanceof InvalidCategoryError) {
      res.status(400).json({ error: err.constructor.name });
      return;
    }
    if (err instanceof StatementAlreadyPaidError) {
      res.status(409).json({ error: "statement already paid" });
      return;
    }
    throw err;
  }
}

export async function listStatementsHandler(req: Request, res: Response) {
  try {
    res.status(200).json(await listStatements(req.user!.id, req.params.id));
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to view this card" });
      return;
    }
    throw err;
  }
}

export async function deletePurchaseHandler(req: Request, res: Response) {
  try {
    await removePurchase(req.user!.id, req.params.id, req.params.purchaseId);
    res.status(204).send();
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError || err instanceof PurchaseNotFoundError) {
      res.status(404).json({ error: "card or purchase not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof StatementAlreadyPaidError) {
      res.status(409).json({ error: "statement already paid" });
      return;
    }
    throw err;
  }
}

export async function setStatementPaidHandler(req: Request, res: Response) {
  const { isPaid } = req.body ?? {};
  if (typeof isPaid !== "boolean") {
    res.status(400).json({ error: "isPaid (boolean) is required" });
    return;
  }
  if (!isValidMonthParam(req.params.month)) {
    res.status(400).json({ error: "invalid month" });
    return;
  }

  try {
    const statement = await setStatementPaidForUser(req.user!.id, req.params.id, req.params.month, isPaid);
    res.status(200).json(statement);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof PurchaseNotFoundError) {
      res.status(400).json({ error: "no purchases in this statement yet" });
      return;
    }
    throw err;
  }
}

// Pagar a fatura (inteira ou uma parte): { amount, paidAt?, accountId? }.
export async function addStatementPaymentHandler(req: Request, res: Response) {
  const { amount, paidAt, accountId } = req.body ?? {};
  if (!isValidMonthParam(req.params.month) || !isValidAmount(amount) || (paidAt !== undefined && !isIsoDate(paidAt))) {
    res.status(400).json({ error: "Informe o valor do pagamento." });
    return;
  }
  try {
    const statement = await addStatementPayment(req.user!.id, req.params.id, req.params.month, {
      amount,
      paidAt,
      accountId: isNonEmptyString(accountId) ? accountId : null,
    });
    res.status(201).json(statement);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    if (err instanceof InvalidPaymentError) {
      res.status(400).json({ error: "Valor maior que o que falta pagar nessa fatura (ou ela já está paga)." });
      return;
    }
    throw err;
  }
}

export async function removeStatementPaymentHandler(req: Request, res: Response) {
  if (!isValidMonthParam(req.params.month)) {
    res.status(400).json({ error: "invalid month" });
    return;
  }
  try {
    res.status(200).json(await removeStatementPayment(req.user!.id, req.params.id, req.params.month, req.params.paymentId));
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError || err instanceof PaymentNotFoundError) {
      res.status(404).json({ error: "payment not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    throw err;
  }
}

// Cor do cartãozinho: { color: "prata" | "rosa" | "azul" | "preto" | "platinado" | null }.
export async function setCardColorHandler(req: Request, res: Response) {
  const { color } = req.body ?? {};
  if (color !== null && !(CARD_COLORS as readonly unknown[]).includes(color)) {
    res.status(400).json({ error: "Cor inválida." });
    return;
  }
  try {
    res.status(200).json(await setCardColorForUser(req.user!.id, req.params.id, color as CardColor | null));
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof CardNotFoundError) {
      res.status(404).json({ error: "card not found" });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: "not allowed to manage this card" });
      return;
    }
    throw err;
  }
}
