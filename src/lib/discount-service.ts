import type { DiscountApplied } from "@/lib/discounts";
import { resolveFixedItems, type FixedItemEmployee, type FixedItemInPeriod } from "@/lib/fixed-item-service";

export interface EmployeeDiscounts {
  discounts: DiscountApplied[];
  totalDiscounts: number;
  /** Los mismos valores, quincena por quincena. */
  byPeriod: FixedItemInPeriod[];
}

/** Descuentos de cada empleado en [from, to]. Las reglas están en `resolveFixedItems`. */
export async function resolveDiscountsForEmployees(
  tenantId: string,
  from: string,
  to: string,
  employees: FixedItemEmployee[]
): Promise<Map<string, EmployeeDiscounts>> {
  const items = await resolveFixedItems("DISCOUNT", tenantId, from, to, employees);
  return new Map(
    [...items].map(([employeeId, { applied, byPeriod, total }]) => [
      employeeId,
      { discounts: applied.map(({ itemId, ...line }) => ({ discountId: itemId, ...line })), totalDiscounts: total, byPeriod },
    ])
  );
}
