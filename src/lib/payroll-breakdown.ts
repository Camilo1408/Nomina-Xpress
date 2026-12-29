// Desglose de un reporte de nómina o de turnos quincena por quincena. Función pura: parte de
// los mismos datos del Resumen y solo los separa por fecha, con las mismas reglas de pago.

import type { Employee } from "@/generated/prisma";
import { FREQUENCY_LABELS, MONTHLY_MODE_LABELS } from "@/lib/bonuses";
import { clampFinalPay } from "@/lib/discounts";
import type { FixedItemInPeriod } from "@/lib/fixed-item-service";
import { quincenaEnd, quincenaStart } from "@/lib/fixed-items";
import { calculatePayroll } from "@/lib/payroll";
import type { EmployeePeriodData } from "@/lib/payroll-report";
import { formatPeriod } from "@/lib/utils";

export type LineOrigin = "Fijo" | "Ajuste" | "Concurso (informativo)";

/** Un bono o un descuento en una quincena. `amount` siempre es positivo. */
export interface BreakdownLine {
  quincena: string;
  concept: string;
  origin: LineOrigin;
  detail: string;
  amount: number;
}

export interface BreakdownTip {
  quincena: string;
  date: string;
  hoursWorked: number;
  tipPercent: number;
  effectiveHours: number;
  amount: number;
}

export interface BreakdownQuincena {
  /** Primer día de la quincena ("YYYY-MM-DD"). */
  quincena: string;
  hours: number;
  grossPay: number;
  /** Con signo: positivos suman, negativos restan. */
  adjustments: number;
  bonuses: number;
  discounts: number;
  finalPay: number;
  tips: number;
  contestBonus: number;
}

export interface EmployeeBreakdown {
  employeeName: string;
  quincenas: BreakdownQuincena[];
  /** Descuentos fijos y ajustes que restan. */
  discounts: BreakdownLine[];
  /** Bonos fijos, ajustes que suman y premios de concurso (estos no entran en el pago). */
  bonuses: BreakdownLine[];
  tips: BreakdownTip[];
}

export const quincenaLabel = (start: string) => formatPeriod(start, quincenaEnd(start));

const sumOf = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const byDate = <T extends { quincena: string }>(rows: T[]) => rows.sort((a, b) => a.quincena.localeCompare(b.quincena));

const fixedLine = (item: FixedItemInPeriod): BreakdownLine => ({
  quincena: item.quincena,
  concept: item.name,
  origin: "Fijo",
  detail: [
    FREQUENCY_LABELS[item.frequency],
    item.frequency === "MONTHLY" && item.monthlyMode ? MONTHLY_MODE_LABELS[item.monthlyMode] : null,
    item.description,
  ].filter(Boolean).join(" · "),
  amount: item.amount,
});

export function buildPayrollBreakdown(
  employee: Employee,
  data: EmployeePeriodData,
  fixedBonuses: FixedItemInPeriod[],
  fixedDiscounts: FixedItemInPeriod[]
): EmployeeBreakdown {
  // Un ajuste es de la quincena en que empieza su período, igual que en el reporte.
  const adjustmentLines = (type: "BONUS" | "DISCOUNT") =>
    data.adjustments.filter((a) => (a.type === "BONUS") === (type === "BONUS")).map((a): BreakdownLine => {
      const quincena = quincenaStart(a.periodStart);
      const own = a.periodStart === quincena && a.periodEnd === quincenaEnd(quincena);
      return {
        quincena, concept: a.description, origin: "Ajuste",
        detail: own ? "" : `Registrado para ${formatPeriod(a.periodStart, a.periodEnd)}`,
        amount: Number(a.amount),
      };
    });

  const contestLines = data.contestPayments.map((p): BreakdownLine => ({
    quincena: quincenaStart(p.periodStart),
    concept: `${p.contestBonus.contestName} · ${p.contestBonus.itemName}`,
    origin: "Concurso (informativo)",
    detail: [
      p.contestBonus._count.payments > 1 ? `Cuota ${p.installment} de ${p.contestBonus._count.payments}` : null,
      p.status === "PENDIENTE" ? "Pendiente de pago" : null,
    ].filter(Boolean).join(" · "),
    amount: p.amount,
  }));

  const discounts = byDate([...fixedDiscounts.map(fixedLine), ...adjustmentLines("DISCOUNT")]);
  const bonuses = byDate([...fixedBonuses.map(fixedLine), ...adjustmentLines("BONUS"), ...contestLines]);
  const tips = data.tipDists
    .map((t): BreakdownTip => ({
      quincena: quincenaStart(t.tipEntry.date), date: t.tipEntry.date, hoursWorked: t.hoursWorked,
      tipPercent: t.tipPercent, effectiveHours: t.effectiveHours, amount: Number(t.amount),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const starts = new Set([
    ...data.entries.map((e) => quincenaStart(e.date)),
    ...[...discounts, ...bonuses, ...tips].map((r) => r.quincena),
  ]);
  const quincenas = [...starts].sort().map((quincena): BreakdownQuincena => {
    const here = (r: { quincena: string }) => r.quincena === quincena;
    const pay = calculatePayroll(
      employee,
      data.entries.filter((e) => quincenaStart(e.date) === quincena),
      data.adjustments.filter((a) => quincenaStart(a.periodStart) === quincena),
      data.rates
    );
    const fixed = (rows: FixedItemInPeriod[]) => sumOf(rows.filter(here), (r) => r.amount);
    const bonusTotal = fixed(fixedBonuses);
    const discountTotal = fixed(fixedDiscounts);
    return {
      quincena,
      hours: pay.normalHours + pay.specialHours,
      grossPay: pay.grossPay,
      adjustments: pay.totalAdjustments,
      bonuses: bonusTotal,
      discounts: discountTotal,
      // Igual que un reporte de solo esa quincena: propinas y concursos quedan fuera.
      finalPay: clampFinalPay(pay.netPay, bonusTotal, discountTotal),
      tips: sumOf(tips.filter(here), (t) => t.amount),
      contestBonus: sumOf(contestLines.filter(here), (c) => c.amount),
    };
  });

  return { employeeName: employee.name, quincenas, discounts, bonuses, tips };
}
