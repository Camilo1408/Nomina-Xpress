// CP-53: con datos al azar, la pantalla, el PDF, el Excel y el portal dicen el mismo total, y
// ese total es el calculado aparte. El PDF y el Excel son los de verdad: se lee lo que
// quedaría escrito en el documento, no los datos que recibe la plantilla.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import ExcelJS from "exceljs";
import fc from "fast-check";
import { isValidElement, type ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

let documento: ReactNode;
vi.mock("@react-pdf/renderer", async (original) => ({
  ...(await original<typeof import("@react-pdf/renderer")>()),
  renderToBuffer: vi.fn(async (doc: ReactNode) => { documento = doc; return Buffer.from("pdf"); }),
}));

import { prisma } from "@/lib/db";
import { addDays } from "@/lib/schedule-week";
import { formatCurrency } from "@/lib/utils";
import { GET as pantalla } from "../route";
import { GET as pdf } from "../export/pdf/route";
import { GET as excel } from "../export/excel/route";
import { GET as portal } from "../../../../employee/report/route";

const RANGO = { from: "2026-11-01", to: "2026-11-15" };
let a: SeededTenant;

/** Texto de cada nodo hoja del documento, en orden. */
function textos(n: ReactNode): string[] {
  if (n === null || n === undefined || typeof n === "boolean") return [];
  if (typeof n === "string" || typeof n === "number") return [String(n)];
  if (Array.isArray(n)) return n.flatMap(textos);
  if (!isValidElement(n)) return [];
  const { children } = n.props as { children?: ReactNode };
  if (typeof children === "function") return [];
  const partes = textos(children);
  // Un <Text> con varios trozos ({"+"}{valor}) es una sola celda.
  return Array.isArray(children) && children.every((c) => !isValidElement(c) && !Array.isArray(c)) ? [partes.join("")] : partes;
}

const turno = fc.record({
  dia: fc.integer({ min: 0, max: 14 }),
  entrada: fc.integer({ min: 0, max: 720 }),
  dura: fc.integer({ min: 1, max: 480 }),
  dura2: fc.option(fc.integer({ min: 1, max: 200 }), { nil: null }),
  especial: fc.boolean(),
});
const monto = fc.integer({ min: 1, max: 600_000 });
const caso = fc.record({
  turnos: fc.uniqueArray(turno, { selector: (t) => t.dia, minLength: 1, maxLength: 8 }),
  cambio: fc.option(fc.record({ dia: fc.integer({ min: 1, max: 14 }), n: fc.integer({ min: 1, max: 40_000 }), e: fc.integer({ min: 1, max: 60_000 }) }), { nil: null }),
  ajustes: fc.array(fc.record({ type: fc.constantFrom("BONUS", "DISCOUNT"), amount: monto }), { maxLength: 3 }),
  bono: fc.option(monto, { nil: null }),
  descuento: fc.option(monto, { nil: null }),
  propina: fc.integer({ min: 0, max: 300_000 }),
});

beforeAll(async () => {
  await resetDb();
  a = await seedTenant("a");
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function guardar(c: typeof caso extends fc.Arbitrary<infer T> ? T : never) {
  const base = { tenantId: a.tenantId, employeeId: a.ana.id };
  await prisma.timeEntry.deleteMany();
  await prisma.employeeRate.deleteMany();
  await prisma.payAdjustment.deleteMany();
  await prisma.bonus.deleteMany();
  await prisma.discount.deleteMany();
  await prisma.tipEntry.deleteMany();

  await prisma.employeeRate.createMany({
    data: [
      { ...base, effectiveFrom: "2000-01-01", hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 },
      ...(c.cambio ? [{ ...base, effectiveFrom: addDays(RANGO.from, c.cambio.dia), hourlyRateNormal: c.cambio.n, hourlyRateSpecial: c.cambio.e }] : []),
    ],
  });
  await prisma.timeEntry.createMany({
    data: c.turnos.map((t) => {
      const date = addDays(RANGO.from, t.dia);
      const min = (m: number) => new Date(Date.parse(`${date}T00:00:00-05:00`) + m * 60_000);
      const fin = t.entrada + t.dura;
      return {
        ...base, date, isSpecial: t.especial, checkIn: min(t.entrada), checkOut: min(fin),
        checkIn2: t.dura2 === null ? null : min(fin + 30), checkOut2: t.dura2 === null ? null : min(fin + 30 + t.dura2),
      };
    }),
  });
  await prisma.payAdjustment.createMany({
    data: c.ajustes.map((x, i) => ({ ...base, ...x, description: `Ajuste ${i}`, periodStart: RANGO.from, periodEnd: RANGO.to })),
  });
  const fijo = { tenantId: a.tenantId, valueType: "STANDARD", assignmentType: "ALL", frequency: "BIWEEKLY" };
  if (c.bono) await prisma.bonus.create({ data: { ...fijo, name: "Fijo", amount: c.bono } });
  if (c.descuento) await prisma.discount.create({ data: { ...fijo, name: "Fijo", amount: c.descuento } });
  await prisma.tipEntry.create({
    data: {
      tenantId: a.tenantId, date: RANGO.from, periodStart: RANGO.from, periodEnd: RANGO.to, totalAmount: c.propina, menaje: 0, netAmount: c.propina,
      distributions: { create: { ...base, hoursWorked: 1, tipPercent: 100, effectiveHours: 1, amount: c.propina } },
    },
  });

  const desde = c.cambio ? addDays(RANGO.from, c.cambio.dia) : "9999";
  const bruto = c.turnos.reduce((s, t) => {
    const nueva = addDays(RANGO.from, t.dia) >= desde;
    const tarifa = t.especial ? (nueva ? c.cambio!.e : 15_000) : nueva ? c.cambio!.n : 10_000;
    return s + (t.dura + (t.dura2 ?? 0)) * tarifa;
  }, 0) / 60;
  const ajustes = c.ajustes.reduce((s, x) => s + (x.type === "BONUS" ? x.amount : -x.amount), 0);
  return Math.max(0, bruto + ajustes + (c.bono ?? 0) - (c.descuento ?? 0));
}

describe("El mismo total en las cuatro salidas", () => {
  it("coinciden entre sí y con el cálculo hecho aparte; las propinas no suman", { timeout: 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(caso, async (c) => {
        const esperado = await guardar(c);
        session = a.sessionOf("proprietario");
        const q = getRequest({ ...RANGO, type: "payroll" });

        const fila = (await (await pantalla(q)).json()).employees.find((e: { employeeId: string }) => e.employeeId === a.ana.id);
        const total: number = fila.finalPay;
        expect(Math.abs(total - esperado)).toBeLessThan(0.5001);
        expect(fila.totalTips).toBe(c.propina);

        await pdf(q);
        const celdas = textos(documento);
        const deAna = celdas.slice(celdas.indexOf(a.ana.name));
        expect(deAna[deAna.indexOf("TOTAL FINAL A PAGAR") + 1]).toBe(formatCurrency(total));

        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await (await excel(q)).arrayBuffer());
        const hoja = wb.getWorksheet("Resumen")!;
        const enExcel = hoja.getRows(1, hoja.rowCount)!.find((r) => r.getCell(1).value === a.ana.name)!;
        expect(enExcel.getCell(11).value).toBe(total);

        session = a.sessionOf("empleado");
        expect((await (await portal(getRequest(RANGO))).json()).netPayWithBonusesAndDiscounts).toBe(total);
      }),
      { numRuns: 60 },
    );
  });
});
