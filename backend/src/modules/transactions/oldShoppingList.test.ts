// A Lista de compras saiu do app. Os gastos que ela lançou continuam no
// extrato e viram lançamentos comuns (antes, só a tela dela podia desfazer).
import { describe, expect, it } from "vitest";
import { db } from "../../db/firestore";
import { createTestGroup } from "../../test-helpers";
import { todayInBrazil } from "../../utils/month";
import { findTransactionById } from "./transactions.repository";
import { createTransaction, deleteTransactionForUser, updateTransactionForUser } from "./transactions.service";

describe("gasto lançado pela antiga Lista de compras", () => {
  it("continua no extrato, dá pra corrigir o valor e excluir", async () => {
    const { groupId, userAId, jointAccountId } = await createTestGroup();
    const tx = await createTransaction(userAId, {
      accountId: jointAccountId,
      categoryId: null,
      payerId: userAId,
      description: "Arroz",
      amount: 30,
      transactionType: "expense",
      occurredAt: todayInBrazil(),
      isPrivate: false,
      splitType: "none",
    });
    await db.collection("transactions").doc(tx.id).update({ linkKind: "shopping" });
    await db.collection("shoppingItems").add({ groupId, name: "Arroz", isChecked: true, transactionId: tx.id });

    expect((await findTransactionById(tx.id))?.linkKind).toBeNull();
    await updateTransactionForUser(userAId, tx.id, { amount: 45 });
    expect(Number((await findTransactionById(tx.id))?.amount)).toBe(45);
    await deleteTransactionForUser(userAId, tx.id);
    expect(await findTransactionById(tx.id)).toBeNull();
  });
});
