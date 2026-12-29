import { describe, expect, it } from "vitest";
import { renderToBuffer } from "@react-pdf/renderer";
import { HoursPDF } from "../hours-template";
import { aggregateHoursReport } from "@/lib/hours-report";
import { shiftDay } from "@/lib/shift-times";

const period = { from: "2026-01-01", to: "2026-12-31" };
const paginas = async (personas: number, dias: number) => {
  const report = aggregateHoursReport(
    Array.from({ length: personas }, (_, p) => Array.from({ length: dias }, (_, d) => {
      const date = shiftDay(period.from, d);
      return {
        employeeId: `e${p}`, employee: { name: `Persona ${p}` }, date, isSpecial: d % 7 === 0,
        checkIn: new Date(`${date}T13:00:00Z`), checkOut: d === 1 ? null : new Date(`${date}T21:00:00Z`), checkIn2: null, checkOut2: null,
      };
    })).flat()
  );
  const pdf = await renderToBuffer(HoursPDF({ tenantName: "X", period, report, primaryColor: "#C1643F" }));
  expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  return (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
};

describe("PDF de horas", () => {
  it("una hoja por empleado cuando el período es una quincena, y una hoja si no hay registros", async () => {
    expect(await paginas(3, 15)).toBe(3);
    expect(await paginas(0, 0)).toBe(1);
  });

  it("[LIM] un período largo sigue en las hojas siguientes sin cortar días", async () => {
    expect(await paginas(1, 120)).toBeGreaterThanOrEqual(3);
  });
});
