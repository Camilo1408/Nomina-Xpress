import type { Employee, TimeEntry, PayAdjustment } from "@/generated/prisma";
import { rateForDate, type RateLike, type ResolvedRate } from "@/lib/employee-history";
import { todayColombia } from "@/lib/utils";

/** Horas del periodo pagadas con una misma tarifa (RN-22). */
export interface RateSegment {
  /** Vigencia de la tarifa; null = tarifa guardada en el empleado (sin historial). */
  effectiveFrom: string | null;
  hourlyRateNormal: number;
  hourlyRateSpecial: number;
  normalHours: number;
  specialHours: number;
  /** Valor de cada línea del desglose, con las horas sin redondear (RN-01). */
  normalPay: number;
  specialPay: number;
}

export interface PayrollResult {
  employeeId: string;
  employeeName: string;
  normalHours: number;
  specialHours: number;
  hourlyRateNormal: number;
  hourlyRateSpecial: number;
  /** Valor de las horas normales y especiales, sumando todos los tramos de tarifa. */
  normalPay: number;
  specialPay: number;
  /** Un tramo por tarifa usada en el periodo, en orden de vigencia. */
  rateSegments: RateSegment[];
  grossPay: number;
  adjustments: {
    id: string;
    type: string;
    amount: number;
    description: string;
    // Rango al que se imputó el ajuste. Se expone para poder corregirlo desde la
    // UI cuando quedó desalineado con la quincena.
    periodStart: string;
    periodEnd: string;
  }[];
  totalAdjustments: number;
  netPay: number;
  entries: TimeEntry[];
}

const MS_PER_HOUR = 1000 * 60 * 60;

const workedMs = (checkIn: Date, checkOut: Date) => Math.max(0, checkOut.getTime() - checkIn.getTime());

export function calculateHours(checkIn: Date, checkOut: Date): number {
  return workedMs(checkIn, checkOut) / MS_PER_HOUR;
}

export function calculatePayroll(
  employee: Employee,
  entries: TimeEntry[],
  adjustments: PayAdjustment[],
  /** RN-22: historial de tarifas. Sin él se usa la tarifa guardada en el empleado. */
  rates: RateLike[] = []
): PayrollResult {
  const fallback = {
    hourlyRateNormal: Number(employee.hourlyRateNormal),
    hourlyRateSpecial: Number(employee.hourlyRateSpecial),
  };
  // Tramos por tarifa. El tiempo se suma en milisegundos enteros y se divide una sola vez al
  // final: sumando horas con decimales, el orden de los registros podía mover el pago 1 peso.
  const segments = new Map<string, ResolvedRate & { normalMs: number; specialMs: number }>();
  let lastDate: string | null = null;

  for (const entry of entries) {
    let ms = 0;
    // Primer turno
    if (entry.checkOut) ms += workedMs(entry.checkIn, entry.checkOut);
    // Segundo turno (turno partido)
    if (entry.checkIn2 && entry.checkOut2) ms += workedMs(entry.checkIn2, entry.checkOut2);

    const rate = rateForDate(rates, entry.date, fallback);
    const key = rate.effectiveFrom ?? "";
    const seg = segments.get(key) ?? { ...rate, normalMs: 0, specialMs: 0 };
    if (entry.isSpecial) seg.specialMs += ms;
    else seg.normalMs += ms;
    segments.set(key, seg);
    if (!lastDate || entry.date > lastDate) lastDate = entry.date;
  }

  const ordered = [...segments.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, seg]) => seg);
  const roundedHours = (ms: number) => Math.round((ms / MS_PER_HOUR) * 100) / 100;
  const rateSegments: RateSegment[] = ordered.map(({ normalMs, specialMs, ...rate }) => ({
    ...rate,
    normalHours: roundedHours(normalMs),
    specialHours: roundedHours(specialMs),
    normalPay: Math.round((normalMs * rate.hourlyRateNormal) / MS_PER_HOUR),
    specialPay: Math.round((specialMs * rate.hourlyRateSpecial) / MS_PER_HOUR),
  }));

  const sum = (pick: (seg: (typeof ordered)[number]) => number) => ordered.reduce((s, seg) => s + pick(seg), 0);
  const normalValue = sum((seg) => seg.normalMs * seg.hourlyRateNormal);
  const specialValue = sum((seg) => seg.specialMs * seg.hourlyRateSpecial);
  const grossPay = (normalValue + specialValue) / MS_PER_HOUR;

  // Tarifa que se muestra como "la del periodo": la del último registro (sin registros, la de hoy).
  const shown = rateForDate(rates, lastDate ?? todayColombia(), fallback);
  const rateNormal = shown.hourlyRateNormal;
  const rateSpecial = shown.hourlyRateSpecial;

  const adjustmentDetails = adjustments.map((a) => ({
    id: a.id,
    type: a.type,
    amount: Number(a.amount),
    description: a.description,
    periodStart: a.periodStart,
    periodEnd: a.periodEnd,
  }));

  const totalAdjustments = adjustmentDetails.reduce(
    (sum, a) => (a.type === "BONUS" ? sum + a.amount : sum - a.amount),
    0
  );

  return {
    employeeId: employee.id,
    employeeName: employee.name,
    normalHours: roundedHours(sum((seg) => seg.normalMs)),
    specialHours: roundedHours(sum((seg) => seg.specialMs)),
    hourlyRateNormal: rateNormal,
    hourlyRateSpecial: rateSpecial,
    normalPay: Math.round(normalValue / MS_PER_HOUR),
    specialPay: Math.round(specialValue / MS_PER_HOUR),
    rateSegments,
    grossPay: Math.round(grossPay),
    adjustments: adjustmentDetails,
    totalAdjustments: Math.round(totalAdjustments),
    netPay: Math.round(grossPay + totalAdjustments),
    entries,
  };
}
