// Historial del empleado: periodos activos (RN-23) y valor de hora con vigencia (RN-22).
//
// Las fechas son cadenas "YYYY-MM-DD" (como TimeEntry.date): se comparan como texto, sin
// zonas horarias de por medio.
//
// Compatibilidad: un empleado sin filas de historial (datos anteriores a la migración o
// creados por una semilla) se comporta como antes: activo según `Employee.active` y
// pagado con `Employee.hourlyRate*`.

import type { Prisma } from "@/generated/prisma";
import { addDays } from "@/lib/schedule-week";

/** Inicio "desde siempre" de la primera tarifa y del primer periodo de datos migrados. */
export const HISTORY_START = "2000-01-01";

export interface ActivePeriodLike {
  startDate: string;
  endDate: string | null;
}

export interface RateLike {
  effectiveFrom: string;
  hourlyRateNormal: number;
  hourlyRateSpecial: number;
}

export interface ResolvedRate {
  /** null = no hay historial: es la tarifa guardada en el empleado. */
  effectiveFrom: string | null;
  hourlyRateNormal: number;
  hourlyRateSpecial: number;
}

/** RN-23: ¿estaba activo el día `date`? `endDate` es el último día trabajado (inclusive). */
export function isActiveOn(periods: ActivePeriodLike[], date: string, fallbackActive: boolean): boolean {
  if (periods.length === 0) return fallbackActive;
  return periods.some((p) => p.startDate <= date && (p.endDate === null || date <= p.endDate));
}

/** RN-23: ¿algún periodo activo se cruza con [from, to]? */
export function overlapsRange(
  periods: ActivePeriodLike[],
  from: string,
  to: string,
  fallbackActive: boolean
): boolean {
  if (periods.length === 0) return fallbackActive;
  return periods.some((p) => p.startDate <= to && (p.endDate === null || p.endDate >= from));
}

/**
 * RN-23 en la parrilla de horarios: quienes estuvieron activos algún día de `dates`. Quien
 * sale a mitad de semana figura en esa semana; en las siguientes, ya no.
 */
export function employeesActiveOnAnyDay<T extends { active?: boolean; activePeriods?: ActivePeriodLike[] }>(
  employees: T[],
  dates: string[]
): T[] {
  return employees.filter((e) => dates.some((d) => isActiveOn(e.activePeriods ?? [], d, e.active ?? true)));
}

/**
 * Filtro de Prisma equivalente a `overlapsRange`: empleados con un periodo que se cruza
 * con [from, to], o sin historial y con la bandera `active`.
 */
export function activeInRangeWhere(from: string, to: string): Prisma.EmployeeWhereInput {
  return {
    OR: [
      {
        activePeriods: {
          some: { startDate: { lte: to }, OR: [{ endDate: null }, { endDate: { gte: from } }] },
        },
      },
      { active: true, activePeriods: { none: {} } },
    ],
  };
}

/**
 * Empleados que figuran en un reporte de pago: los activos algún día del periodo y quienes,
 * ya retirados, tienen un ajuste en él (una liquidación, por ejemplo). El ajuste se ancla en
 * su `periodStart`, igual que en `fetchPayrollPeriodData`.
 */
export function inPayrollReportWhere(from: string, to: string): Prisma.EmployeeWhereInput {
  return {
    OR: [activeInRangeWhere(from, to), { payAdjustments: { some: { periodStart: { gte: from, lte: to } } } }],
  };
}

/**
 * A quiénes se les aplican los bonos y descuentos FIJOS del periodo: solo a quien estuvo
 * activo algún día. Quien figura por un ajuste posterior a su retiro no los recibe. Van con
 * sus periodos activos: en un rango de varias quincenas solo cuentan las que trabajó.
 */
export function fixedItemRefs(
  employees: Array<{ id: string; payType: string; active: boolean; activePeriods: ActivePeriodLike[] }>,
  from: string,
  to: string
): Array<{ id: string; payType: string; active: boolean; activePeriods: ActivePeriodLike[] }> {
  return employees
    .filter((e) => overlapsRange(e.activePeriods, from, to, e.active))
    .map((e) => ({ id: e.id, payType: e.payType, active: e.active, activePeriods: e.activePeriods }));
}

/**
 * Empleados para elegir al registrar horas o turnos: activos hoy o en adelante, y quienes
 * salieron en los últimos `days` días (para cargar horas atrasadas de su última quincena).
 * El servidor valida igual cada fecha.
 */
export function recentlyActiveWhere(today: string, days = 45): Prisma.EmployeeWhereInput {
  return activeInRangeWhere(addDays(today, -days), "9999-12-31");
}

/** RN-22: tarifa vigente el día `date`. */
export function rateForDate(
  rates: RateLike[],
  date: string,
  fallback: { hourlyRateNormal: number; hourlyRateSpecial: number }
): ResolvedRate {
  if (rates.length === 0) {
    return {
      effectiveFrom: null,
      hourlyRateNormal: Number(fallback.hourlyRateNormal),
      hourlyRateSpecial: Number(fallback.hourlyRateSpecial),
    };
  }
  const sorted = [...rates].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  let chosen = sorted[0];
  for (const r of sorted) {
    if (r.effectiveFrom <= date) chosen = r;
    else break;
  }
  return {
    effectiveFrom: chosen.effectiveFrom,
    hourlyRateNormal: Number(chosen.hourlyRateNormal),
    hourlyRateSpecial: Number(chosen.hourlyRateSpecial),
  };
}

export interface TipPercentLike {
  effectiveFrom: string;
  tipPercent: number;
}

/** RN-25: porcentaje de propinas vigente el día `date` (mismo criterio que la tarifa). */
export function tipPercentForDate(history: TipPercentLike[], date: string, fallback: number): number {
  if (history.length === 0) return Number(fallback);
  const sorted = [...history].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const inForce = sorted.filter((h) => h.effectiveFrom <= date).at(-1) ?? sorted[0];
  return Number(inForce.tipPercent);
}

export type PlanResult<T> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * Desactivar con `lastDay` como último día trabajado. `lastEntryDate` es la fecha del
 * registro de horas más reciente del empleado (o null).
 */
export function planDeactivation(
  periods: ActivePeriodLike[],
  lastDay: string,
  lastEntryDate: string | null
): PlanResult<{ endDate: string }> {
  const open = periods.find((p) => p.endDate === null);
  if (!open) return { ok: false, error: "El empleado ya está desactivado." };
  if (lastDay < open.startDate) {
    return {
      ok: false,
      error: `El último día trabajado no puede ser anterior a su ingreso (${open.startDate}).`,
    };
  }
  if (lastEntryDate && lastEntryDate > lastDay) {
    return {
      ok: false,
      error: `Tiene horas registradas después del ${lastDay} (la última el ${lastEntryDate}). Corrígelas o elige otra fecha.`,
    };
  }
  return { ok: true, endDate: lastDay };
}

/** Reactivar desde `startDate`: abre un periodo nuevo, posterior al último cerrado. */
export function planReactivation(
  periods: ActivePeriodLike[],
  startDate: string
): PlanResult<{ startDate: string }> {
  if (periods.some((p) => p.endDate === null)) {
    return { ok: false, error: "El empleado ya está activo." };
  }
  const lastEnd = periods.reduce<string | null>(
    (max, p) => (p.endDate && (!max || p.endDate > max) ? p.endDate : max),
    null
  );
  if (lastEnd && startDate <= lastEnd) {
    return {
      ok: false,
      error: `La fecha de reactivación debe ser posterior a su último día trabajado (${lastEnd}).`,
    };
  }
  return { ok: true, startDate };
}
