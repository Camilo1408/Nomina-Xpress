import { describe, expect, it } from "vitest";
import { renderToBuffer } from "@react-pdf/renderer";
import { PayrollPDF } from "../payroll-template";
import { calculatePayroll } from "@/lib/payroll";
import type { PayrollWithExtras } from "@/lib/report-types";

const paginas = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

function empleado(ajustes: number): PayrollWithExtras {
  const base = calculatePayroll(
    { id: "e", name: "María", hourlyRateNormal: 7_000, hourlyRateSpecial: 12_000 } as Parameters<typeof calculatePayroll>[0],
    [],
    Array.from({ length: ajustes }, (_, i) => ({ type: "BONUS", amount: 1_000, description: `Ajuste ${i}` })) as Parameters<typeof calculatePayroll>[2],
  );
  return {
    ...base, totalTips: 0, netPayWithTips: base.netPay, bonuses: [], totalBonuses: 0, discounts: [], totalDiscounts: 0,
    finalPay: base.netPay, contestBonuses: [], totalContestBonus: 0, totalInformativeReceived: base.netPay,
  };
}

describe("[CP-34] PDF de nómina", () => {
  // Un bloque que no se puede partir y no cabe en la hoja se corta: se perdería el total a pagar.
  it("[LIM] un empleado con más líneas de las que caben en una hoja sigue en la siguiente", async () => {
    const pdf = async (ajustes: number) =>
      renderToBuffer(
        PayrollPDF({ tenantName: "X", period: { from: "2026-01-01", to: "2026-12-31" }, employees: [empleado(ajustes)], primaryColor: "#C1643F" }),
      );
    expect(paginas(await pdf(0))).toBe(1);
    expect(paginas(await pdf(3))).toBe(1);
    expect(paginas(await pdf(90))).toBeGreaterThanOrEqual(3);
  });
});
