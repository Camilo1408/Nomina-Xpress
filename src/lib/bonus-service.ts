import type { BonusApplied } from "@/lib/bonuses";
import { resolveFixedItems, type FixedItemEmployee } from "@/lib/fixed-item-service";

export interface EmployeeBonuses {
  bonuses: BonusApplied[];
  totalBonuses: number;
}

/** Bonos de cada empleado en [from, to]. Las reglas están en `resolveFixedItems`. */
export async function resolveBonusesForEmployees(
  tenantId: string,
  from: string,
  to: string,
  employees: FixedItemEmployee[]
): Promise<Map<string, EmployeeBonuses>> {
  const items = await resolveFixedItems("BONUS", tenantId, from, to, employees);
  return new Map(
    [...items].map(([employeeId, { applied, total }]) => [
      employeeId,
      { bonuses: applied.map(({ itemId, ...line }) => ({ bonusId: itemId, ...line })), totalBonuses: total },
    ])
  );
}
