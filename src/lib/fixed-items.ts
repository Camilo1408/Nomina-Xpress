// Bonos y descuentos fijos con vigencia (RN-26). Lógica pura, sin base de datos.
//
// Cada cambio de un bono o descuento rige desde una QUINCENA: se aplican por quincena y no se
// prorratean, así que una fecha intermedia no significaría nada. Las quincenas anteriores
// conservan la configuración que tenían, y los reportes pasados no cambian.

import type { BonusAssignmentType, BonusFrequency, BonusMonthlyMode, BonusValueType } from "@/lib/bonuses";

/** Lo que decide cuánto se aplica y a quién. El nombre y la descripción no tienen vigencia. */
export interface FixedItemConfig {
  valueType: BonusValueType;
  amount: number;
  assignmentType: BonusAssignmentType;
  frequency: BonusFrequency;
  monthlyMode: BonusMonthlyMode | null;
  active: boolean;
  assignments: Array<{ employeeId: string; amount: number | null }>;
}

export interface FixedItemVersionLike {
  effectiveFrom: string;
  /** `FixedItemConfig` en JSON. */
  config: string;
}

/** Fila de Bonus o Discount con sus asignaciones: guarda siempre el último cambio. */
interface FixedItemRow {
  valueType: string;
  amount: number;
  assignmentType: string;
  frequency: string;
  monthlyMode: string | null;
  active: boolean;
  assignments: Array<{ employeeId: string; amount: number | null }>;
}

/** Primer día de la quincena que contiene `date` ("YYYY-MM-DD"). */
export function quincenaStart(date: string): string {
  return `${date.slice(0, 8)}${date.slice(8, 10) <= "15" ? "01" : "16"}`;
}

/** Último día de la quincena que empieza en `start`. */
export function quincenaEnd(start: string): string {
  if (start.slice(8, 10) === "01") return `${start.slice(0, 8)}15`;
  const [year, month] = start.split("-").map(Number);
  return `${start.slice(0, 8)}${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
}

/** Primer día de la quincena que está `n` quincenas después (o antes, si es negativo). */
export function shiftQuincena(start: string, n: number): string {
  const [year, month, day] = start.split("-").map(Number);
  const index = (year * 12 + month - 1) * 2 + (day <= 15 ? 0 : 1) + n;
  const months = Math.floor(index / 2);
  const mm = String((months % 12) + 1).padStart(2, "0");
  return `${Math.floor(months / 12)}-${mm}-${index % 2 === 0 ? "01" : "16"}`;
}

export function configOfRow(row: FixedItemRow): FixedItemConfig {
  return {
    valueType: row.valueType as BonusValueType,
    amount: Number(row.amount),
    assignmentType: row.assignmentType as BonusAssignmentType,
    frequency: row.frequency as BonusFrequency,
    monthlyMode: (row.monthlyMode ?? null) as BonusMonthlyMode | null,
    active: row.active,
    assignments: row.assignments.map((a) => ({
      employeeId: a.employeeId,
      amount: a.amount == null ? null : Number(a.amount),
    })),
  };
}

/** JSON con las claves y las asignaciones en orden fijo: dos configuraciones iguales dan el mismo texto. */
export function serializeConfig(c: FixedItemConfig): string {
  return JSON.stringify({
    valueType: c.valueType,
    amount: c.amount,
    assignmentType: c.assignmentType,
    frequency: c.frequency,
    monthlyMode: c.monthlyMode,
    active: c.active,
    assignments: [...c.assignments]
      .sort((a, b) => (a.employeeId < b.employeeId ? -1 : 1))
      .map((a) => ({ employeeId: a.employeeId, amount: a.amount })),
  });
}

export const parseConfig = (json: string): FixedItemConfig => JSON.parse(json) as FixedItemConfig;

export const sameConfig = (a: FixedItemConfig, b: FixedItemConfig) => serializeConfig(a) === serializeConfig(b);

/**
 * Configuración que rige en la quincena que empieza en `start`, o null si el bono aún no
 * existía. Sin historial (datos anteriores a la migración) vale la fila, desde siempre.
 */
export function configForQuincena(
  versions: FixedItemVersionLike[],
  start: string,
  row: FixedItemRow
): FixedItemConfig | null {
  if (versions.length === 0) return configOfRow(row);
  let inForce: FixedItemVersionLike | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= start && (!inForce || v.effectiveFrom > inForce.effectiveFrom)) inForce = v;
  }
  return inForce ? parseConfig(inForce.config) : null;
}

/** ¿Alguna quincena anterior a `start` lo tuvo activo? Si es así, borrarlo cambiaría reportes pasados. */
export function wasActiveBefore(versions: FixedItemVersionLike[], start: string, row: { active: boolean }): boolean {
  if (versions.length === 0) return row.active;
  return versions.some((v) => v.effectiveFrom < start && parseConfig(v.config).active);
}
