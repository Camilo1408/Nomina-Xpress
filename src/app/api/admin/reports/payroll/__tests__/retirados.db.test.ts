// RN-23 en el pago: un ajuste a quien ya se retiró se ve en el reporte (no se pierde), y los
// bonos y descuentos fijos solo aplican si estuvo activo en el periodo. Pantalla, PDF, Excel
// y portal deben decir lo mismo.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

type Fila = { employeeId: string; finalPay: number };
const entregado: Record<"pdf" | "excel", Fila[]> = { pdf: [], excel: [] };
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn(async () => Buffer.from("pdf")) }));
vi.mock("@/lib/pdf/payroll-template", () => ({
  PayrollPDF: (p: { employees: Fila[] }) => { entregado.pdf = p.employees; return null; },
}));
vi.mock("@/lib/excel/payroll-template", () => ({
  generatePayrollExcel: async (d: { employees: Fila[] }) => { entregado.excel = d.employees; return Buffer.from("xlsx"); },
}));

import { prisma } from "@/lib/db";
import { GET as pantalla } from "../route";
import { GET as pdf } from "../export/pdf/route";
import { GET as excel } from "../export/excel/route";
import { GET as portal } from "../../../../employee/report/route";

const Q1 = { from: "2026-11-01", to: "2026-11-15" };
const Q2 = { from: "2026-11-16", to: "2026-11-30" };

let a: SeededTenant;

const pago = (rows: Fila[], id: string) => rows.find((r) => r.employeeId === id)?.finalPay ?? null;

/** Total de Ana según cada salida; null = no figura. */
async function totales(rango: { from: string; to: string }) {
  session = a.sessionOf("proprietario");
  const q = getRequest({ ...rango, type: "payroll" });
  const enPantalla = pago((await (await pantalla(q)).json()).employees, a.ana.id);
  await pdf(q);
  await excel(q);
  session = a.sessionOf("empleado");
  const enPortal = (await (await portal(getRequest(rango))).json()).netPayWithBonusesAndDiscounts;
  return { pantalla: enPantalla, pdf: pago(entregado.pdf, a.ana.id), excel: pago(entregado.excel, a.ana.id), portal: enPortal };
}
const todos = (n: number | null, portal = n) => ({ pantalla: n, pdf: n, excel: n, portal });

const ajuste = (type: "BONUS" | "DISCOUNT", amount: number, periodStart: string, periodEnd: string) =>
  prisma.payAdjustment.create({
    data: { tenantId: a.tenantId, employeeId: a.ana.id, type, amount, description: "Liquidación", periodStart, periodEnd },
  });

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  // Ana trabajó hasta el 10 de noviembre.
  await prisma.employee.update({ where: { id: a.ana.id }, data: { active: false } });
  await prisma.employeeActivePeriod.create({
    data: { tenantId: a.tenantId, employeeId: a.ana.id, startDate: "2026-01-01", endDate: "2026-11-10" },
  });
  const fijo = { tenantId: a.tenantId, valueType: "STANDARD", assignmentType: "ALL", frequency: "BIWEEKLY" };
  await prisma.bonus.create({ data: { ...fijo, name: "Transporte", amount: 50_000 } });
  await prisma.discount.create({ data: { ...fijo, name: "Pensión", amount: 20_000 } });
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Pago de un empleado retirado (RN-23)", () => {
  it("un ajuste posterior a su salida figura en todas las salidas, sin bonos ni descuentos fijos", async () => {
    await ajuste("BONUS", 200_000, Q2.from, Q2.to);
    expect(await totales(Q2)).toEqual(todos(200_000));
  });

  it("sin ajustes no figura en el reporte y su portal da cero", async () => {
    expect(await totales(Q2)).toEqual(todos(null, 0));
  });

  it("en la quincena de su salida conserva los bonos y descuentos fijos", async () => {
    await ajuste("BONUS", 200_000, Q1.from, Q1.to);
    expect(await totales(Q1)).toEqual(todos(230_000));
  });

  it("[NEG] el ajuste de una quincena no lo trae a otra, ni un descuento deja el total negativo", async () => {
    await ajuste("DISCOUNT", 5_000, Q2.from, Q2.to);
    expect(await totales(Q2)).toEqual(todos(0));
    expect(await totales({ from: "2026-12-01", to: "2026-12-15" })).toEqual(todos(null, 0));
  });
});
