import type { Request, Response } from "express";
import { NoGroupError } from "../groups/groups.service";
import { toCsv } from "../../utils/csv";
import {
  InvalidAccountError,
  InvalidCategoryError,
  InvalidMonthError,
  InvalidPayerError,
  InvalidRecurrenceError,
  InvalidRecurringUpdateError,
  InvalidSettlementAmountError,
  NotSplitError,
  SecuredCardTransferError,
  TransactionNotFoundError,
  UnsupportedSplitTypeError,
  cancelRecurringForUser,
  createTransaction,
  InvalidBulkDeleteError,
  MAX_BULK_DELETE,
  exportTransactionsForUser,
  getBalance,
  getYearlySummaryForUser,
  InvalidYearError,
  LinkedTransactionError,
  getMonthlySummaryForUser,
  listTransactions,
  setSplitSettledForUser,
  updateRecurringForUser,
  updateTransactionForUser,
} from "./transactions.service";
import { deleteTransactionsUndoingLinked, deleteTransactionUndoingLinked } from "./linkedUndo";
import { moveTransactionForUser } from "./moveAccount.service";
import { CardNotFoundError } from "../cards/cards.service";
import { PAYMENT_METHODS, type PaymentMethod, type SplitType, type TransactionType } from "./transactions.repository";
import { isIsoDate, isNonEmptyString, isValidAmount, MAX_DESCRIPTION_LENGTH, parseTags } from "../../utils/validation";

// undefined = não enviado, null = "não informado" (apaga ao editar).
function isValidPaymentMethod(value: unknown): boolean {
  return value === undefined || value === null || PAYMENT_METHODS.includes(value as PaymentMethod);
}

export async function createTransactionHandler(req: Request, res: Response) {
  const {
    accountId,
    categoryId,
    payerId,
    description,
    amount,
    transactionType,
    occurredAt,
    isPrivate,
    splitType,
    recurringMonths,
    paymentMethod,
  } = req.body ?? {};
  const tags = parseTags(req.body?.tags);

  if (
    tags === null ||
    !isNonEmptyString(accountId) ||
    !isNonEmptyString(payerId) ||
    !isNonEmptyString(description) ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    !isIsoDate(occurredAt) ||
    !isValidAmount(amount) ||
    (transactionType !== undefined && transactionType !== "expense" && transactionType !== "income") ||
    (recurringMonths !== undefined && recurringMonths !== null && typeof recurringMonths !== "number") ||
    !isValidPaymentMethod(paymentMethod)
  ) {
    res.status(400).json({
      error: "accountId, payerId, description, amount and occurredAt are required; paymentMethod (if set) must be credit, debit, pix or cash",
    });
    return;
  }

  try {
    const transaction = await createTransaction(req.user!.id, {
      accountId,
      categoryId: isNonEmptyString(categoryId) ? categoryId : null,
      payerId,
      description: description.trim(),
      amount,
      transactionType: (transactionType as TransactionType) ?? "expense",
      occurredAt,
      isPrivate: Boolean(isPrivate),
      splitType: (splitType as SplitType) ?? "none",
      paymentMethod: (paymentMethod as PaymentMethod | null | undefined) ?? null,
      recurring: typeof recurringMonths === "number" ? { months: recurringMonths } : undefined,
      tags,
    });
    res.status(201).json(transaction);
  } catch (err) {
    if (
      err instanceof InvalidAccountError ||
      err instanceof InvalidPayerError ||
      err instanceof InvalidCategoryError ||
      err instanceof UnsupportedSplitTypeError ||
      err instanceof InvalidRecurrenceError
    ) {
      res.status(400).json({ error: err.constructor.name });
      return;
    }
    throw err;
  }
}

export async function listTransactionsHandler(req: Request, res: Response) {
  // 500, e não 100: a tela Relatórios monta os totais e agrupamentos a partir
  // desta lista, e um mês movimentado cortado em 100 linhas deixava todos os
  // números errados.
  const limit = Math.min(Number(req.query.limit) || 20, 500);
  const month = typeof req.query.month === "string" ? req.query.month : undefined;
  const accountId = typeof req.query.accountId === "string" ? req.query.accountId : undefined;

  try {
    const transactions = await listTransactions(req.user!.id, limit, month, accountId);
    res.status(200).json(transactions);
  } catch (err) {
    if (err instanceof InvalidMonthError) {
      res.status(400).json({ error: "invalid month" });
      return;
    }
    throw err;
  }
}

export async function getBalanceHandler(req: Request, res: Response) {
  try {
    const balance = await getBalance(req.user!.id);
    res.status(200).json(balance);
  } catch (err) {
    throw err;
  }
}

export async function getSummaryHandler(req: Request, res: Response) {
  const month = typeof req.query.month === "string" ? req.query.month : undefined;
  const scope = req.query.scope === "visible" ? "visible" : "joint";

  try {
    const summary = await getMonthlySummaryForUser(req.user!.id, month, scope);
    res.status(200).json(summary);
  } catch (err) {
    if (err instanceof InvalidMonthError) {
      res.status(400).json({ error: "invalid month" });
      return;
    }
    throw err;
  }
}

export async function getYearlySummaryHandler(req: Request, res: Response) {
  const year = typeof req.query.year === "string" ? req.query.year : undefined;
  const scope = req.query.scope === "joint" ? "joint" : "visible";

  try {
    const summary = await getYearlySummaryForUser(req.user!.id, year, scope);
    res.status(200).json(summary);
  } catch (err) {
    if (err instanceof InvalidYearError) {
      res.status(400).json({ error: "invalid year" });
      return;
    }
    throw err;
  }
}

const CSV_HEADER = ["Data", "Descricao", "Categoria", "Tipo", "Valor", "Conta", "Pagamento", "Privado"];

const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  credit: "Credito",
  debit: "Debito",
  pix: "Pix",
  cash: "Dinheiro",
};

export async function exportTransactionsHandler(req: Request, res: Response) {
  const month = typeof req.query.month === "string" ? req.query.month : undefined;

  try {
    const transactions = await exportTransactionsForUser(req.user!.id, month);
    const rows = transactions.map((tx) => [
      tx.occurredAt,
      tx.description,
      tx.categoryName ?? "Sem categoria",
      tx.transactionType === "income" ? "Receita" : "Despesa",
      tx.amount,
      tx.accountType === "joint" ? "Conjunta" : "Pessoal",
      tx.paymentMethod ? PAYMENT_METHOD_LABEL[tx.paymentMethod] : "",
      tx.isPrivate ? "Sim" : "Nao",
    ]);
    const csv = toCsv([CSV_HEADER, ...rows]);
    const filename = `par-transacoes-${month ?? "todos"}.csv`;

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    // BOM de UTF-8 pro Excel (que senão chuta Latin-1) mostrar os acentos certo.
    res.status(200).send("﻿" + csv);
  } catch (err) {
    if (err instanceof InvalidMonthError) {
      res.status(400).json({ error: "invalid month" });
      return;
    }
    throw err;
  }
}

export async function updateTransactionHandler(req: Request, res: Response) {
  const { description, amount, transactionType, categoryId, occurredAt, payerId, accountId, paymentMethod } =
    req.body ?? {};
  const tags = parseTags(req.body?.tags);

  if (
    tags === null ||
    (description !== undefined && (!isNonEmptyString(description) || description.length > MAX_DESCRIPTION_LENGTH)) ||
    (amount !== undefined && !isValidAmount(amount)) ||
    (transactionType !== undefined && transactionType !== "expense" && transactionType !== "income") ||
    (occurredAt !== undefined && !isIsoDate(occurredAt)) ||
    (categoryId !== undefined && categoryId !== null && !isNonEmptyString(categoryId)) ||
    (payerId !== undefined && !isNonEmptyString(payerId)) ||
    (accountId !== undefined && !isNonEmptyString(accountId)) ||
    !isValidPaymentMethod(paymentMethod)
  ) {
    res.status(400).json({ error: "invalid transaction update" });
    return;
  }

  try {
    const transaction = await updateTransactionForUser(req.user!.id, req.params.id, {
      description: description !== undefined ? description.trim() : undefined,
      amount,
      transactionType: transactionType as TransactionType | undefined,
      categoryId,
      occurredAt,
      payerId,
      accountId,
      paymentMethod: paymentMethod as PaymentMethod | null | undefined,
      tags,
    });
    res.status(200).json(transaction);
  } catch (err) {
    if (!respondToEditError(err, res)) throw err;
  }
}

// Erros de quem mexe num lançamento (editar ou passar de conta) -> resposta.
// false = não é um deles; quem chamou relança.
function respondToEditError(err: unknown, res: Response): boolean {
  if (err instanceof NoGroupError || err instanceof TransactionNotFoundError || err instanceof CardNotFoundError) {
    res.status(404).json({ error: "transaction not found" });
  } else if (err instanceof LinkedTransactionError) {
    res.status(409).json({ error: LINKED_MESSAGES[err.kind], code: "linked_transaction" });
  } else if (err instanceof SecuredCardTransferError) {
    res.status(409).json({ error: transferLockedMessage(err) });
  } else if (err instanceof InvalidCategoryError) {
    res.status(400).json({ error: "InvalidCategoryError" });
  } else if (err instanceof InvalidAccountError) {
    res.status(400).json({ error: "InvalidAccountError" });
  } else if (err instanceof InvalidPayerError) {
    res.status(400).json({ error: "InvalidPayerError" });
  } else {
    return false;
  }
  return true;
}

// PATCH /transactions/:id/account { to: "personal" | "joint" }
export async function moveTransactionHandler(req: Request, res: Response) {
  const to = req.body?.to;
  if (to !== "personal" && to !== "joint") {
    res.status(400).json({ error: "to deve ser personal ou joint" });
    return;
  }
  try {
    res.status(200).json(await moveTransactionForUser(req.user!.id, req.params.id, to));
  } catch (err) {
    if (!respondToEditError(err, res)) throw err;
  }
}

function transferLockedMessage(err: Error): string {
  if (err.message === "loan") return "Esse lançamento é de um empréstimo. Mexa nele pela página Empréstimos.";
  if (err.message === "goal") return "Esse valor foi guardado numa meta. Use Retirar na página Metas.";
  return "Esse valor foi guardado no cartão. Use Resgatar na página Cartões.";
}

const LINKED_MESSAGES: Record<LinkedTransactionError["kind"], string> = {
  card_statement: "Esse lançamento é o pagamento de uma fatura. Pra desfazer, desmarque a fatura como paga na página Cartões.",
  debt_installment: "Esse lançamento é uma parcela de dívida. Pra desfazer, desmarque a parcela na página Dívidas.",
  settlement: "Esse lançamento é um reembolso. Pra desfazer, marque a despesa dividida original como em aberto de novo.",
  shopping: "Esse lançamento veio da lista de compras. Pra desfazer, desmarque o item na lista.",
  card_purchase: "Essa é uma compra no cartão de crédito. Edite ou apague pela fatura do cartão.",
  card_payment: "Esse é um pagamento de fatura. Pra desfazer, tire o pagamento na fatura do cartão.",
};

export async function deleteTransactionHandler(req: Request, res: Response) {
  try {
    // Parcela de dívida e pagamento de fatura: desfaz na origem (linkedUndo.ts).
    await deleteTransactionUndoingLinked(req.user!.id, req.params.id);
    res.status(204).send();
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof TransactionNotFoundError) {
      res.status(404).json({ error: "transaction not found" });
      return;
    }
    if (err instanceof LinkedTransactionError) {
      res.status(409).json({ error: LINKED_MESSAGES[err.kind], code: "linked_transaction" });
      return;
    }
    if (err instanceof SecuredCardTransferError) {
      res.status(409).json({ error: transferLockedMessage(err) });
      return;
    }
    throw err;
  }
}

// Cancela uma série recorrente a partir desta ocorrência (esta + todas as
// futuras); as passadas ficam no extrato sem mudança.
export async function cancelRecurringHandler(req: Request, res: Response) {
  try {
    const result = await cancelRecurringForUser(req.user!.id, req.params.id);
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof TransactionNotFoundError) {
      res.status(404).json({ error: "transaction not found" });
      return;
    }
    throw err;
  }
}

// Reescreve valor e descrição nesta ocorrência e em todas as futuras da mesma
// série (ex.: o aluguel subiu) -- as passadas nunca são tocadas.
export async function updateRecurringHandler(req: Request, res: Response) {
  const { amount, description } = req.body ?? {};
  if (
    (amount !== undefined && !isValidAmount(amount)) ||
    (description !== undefined && (!isNonEmptyString(description) || description.length > MAX_DESCRIPTION_LENGTH))
  ) {
    res.status(400).json({ error: "invalid recurring update" });
    return;
  }

  try {
    const result = await updateRecurringForUser(req.user!.id, req.params.id, {
      amount,
      description: description !== undefined ? description.trim() : undefined,
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof TransactionNotFoundError) {
      res.status(404).json({ error: "transaction not found" });
      return;
    }
    if (err instanceof InvalidRecurringUpdateError) {
      res.status(400).json({ error: "invalid recurring update" });
      return;
    }
    throw err;
  }
}

// Marca um gasto dividido como acertado (alguém devolveu a sua parte fora do
// app) ou reabre -- não muda o valor do lançamento.
export async function setSplitSettledHandler(req: Request, res: Response) {
  const { isSettled, amount } = req.body ?? {};
  if (typeof isSettled !== "boolean") {
    res.status(400).json({ error: "isSettled must be a boolean" });
    return;
  }
  // O valor só importa (e é obrigatório) ao acertar -- reabrir nunca precisa,
  // só apaga o lançamento de reembolso criado antes.
  if (isSettled && !isValidAmount(amount)) {
    res.status(400).json({ error: "amount is required and must be a positive number when isSettled is true" });
    return;
  }

  try {
    const transaction = await setSplitSettledForUser(req.user!.id, req.params.id, isSettled, amount);
    res.status(200).json(transaction);
  } catch (err) {
    if (err instanceof NoGroupError || err instanceof TransactionNotFoundError) {
      res.status(404).json({ error: "transaction not found" });
      return;
    }
    if (err instanceof NotSplitError) {
      res.status(400).json({ error: "transaction is not split" });
      return;
    }
    if (err instanceof InvalidSettlementAmountError) {
      res.status(400).json({ error: "invalid amount" });
      return;
    }
    throw err;
  }
}

// Excluir vários (Relatórios > Selecionar).
export async function bulkDeleteHandler(req: Request, res: Response) {
  const { transactionIds } = req.body ?? {};
  if (!Array.isArray(transactionIds) || !transactionIds.every((id) => typeof id === "string" && id.length > 0)) {
    res.status(400).json({ error: "transactionIds is required" });
    return;
  }
  try {
    res.status(200).json(await deleteTransactionsUndoingLinked(req.user!.id, transactionIds));
  } catch (err) {
    if (err instanceof InvalidBulkDeleteError) {
      res.status(400).json({ error: `Selecione entre 1 e ${MAX_BULK_DELETE} lançamentos.` });
      return;
    }
    throw err;
  }
}
