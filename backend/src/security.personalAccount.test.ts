// Lançamento da conta pessoal de alguém só quem criou mexe (a mesma regra de
// canManageTransaction) -- também quando ele nasceu de uma contribuição
// de meta, que qualquer membro do grupo vê.
import { describe, expect, it } from "vitest";
import { createTestGroup } from "./test-helpers";
import { createGoal, listContributions, moveGoalMoney, updateContribution } from "./modules/goals/goals.service";
import { PartnerPersonalEntryError } from "./utils/errors";

describe("contribuição de meta tirada da conta pessoal", () => {
  it("o parceiro não corrige nem apaga", async () => {
    const { userAId, userBId, personalAccountId } = await createTestGroup();
    const goal = await createGoal(userAId, { name: "Viagem", emoji: null, photoDataUrl: null, targetAmount: 5000, deadline: null });
    await moveGoalMoney(userAId, goal.id, { direction: "deposit", amount: 300, accountId: personalAccountId });
    const [contribution] = await listContributions(userAId, goal.id);

    await expect(updateContribution(userBId, goal.id, contribution.id, 100)).rejects.toBeInstanceOf(PartnerPersonalEntryError);
    await expect(updateContribution(userBId, goal.id, contribution.id, null)).rejects.toBeInstanceOf(PartnerPersonalEntryError);

    const [after] = await listContributions(userAId, goal.id);
    expect(after.amount).toBe("300.00");
    await updateContribution(userAId, goal.id, contribution.id, 250);
    expect((await listContributions(userAId, goal.id))[0].amount).toBe("250.00");
  });
});
