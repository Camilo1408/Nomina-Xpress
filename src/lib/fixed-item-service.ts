// Bonos y descuentos fijos contra la base: qué se aplica en un periodo y cómo se guarda un
// cambio con vigencia (RN-26). Los dos funcionan igual; solo cambian la tabla y el signo.

import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma";
import {
  bonusAppliesToEmployee,
  biweeklyPeriodsInRange,
  computeBonusApplied,
  type BonusApplied,
  type BonusFrequency,
  type BonusMonthlyMode,
} from "@/lib/bonuses";
import { HISTORY_START, overlapsRange, type ActivePeriodLike } from "@/lib/employee-history";
import {
  configForQuincena,
  parseConfig,
  quincenaEnd,
  quincenaStart,
  sameConfig,
  serializeConfig,
  type FixedItemConfig,
  type FixedItemVersionLike,
} from "@/lib/fixed-items";
import { todayColombia } from "@/lib/utils";

export type FixedItemKind = "BONUS" | "DISCOUNT";

/** Empleado con lo necesario para decidir en qué quincenas le corresponde (ver `fixedItemRefs`). */
export interface FixedItemEmployee {
  id: string;
  payType: string;
  active: boolean;
  activePeriods: ActivePeriodLike[];
}

export type FixedItemApplied = Omit<BonusApplied, "bonusId"> & { itemId: string };

/** Lo que un bono o descuento fijo aportó en UNA quincena. */
export interface FixedItemInPeriod {
  name: string;
  description: string | null;
  frequency: BonusFrequency;
  monthlyMode: BonusMonthlyMode | null;
  /** Primer día de la quincena. */
  quincena: string;
  amount: number;
}

export interface FixedItemsOfEmployee {
  applied: FixedItemApplied[];
  /** Los mismos valores de `applied`, sin sumar entre quincenas: suman también `total`. */
  byPeriod: FixedItemInPeriod[];
  total: number;
}

/**
 * Bonos o descuentos de cada empleado en [from, to]. El rango se descompone en quincenas y en
 * cada una:
 *  - vale la configuración vigente en esa quincena;
 *  - solo cuenta si el empleado estuvo activo algún día de ella: a un retirado se le aplican
 *    hasta la quincena en que salió, y a quien ingresa, desde la de su ingreso.
 * Así un rango largo suma lo mismo que consultar sus quincenas una por una. Si el valor cambió
 * dentro del rango, sale una línea por cada valor.
 */
export async function resolveFixedItems(
  kind: FixedItemKind,
  tenantId: string,
  from: string,
  to: string,
  employees: FixedItemEmployee[]
): Promise<Map<string, FixedItemsOfEmployee>> {
  const result = new Map<string, FixedItemsOfEmployee>();
  for (const emp of employees) result.set(emp.id, { applied: [], byPeriod: [], total: 0 });
  if (employees.length === 0) return result;

  const query = {
    where: { tenantId },
    include: { assignments: { where: { active: true } }, versions: true },
  };
  const items = kind === "BONUS" ? await prisma.bonus.findMany(query) : await prisma.discount.findMany(query);
  if (items.length === 0) return result;

  const periods = biweeklyPeriodsInRange(from, to).map((p) => {
    const start = quincenaStart(p.start);
    const end = quincenaEnd(start);
    return { start, firstHalf: p.firstHalf, from: p.start, to: to >= p.start && to < end ? to : end };
  });
  const configs = items.map((item) => periods.map((p) => configForQuincena(item.versions ?? [], p.start, item)));

  for (const emp of employees) {
    const bucket = result.get(emp.id)!;
    const worked = periods.map((p) => overlapsRange(emp.activePeriods, p.from, p.to, emp.active));

    items.forEach((item, i) => {
      const lines = new Map<string, FixedItemApplied>();
      periods.forEach((period, j) => {
        const config = configs[i][j];
        if (!config?.active || !worked[j]) return;

        const assignment = config.assignments.find((a) => a.employeeId === emp.id);
        if (!bonusAppliesToEmployee(config.assignmentType, emp.payType, !!assignment)) return;
        // PER_EMPLOYEE requiere una asignación con monto: sin ella no aplica al empleado.
        const configured = config.valueType === "PER_EMPLOYEE" ? assignment?.amount ?? 0 : config.amount;
        const amount = computeBonusApplied(configured, config.frequency, config.monthlyMode, period.firstHalf);
        if (amount <= 0) return;

        const key = `${configured}|${config.frequency}|${config.monthlyMode}`;
        const line = lines.get(key) ?? {
          itemId: item.id,
          name: item.name,
          description: item.description ?? null,
          frequency: config.frequency,
          monthlyMode: config.monthlyMode,
          valueType: config.valueType,
          configuredAmount: Math.round(configured),
          appliedAmount: 0,
          periodsCount: 0,
        };
        line.appliedAmount += amount;
        line.periodsCount += 1;
        lines.set(key, line);
        bucket.byPeriod.push({
          name: item.name, description: item.description ?? null, frequency: config.frequency,
          monthlyMode: config.monthlyMode, quincena: period.start, amount,
        });
      });
      for (const line of lines.values()) {
        bucket.applied.push(line);
        bucket.total += line.appliedAmount;
      }
    });
  }
  return result;
}

/**
 * Guarda en el historial un cambio que rige desde `effectiveFrom` EN ADELANTE: reemplaza los
 * que ya hubiera desde esa quincena. Sin fecha rige desde la quincena en curso, y si nada que
 * afecte el pago cambió (por ejemplo, solo el nombre) no guarda nada.
 *
 * Devuelve desde cuándo rige, o null si no hubo cambio. Se llama dentro de la transacción que
 * actualiza la fila.
 */
export async function saveFixedItemVersion(
  tx: Prisma.TransactionClient,
  kind: FixedItemKind,
  params: {
    tenantId: string;
    itemId: string;
    /** Configuración de la fila antes del cambio; null si se está creando. */
    previous: FixedItemConfig | null;
    next: FixedItemConfig;
    effectiveFrom?: string;
    userId: string | undefined;
  }
): Promise<string | null> {
  const { tenantId, itemId, previous, next, userId } = params;
  const add = (effectiveFrom: string, config: FixedItemConfig) => {
    const data = { tenantId, effectiveFrom, config: serializeConfig(config), createdBy: userId };
    return kind === "BONUS"
      ? tx.bonusVersion.create({ data: { ...data, bonusId: itemId } })
      : tx.discountVersion.create({ data: { ...data, discountId: itemId } });
  };

  let versions: FixedItemVersionLike[] =
    kind === "BONUS"
      ? await tx.bonusVersion.findMany({ where: { tenantId, bonusId: itemId }, orderBy: { effectiveFrom: "asc" } })
      : await tx.discountVersion.findMany({ where: { tenantId, discountId: itemId }, orderBy: { effectiveFrom: "asc" } });
  // Sin historial (creado antes de la migración): lo que había regía desde siempre.
  if (versions.length === 0 && previous) versions = [await add(HISTORY_START, previous)];

  const latest = versions.at(-1);
  const from = params.effectiveFrom ?? quincenaStart(todayColombia());
  const unchanged = latest && sameConfig(parseConfig(latest.config), next);
  if (unchanged && (!params.effectiveFrom || latest.effectiveFrom <= from)) return null;

  const replaced = { tenantId, effectiveFrom: { gte: from } };
  if (kind === "BONUS") await tx.bonusVersion.deleteMany({ where: { ...replaced, bonusId: itemId } });
  else await tx.discountVersion.deleteMany({ where: { ...replaced, discountId: itemId } });

  const before = versions.filter((v) => v.effectiveFrom < from).at(-1);
  if (!before || !sameConfig(parseConfig(before.config), next)) await add(from, next);
  return from;
}
