import type { BonusApplied } from "@/lib/bonuses";
import { resolveFixedItems, type FixedItemEmployee, type FixedItemInPeriod } from "@/lib/fixed-item-service";

export interface EmployeeBonuses {
  bonuses: BonusApplied[];
  totalBonuses: number;
  /** Los mismos valores, quincena por quincena. */
  byPeriod: FixedItemInPeriod[];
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
    [...items].map(([employeeId, { applied, byPeriod, total }]) => [
      employeeId,
      { bonuses: applied.map(({ itemId, ...line }) => ({ bonusId: itemId, ...line })), totalBonuses: total, byPeriod },
    ])
  );
}
