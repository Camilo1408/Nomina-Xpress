import type { DiscountApplied } from "@/lib/discounts";
import { resolveFixedItems, type FixedItemEmployee } from "@/lib/fixed-item-service";

export interface EmployeeDiscounts {
  discounts: DiscountApplied[];
  totalDiscounts: number;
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
    [...items].map(([employeeId, { applied, total }]) => [
      employeeId,
      { discounts: applied.map(({ itemId, ...line }) => ({ discountId: itemId, ...line })), totalDiscounts: total },
    ])
  );
}
