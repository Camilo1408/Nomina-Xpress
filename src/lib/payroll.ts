import type { Employee, TimeEntry, PayAdjustment } from "@/generated/prisma";
import { rateForDate, type RateLike } from "@/lib/employee-history";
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

export function calculateHours(checkIn: Date, checkOut: Date): number {
  return Math.max(0, (checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60));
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
  // Tramos por tarifa, con horas sin redondear (el redondeo va al final, como siempre).
  const segments = new Map<string, Omit<RateSegment, "normalPay" | "specialPay">>();
  let normalHours = 0;
  let specialHours = 0;
  let lastDate: string | null = null;

  for (const entry of entries) {
    let hours = 0;
    // Primer turno
    if (entry.checkOut) hours += calculateHours(entry.checkIn, entry.checkOut);
    // Segundo turno (turno partido)
    if (entry.checkIn2 && entry.checkOut2) hours += calculateHours(entry.checkIn2, entry.checkOut2);

    const rate = rateForDate(rates, entry.date, fallback);
    const key = rate.effectiveFrom ?? "";
    const seg = segments.get(key) ?? { ...rate, normalHours: 0, specialHours: 0 };
    if (entry.isSpecial) {
      specialHours += hours;
      seg.specialHours += hours;
    } else {
      normalHours += hours;
      seg.normalHours += hours;
    }
    segments.set(key, seg);
    if (!lastDate || entry.date > lastDate) lastDate = entry.date;
  }

  const rateSegments: RateSegment[] = [...segments.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, seg]) => ({
      ...seg,
      normalHours: Math.round(seg.normalHours * 100) / 100,
      specialHours: Math.round(seg.specialHours * 100) / 100,
      normalPay: Math.round(seg.normalHours * seg.hourlyRateNormal),
      specialPay: Math.round(seg.specialHours * seg.hourlyRateSpecial),
    }));

  let normalPayRaw = 0;
  let specialPayRaw = 0;
  for (const seg of segments.values()) {
    normalPayRaw += seg.normalHours * seg.hourlyRateNormal;
    specialPayRaw += seg.specialHours * seg.hourlyRateSpecial;
  }
  const grossPay = normalPayRaw + specialPayRaw;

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
    normalHours: Math.round(normalHours * 100) / 100,
    specialHours: Math.round(specialHours * 100) / 100,
    hourlyRateNormal: rateNormal,
    hourlyRateSpecial: rateSpecial,
    normalPay: Math.round(normalPayRaw),
    specialPay: Math.round(specialPayRaw),
    rateSegments,
    grossPay: Math.round(grossPay),
    adjustments: adjustmentDetails,
    totalAdjustments: Math.round(totalAdjustments),
    netPay: Math.round(grossPay + totalAdjustments),
    entries,
  };
}
