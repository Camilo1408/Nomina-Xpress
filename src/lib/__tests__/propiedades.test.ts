// CP-53: reglas que deben cumplirse con CUALQUIER entrada, no solo con los ejemplos de las
// demás pruebas. fast-check genera los datos; si algo falla, imprime el caso mínimo y la
// semilla: ese caso se agrega como prueba fija para que no vuelva.

import ExcelJS from "exceljs";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { Employee, TimeEntry } from "@/generated/prisma";
import { clampFinalPay } from "@/lib/discounts";
import { generatePayrollExcel } from "@/lib/excel/payroll-template";
import { calculatePayroll } from "@/lib/payroll";
import type { PayrollWithExtras } from "@/lib/report-types";
import { addDays } from "@/lib/schedule-week";
import { calculateTips, getPeriodForDate } from "@/lib/tips";
import { formatHours, getBiweeklyPeriodForDate } from "@/lib/utils";

const pesos = (max: number) => fc.integer({ min: 0, max });

describe("Propinas: ningún peso se pierde ni se inventa", () => {
  const personas = fc.uniqueArray(
    fc.record({
      id: fc.uuid(),
      name: fc.constant("x"),
      // De a cuarto de hora hasta el tope diario de 15 h.
      hoursWorked: fc.integer({ min: 0, max: 60 }).map((q) => q / 4),
      tipPercent: fc.integer({ min: 0, max: 100 }),
    }),
    { selector: (p) => p.id, maxLength: 25 },
  );
  // Hasta cuatro ítems de concurso que juntos no pasan del tope del 5 %.
  const reservas = fc
    .array(fc.integer({ min: 1, max: 125 }), { maxLength: 4 })
    .map((ps) => ps.map((p, i) => ({ contestId: "c", contestItemId: `i${i}`, percent: p / 100 })));

  it("total = menaje + reservas + neto, y el neto se reparte completo", () => {
    fc.assert(
      fc.property(pesos(20_000_000), personas, reservas, (total, empleados, deducciones) => {
        const r = calculateTips(total, empleados, deducciones);
        expect(r.menaje + r.contestReserves.reduce((s, x) => s + x.amount, 0) + r.netAmount).toBe(total);

        const repartido = r.distributions.reduce((s, d) => s + d.amount, 0);
        const alguienParticipa = empleados.some((e) => e.hoursWorked * e.tipPercent > 0);
        expect(repartido).toBe(alguienParticipa ? r.netAmount : 0);
        for (const d of r.distributions) {
          expect(Number.isInteger(d.amount) && d.amount >= 0).toBe(true);
          if (d.hoursWorked * d.tipPercent === 0) expect(d.amount).toBe(0);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it("nadie se aparta un peso o más de su parte exacta, y el orden de la lista no importa", () => {
    fc.assert(
      fc.property(pesos(20_000_000), personas, (total, empleados) => {
        const r = calculateTips(total, empleados);
        const peso = (e: { hoursWorked: number; tipPercent: number }) => e.hoursWorked * e.tipPercent;
        const suma = empleados.reduce((s, e) => s + peso(e), 0);
        const alReves = calculateTips(total, [...empleados].reverse());
        r.distributions.forEach((d, i) => {
          if (suma > 0) expect(Math.abs(d.amount - (r.netAmount * peso(empleados[i])) / suma)).toBeLessThan(1);
          expect(alReves.distributions.find((x) => x.employeeId === d.employeeId)!.amount).toBe(d.amount);
        });
      }),
      { numRuns: 500 },
    );
  });
});

describe("Total a pagar", () => {
  it("nunca es negativo ni tiene centavos, y sin descuentos de más es la suma exacta", () => {
    fc.assert(
      fc.property(fc.integer({ min: -5_000_000, max: 5_000_000 }), pesos(3_000_000), pesos(3_000_000), (neto, bonos, desc) => {
        const total = clampFinalPay(neto, bonos, desc);
        expect(total).toBe(Math.max(0, neto + bonos - desc));
      }),
      { numRuns: 1000 },
    );
  });
});

// ─── Nómina ──────────────────────────────────────────────────────────────────

const INICIO = "2026-11-01";
const empleado = { id: "e", name: "Ana", hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 } as unknown as Employee;
const a = (fecha: string, minuto: number) => new Date(Date.parse(`${fecha}T00:00:00-05:00`) + minuto * 60_000);

/** Quincena al azar: a lo sumo un registro por día, con o sin segundo turno. */
const quincena = fc
  .uniqueArray(
    fc.record({
      dia: fc.integer({ min: 0, max: 14 }),
      entrada: fc.integer({ min: 0, max: 720 }),
      dura: fc.integer({ min: 1, max: 480 }),
      pausa: fc.integer({ min: 0, max: 120 }),
      dura2: fc.option(fc.integer({ min: 1, max: 240 }), { nil: null }),
      especial: fc.boolean(),
    }),
    { selector: (d) => d.dia, maxLength: 15 },
  )
  .map((dias) =>
    dias.map((d) => {
      const date = addDays(INICIO, d.dia);
      const fin = d.entrada + d.dura;
      return {
        minutos: d.dura + (d.dura2 ?? 0),
        entry: {
          date,
          checkIn: a(date, d.entrada),
          checkOut: a(date, fin),
          checkIn2: d.dura2 === null ? null : a(date, fin + d.pausa),
          checkOut2: d.dura2 === null ? null : a(date, fin + d.pausa + d.dura2),
          isSpecial: d.especial,
          notes: null,
        } as unknown as TimeEntry,
      };
    }),
  );

const tarifas = fc
  .uniqueArray(
    fc.record({ dia: fc.integer({ min: 1, max: 14 }), n: fc.integer({ min: 1, max: 60_000 }), e: fc.integer({ min: 1, max: 90_000 }) }),
    { selector: (t) => t.dia, maxLength: 3 },
  )
  .map((ts) => [
    { effectiveFrom: "2000-01-01", hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 },
    ...ts.map((t) => ({ effectiveFrom: addDays(INICIO, t.dia), hourlyRateNormal: t.n, hourlyRateSpecial: t.e })),
  ]);

describe("Nómina con cambios de tarifa (RN-22)", () => {
  it("el período suma lo mismo que calculado día por día, en cualquier orden", () => {
    fc.assert(
      fc.property(quincena, tarifas, (dias, historial) => {
        // Cálculo aparte, en pesos por minuto para no arrastrar decimales.
        const exacto =
          dias.reduce((s, { entry, minutos }) => {
            const vigente = historial
              .filter((t) => t.effectiveFrom <= entry.date)
              .reduce((x, y) => (y.effectiveFrom > x.effectiveFrom ? y : x));
            return s + minutos * (entry.isSpecial ? vigente.hourlyRateSpecial : vigente.hourlyRateNormal);
          }, 0) / 60;
        const entradas = dias.map((d) => d.entry);
        const r = calculatePayroll(empleado, entradas, [], historial);
        expect(Math.abs(r.grossPay - exacto)).toBeLessThan(0.5001);
        // El orden de los registros solo puede decidir un empate exacto de medio peso
        // (los decimales se suman en otro orden): nunca más de un peso.
        const alReves = calculatePayroll(empleado, [...entradas].reverse(), [], [...historial].reverse());
        expect(Math.abs(alReves.grossPay - r.grossPay)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 1000 },
    );
  });

  it("las líneas del desglose suman el total: ni el PDF ni la pantalla muestran otra cuenta", () => {
    fc.assert(
      fc.property(quincena, tarifas, (dias, historial) => {
        const r = calculatePayroll(empleado, dias.map((d) => d.entry), [], historial);
        const lineas = r.rateSegments.reduce((s, t) => s + t.normalPay + t.specialPay, 0);
        // Cada línea se redondea al peso: la diferencia no puede pasar de medio peso por línea.
        expect(Math.abs(lineas - r.grossPay)).toBeLessThanOrEqual(r.rateSegments.length + 0.5);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("La zona horaria del servidor no cambia nada", () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const ZONAS = ["UTC", "America/Bogota", "Asia/Tokyo", "America/New_York", "Pacific/Kiritimati"];
  const enCadaZona = <T>(f: () => T): T[] =>
    ZONAS.map((z) => {
      process.env.TZ = z;
      return f();
    });

  it("(control) cambiar TZ sí cambia la zona de este proceso", () => {
    expect(new Set(enCadaZona(() => new Date(0).getHours())).size).toBeGreaterThan(2);
  });

  it("horas, pago y quincena son iguales en todas", () => {
    const fecha = fc.integer({ min: 0, max: 3650 }).map((n) => addDays("2024-01-01", n));
    fc.assert(
      fc.property(quincena, tarifas, fecha, (dias, historial, dia) => {
        const [y, m, d] = dia.split("-").map(Number);
        const salidas = enCadaZona(() =>
          JSON.stringify([
            calculatePayroll(empleado, dias.map((x) => x.entry), [], historial),
            getPeriodForDate(dia),
            getBiweeklyPeriodForDate(y, m, d),
            addDays(dia, 1),
          ]),
        );
        expect(new Set(salidas).size).toBe(1);
      }),
      { numRuns: 150 },
    );
  });

  it("la hoja «Detalle» del Excel escribe la hora de Colombia y suma los dos turnos", async () => {
    const entry = {
      date: "2026-11-02",
      checkIn: a("2026-11-02", 8 * 60),
      checkOut: a("2026-11-02", 12 * 60),
      checkIn2: a("2026-11-02", 18 * 60),
      checkOut2: a("2026-11-02", 23 * 60),
      isSpecial: false,
      notes: null,
    } as unknown as TimeEntry;
    const pago = calculatePayroll(empleado, [entry], []);
    const emp = {
      ...pago, totalTips: 0, netPayWithTips: 0, bonuses: [], totalBonuses: 0, discounts: [], totalDiscounts: 0,
      finalPay: pago.netPay, contestBonuses: [], totalContestBonus: 0, totalInformativeReceived: 0,
    } as PayrollWithExtras;

    for (const zona of ["UTC", "America/Bogota"]) {
      process.env.TZ = zona;
      const wb = new ExcelJS.Workbook();
      const buffer = await generatePayrollExcel(
        { period: { from: "2026-11-01", to: "2026-11-15" }, employees: [emp], breakdown: [] }, "X", "#C1643F", "payroll", null,
      );
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
      const hoja = wb.getWorksheet("Detalle")!;
      const filas = hoja.getRows(2, hoja.rowCount - 1)!.map((r) => [3, 4, 5].map((c) => String(r.getCell(c).value)));
      expect(filas).toEqual([
        ["08:00 a. m.", "12:00 p. m.", "4h"],
        ["06:00 p. m.", "11:00 p. m.", "5h"],
      ]);
    }
  });
});

describe("Horas en pantalla", () => {
  it("nunca muestra 60 minutos", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 400, noNaN: true }), (h) => {
        expect(formatHours(h)).not.toContain("60m");
      }),
      { numRuns: 1000, examples: [[7.9999]] },
    );
  });
});
