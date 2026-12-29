// Hojas de desglose del Excel de nómina y turnos: cada descuento, bono y propina con su quincena,
// y las mismas cifras del Resumen.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { GET as pantalla } from "../route";
import { GET as excel } from "../export/excel/route";
import { GET as pdf } from "../export/pdf/route";

const RANGO = { from: "2026-11-01", to: "2026-12-15", type: "payroll" };
const Q1 = "01 al 15/11/2026", Q2 = "16 al 30/11/2026", Q3 = "01 al 15/12/2026";
let a: SeededTenant;
let b: SeededTenant;

const horas = (date: string, employeeId = a.ana.id) =>
  prisma.timeEntry.create({
    data: { tenantId: a.tenantId, employeeId, date, checkIn: new Date(`${date}T08:00:00-05:00`), checkOut: new Date(`${date}T16:00:00-05:00`) },
  });
const ajuste = (type: string, amount: number, description: string, periodStart: string, periodEnd: string) =>
  prisma.payAdjustment.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, type, amount, description, periodStart, periodEnd } });
const propina = (date: string, amount: number) =>
  prisma.tipEntry.create({
    data: {
      tenantId: a.tenantId, date, periodStart: date, periodEnd: date, totalAmount: amount, menaje: 0, netAmount: amount,
      distributions: { create: { tenantId: a.tenantId, employeeId: a.ana.id, hoursWorked: 8, tipPercent: 50, effectiveHours: 4, amount } },
    },
  });

async function libro(query: Record<string, string> = RANGO) {
  const res = await excel(getRequest(query));
  expect(res.status).toBe(200);
  const datos = Buffer.from(await res.arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(datos as unknown as ArrayBuffer);
  /** Filas de una hoja, sin el encabezado. */
  const filas = (hoja: string) => {
    const ws = wb.getWorksheet(hoja)!;
    return Array.from({ length: ws.rowCount - 1 }, (_, i) => ws.getRow(i + 2)).map((r) =>
      Array.from({ length: ws.columnCount }, (_, c) => r.getCell(c + 1).value));
  };
  return { wb, filas };
}

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  session = a.sessionOf("admin");
  for (const d of ["2026-11-03", "2026-11-17", "2026-12-02"]) await horas(d);
  await horas("2026-11-04", a.luis.id);
  const fijo = { tenantId: a.tenantId, valueType: "STANDARD", assignmentType: "SPECIFIC" };
  const soloAna = { create: { tenantId: a.tenantId, employeeId: a.ana.id } };
  await prisma.discount.create({ data: { ...fijo, name: "Pensión", amount: 10_000, frequency: "BIWEEKLY", assignments: soloAna } });
  await prisma.bonus.create({ data: { ...fijo, name: "Transporte", amount: 30_001, frequency: "MONTHLY", monthlyMode: "SPLIT", assignments: soloAna } });
  await ajuste("DISCOUNT", 7_000, "Comida", "2026-11-16", "2026-11-30");
  await ajuste("BONUS", 5_000, "Apoyo", "2026-11-01", "2026-11-16");
  await propina("2026-11-17", 20_000);
  await propina("2026-11-03", 12_000);
  await propina("2026-11-05", 8_000);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Excel de nómina: desglose por quincena", () => {
  it("conserva Resumen y Detalle y agrega las hojas nuevas", async () => {
    const { wb } = await libro();
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Resumen", "Detalle", "Por quincena", "Descuentos", "Bonos", "Propinas por día"]);
  });

  it("[RN-26] cada descuento sale en su quincena, fijo o de ajuste, con subtotal y total", async () => {
    const filas = (await libro()).filas("Descuentos").map(([quien, q, concepto, origen, , valor]) => [quien, q, concepto, origen, valor]);
    expect(filas).toEqual([
      ["Ana a", Q1, "Pensión", "Fijo", 10_000], ["Ana a", Q1, "Subtotal quincena", "", 10_000],
      ["Ana a", Q2, "Pensión", "Fijo", 10_000], ["Ana a", Q2, "Comida", "Ajuste", 7_000], ["Ana a", Q2, "Subtotal quincena", "", 17_000],
      ["Ana a", Q3, "Pensión", "Fijo", 10_000], ["Ana a", Q3, "Subtotal quincena", "", 10_000],
      ["TOTAL", "", "", "", 37_000],
    ]);
  });

  it("los bonos divididos llevan el valor de cada quincena, y un ajuste desalineado dice su período", async () => {
    const filas = (await libro()).filas("Bonos");
    expect(filas.filter((f) => f[3] === "Fijo").map((f) => [f[1], f[5]])).toEqual([[Q1, 15_001], [Q2, 15_000], [Q3, 15_001]]);
    expect(filas.find((f) => f[3] === "Ajuste")).toEqual(["Ana a", Q1, "Apoyo", "Ajuste", "Registrado para 01 al 16/11/2026", 5_000]);
  });

  it("las propinas salen día a día en orden, con subtotal por quincena", async () => {
    const filas = (await libro()).filas("Propinas por día");
    const fecha = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
    expect(filas.slice(0, 6).map((f) => [f[1], fecha(f[2]), f[8]])).toEqual([
      [Q1, "2026-11-03", 12_000], [Q1, "2026-11-05", 8_000], [Q1, "Subtotal quincena", 20_000],
      [Q2, "2026-11-17", 20_000], [Q2, "Subtotal quincena", 20_000], ["", "", 40_000],
    ]);
    expect(filas[0].slice(3, 8)).toEqual(["martes", 8, 50, 4, 3_000]);
  });

  it("[RN-01] cada quincena paga lo mismo que su propio reporte, y la suma da el Resumen", async () => {
    const filas = (await libro()).filas("Por quincena");
    const total = async (from: string, to: string) => {
      const { employees } = await (await pantalla(getRequest({ from, to, type: "payroll", employeeId: a.ana.id }))).json();
      return employees[0].finalPay;
    };
    expect(filas.filter((f) => f[0] === "Ana a").map((f) => [f[1], f[7]])).toEqual([
      [Q1, await total("2026-11-01", "2026-11-15")],
      [Q2, await total("2026-11-16", "2026-11-30")],
      [Q3, await total("2026-12-01", "2026-12-15")],
    ]);
    const deAna = filas.filter((f) => f[0] === "Ana a").reduce((s, f) => s + Number(f[7]), 0);
    expect(deAna).toBe(await total(RANGO.from, RANGO.to));
  });

  it("un premio de concurso se lista como informativo y no suma a los bonos", async () => {
    const contest = await prisma.contest.create({
      data: {
        tenantId: a.tenantId, name: "Vinos", startDate: "2026-11-01", endDate: "2026-11-15",
        items: { create: { tenantId: a.tenantId, name: "Botellas", goalValue: 1, goalUnit: "u", percent: 1, criteria: "MAYOR_VALOR", winnerMode: "GANADOR_UNICO" } },
      },
      include: { items: true },
    });
    const bono = await prisma.contestBonus.create({
      data: {
        tenantId: a.tenantId, contestId: contest.id, contestItemId: contest.items[0].id, employeeId: a.ana.id, contestName: "Vinos",
        itemName: "Botellas", goalSnapshot: "1 u", resultValue: 2, totalAmount: 9_999, criteriaSnapshot: "MAYOR_VALOR",
        percentSnapshot: 1, tipBaseSnapshot: 999_900, reservedAmount: 9_999, periodStart: "2026-11-01", periodEnd: "2026-11-15",
      },
    });
    await prisma.contestBonusPayment.create({
      data: { tenantId: a.tenantId, contestBonusId: bono.id, employeeId: a.ana.id, installment: 1, amount: 9_999, periodStart: "2026-11-16", periodEnd: "2026-11-30" },
    });
    const { filas } = await libro();
    expect(filas("Bonos").find((f) => f[3] === "Concurso (informativo)")).toEqual(
      ["Ana a", Q2, "Vinos · Botellas", "Concurso (informativo)", "Pendiente de pago", 9_999]);
    expect(filas("Bonos").find((f) => f[0] === "TOTAL")![5]).toBe(15_001 + 15_000 + 15_001 + 5_000);
  });
});

describe("Descargar con un empleado filtrado", () => {
  it("el Excel trae solo a ese empleado en todas las hojas", async () => {
    const { wb } = await libro({ ...RANGO, employeeId: a.luis.id });
    const texto = JSON.stringify(wb.worksheets.map((w) => w.getSheetValues()));
    expect(texto).toContain("Luis a");
    expect(texto).not.toContain("Ana a");
    expect(texto).toContain("No hay descuentos en este período.");
    expect(texto).toContain("No hay propinas en este período.");
  });

  it("[NEG] un empleado de otro restaurante no aparece, y la descarga registra el filtro", async () => {
    const { wb } = await libro({ ...RANGO, employeeId: b.ana.id });
    expect(JSON.stringify(wb.worksheets.map((w) => w.getSheetValues()))).not.toContain("Ana b");
    expect((await pdf(getRequest({ ...RANGO, employeeId: a.ana.id }))).status).toBe(200);
    const filas = await prisma.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(filas.map((f) => JSON.parse(f.after!).employeeId)).toEqual([b.ana.id, a.ana.id]);
  });
});
