// RN-26: un cambio de bono o descuento rige desde su quincena, y a un retirado se le aplican
// hasta la quincena en que salió. Contra una SQLite real y por las cuatro salidas del pago.

import { getRequest, jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import ExcelJS from "exceljs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

// Al PDF se le mira lo que recibe la plantilla; lo que dibuja lo comprueba propiedades-pago.db.test.ts.
let datosPdf: { employees: Array<{ employeeId: string; finalPay: number }> };
vi.mock("@/lib/pdf/payroll-template", () => ({ PayrollPDF: vi.fn((datos: typeof datosPdf) => { datosPdf = datos; return null; }) }));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn(async () => Buffer.from("pdf")) }));

import { prisma } from "@/lib/db";
import { HISTORY_START } from "@/lib/employee-history";
import * as bonusList from "../route";
import * as bonusItem from "../[id]/route";
import * as discountList from "../../discounts/route";
import * as discountItem from "../../discounts/[id]/route";
import { GET as pantalla } from "../../reports/payroll/route";
import { GET as pdf } from "../../reports/payroll/export/pdf/route";
import { GET as excel } from "../../reports/payroll/export/excel/route";
import { GET as portal } from "../../../employee/report/route";

const OCT2 = { from: "2026-10-16", to: "2026-10-31" };
const NOV1 = { from: "2026-11-01", to: "2026-11-15" };
const NOV2 = { from: "2026-11-16", to: "2026-11-30" };
const DIC1 = { from: "2026-12-01", to: "2026-12-15" };
const DIC2 = { from: "2026-12-16", to: "2026-12-31" };
const TODO = { from: "2026-10-16", to: "2026-12-31" };

let a: SeededTenant;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T15:00:00Z") });
  await resetDb();
  a = await seedTenant("a");
  session = a.sessionOf("proprietario");
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await prisma.$disconnect();
});

const familias = [
  { nombre: "bonos", signo: 1, list: bonusList, item: bonusItem, linea: "bonuses" as const, total: "totalBonuses" as const },
  { nombre: "descuentos", signo: -1, list: discountList, item: discountItem, linea: "discounts" as const, total: "totalDiscounts" as const },
];

describe.each(familias)("Vigencia de $nombre", ({ signo, list, item, linea, total }) => {
  const estandar = (over: Record<string, unknown> = {}) => ({
    name: "Fijo", valueType: "STANDARD", amount: 50_000, assignmentType: "ALL", frequency: "BIWEEKLY", ...over,
  });
  const crear = async (over: Record<string, unknown> = {}) =>
    (await (await list.POST(jsonRequest("POST", estandar(over)))).json()).id as string;
  const editar = (id: string, over: Record<string, unknown>) => item.PUT(jsonRequest("PUT", estandar(over)), routeParams({ id }));
  const activar = (id: string, body: unknown) => item.PATCH(jsonRequest("PATCH", body), routeParams({ id }));
  const borrar = (id: string) => item.DELETE(jsonRequest("DELETE"), routeParams({ id }));
  const versiones = async () => ((await (await list.GET()).json()) as Array<{ versions: Array<{ effectiveFrom: string }> }>)[0].versions.map((v) => v.effectiveFrom);

  const fila = async (rango: { from: string; to: string }, empleado = a.ana.id) =>
    (await (await pantalla(getRequest({ ...rango, type: "payroll" }))).json()).employees.find(
      (e: { employeeId: string }) => e.employeeId === empleado
    );
  const aplicado = async (rango: { from: string; to: string }, empleado?: string): Promise<number> => (await fila(rango, empleado))?.[total] ?? 0;

  it("el valor nuevo rige desde la quincena elegida; las anteriores conservan el suyo", async () => {
    const id = await crear({ effectiveFrom: OCT2.from });
    expect((await editar(id, { amount: 80_000, effectiveFrom: NOV2.from })).status).toBe(200);
    expect(await versiones()).toEqual([OCT2.from, NOV2.from]);
    expect([await aplicado(OCT2), await aplicado(NOV1), await aplicado(NOV2), await aplicado(DIC1)]).toEqual([50_000, 50_000, 80_000, 80_000]);
  });

  it("un rango largo suma sus quincenas y muestra una línea por valor", async () => {
    const id = await crear({ effectiveFrom: OCT2.from });
    await editar(id, { amount: 80_000, effectiveFrom: NOV2.from });
    const f = await fila(TODO);
    expect(f[total]).toBe(2 * 50_000 + 3 * 80_000);
    expect(f[linea].map((l: { configuredAmount: number; periodsCount: number }) => [l.configuredAmount, l.periodsCount])).toEqual([[50_000, 2], [80_000, 3]]);
  });

  it("sin elegir quincena rige desde la actual y no toca lo ya pagado", async () => {
    const id = await crear();
    expect(await versiones()).toEqual([NOV2.from]);
    expect([await aplicado(NOV1), await aplicado(NOV2)]).toEqual([0, 50_000]);
    await editar(id, { amount: 10_000 });
    expect(await versiones()).toEqual([NOV2.from]);
    expect(await aplicado(NOV2)).toBe(10_000);
  });

  it("un cambio programado no afecta la quincena actual", async () => {
    const id = await crear({ effectiveFrom: NOV1.from });
    await editar(id, { amount: 90_000, effectiveFrom: DIC2.from });
    expect([await aplicado(NOV2), await aplicado(DIC1), await aplicado(DIC2)]).toEqual([50_000, 50_000, 90_000]);
  });

  it("cambiar solo el nombre no crea historia ni adelanta un cambio programado", async () => {
    const id = await crear({ effectiveFrom: NOV1.from });
    await editar(id, { amount: 90_000, effectiveFrom: DIC2.from });
    await editar(id, { name: "Otro nombre", amount: 90_000 });
    await editar(id, { name: "Otro más", amount: 90_000, effectiveFrom: DIC2.from });
    expect(await versiones()).toEqual([NOV1.from, DIC2.from]);
    expect(await aplicado(NOV2)).toBe(50_000);
  });

  it("adelantar un cambio programado, sin cambiar el valor, lo aplica desde la nueva quincena", async () => {
    const id = await crear({ effectiveFrom: NOV1.from });
    await editar(id, { amount: 90_000, effectiveFrom: DIC2.from });
    await editar(id, { amount: 90_000, effectiveFrom: DIC1.from });
    expect(await versiones()).toEqual([NOV1.from, DIC1.from]);
    expect([await aplicado(NOV2), await aplicado(DIC1), await aplicado(DIC2)]).toEqual([50_000, 90_000, 90_000]);
  });

  it("guardar sin cambios desde una quincena posterior no toca el historial", async () => {
    const id = await crear({ effectiveFrom: NOV1.from });
    await editar(id, { amount: 80_000, effectiveFrom: NOV2.from });
    await prisma.auditLog.deleteMany();
    await editar(id, { amount: 80_000, effectiveFrom: DIC1.from });
    await editar(id, { amount: 80_000, effectiveFrom: NOV2.from });
    expect(await versiones()).toEqual([NOV1.from, NOV2.from]);
    // La auditoría no anuncia una vigencia que no cambió.
    for (const log of await prisma.auditLog.findMany()) expect(log.description).not.toContain("desde la quincena");
  });

  it("quien ingresa a mitad de quincena lo recibe si el reporte llega a su ingreso", async () => {
    await crear({ effectiveFrom: OCT2.from });
    await prisma.employeeActivePeriod.deleteMany({ where: { employeeId: a.ana.id } });
    await prisma.employeeActivePeriod.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, startDate: "2026-11-15", endDate: "2026-12-16" } });
    // Primer y último día de una quincena: cuentan las cuatro que tocó, y solo esas.
    expect([await aplicado(OCT2), await aplicado(NOV1), await aplicado(NOV2), await aplicado(DIC1), await aplicado(DIC2)]).toEqual([0, 50_000, 50_000, 50_000, 50_000]);
    expect(await aplicado(TODO)).toBe(4 * 50_000);
    expect(await aplicado({ from: OCT2.from, to: "2026-11-14" })).toBe(0);
    expect(await aplicado({ from: OCT2.from, to: "2026-11-15" })).toBe(50_000);
  });

  it("un cambio con fecha anterior reemplaza los que había después", async () => {
    const id = await crear({ effectiveFrom: OCT2.from });
    await editar(id, { amount: 80_000, effectiveFrom: DIC1.from });
    await editar(id, { amount: 60_000, effectiveFrom: NOV1.from });
    expect(await versiones()).toEqual([OCT2.from, NOV1.from]);
    expect([await aplicado(OCT2), await aplicado(NOV1), await aplicado(DIC1)]).toEqual([50_000, 60_000, 60_000]);
    // Volver al valor anterior desde esa misma quincena deja el historial como estaba.
    await editar(id, { amount: 50_000, effectiveFrom: NOV1.from });
    expect(await versiones()).toEqual([OCT2.from]);
  });

  it("desactivar rige desde su quincena y reactivar no rellena el hueco", async () => {
    const id = await crear({ effectiveFrom: OCT2.from });
    await activar(id, { active: false, effectiveFrom: NOV2.from });
    await activar(id, { active: true, effectiveFrom: DIC2.from });
    expect([await aplicado(NOV1), await aplicado(NOV2), await aplicado(DIC1), await aplicado(DIC2)]).toEqual([50_000, 0, 0, 50_000]);
  });

  it("quitar a alguien de las asignaciones no le quita las quincenas anteriores", async () => {
    const dos = { assignmentType: "SPECIFIC", valueType: "PER_EMPLOYEE" };
    const id = await crear({ ...dos, assignments: [{ employeeId: a.ana.id, amount: 30_000 }, { employeeId: a.luis.id, amount: 40_000 }], effectiveFrom: NOV1.from });
    await editar(id, { ...dos, assignments: [{ employeeId: a.luis.id, amount: 45_000 }], effectiveFrom: NOV2.from });
    expect([await aplicado(NOV1), await aplicado(NOV2)]).toEqual([30_000, 0]);
    expect([await aplicado(NOV1, a.luis.id), await aplicado(NOV2, a.luis.id)]).toEqual([40_000, 45_000]);
  });

  it("uno creado antes de la migración rige desde siempre, y su primer cambio guarda lo que había", async () => {
    const id = await crear({ effectiveFrom: NOV1.from });
    await prisma.bonusVersion.deleteMany();
    await prisma.discountVersion.deleteMany();
    expect(await aplicado(OCT2)).toBe(50_000);
    await editar(id, { amount: 70_000 });
    expect(await versiones()).toEqual([HISTORY_START, NOV2.from]);
    expect([await aplicado(OCT2), await aplicado(NOV1), await aplicado(NOV2)]).toEqual([50_000, 50_000, 70_000]);
  });

  it("[NEG] solo acepta el primer día de una quincena", async () => {
    for (const effectiveFrom of ["2026-11-10", "2026-13-01", "ayer", ""]) {
      expect((await list.POST(jsonRequest("POST", estandar({ effectiveFrom })))).status).toBe(400);
    }
    const id = await crear();
    expect((await activar(id, { active: false, effectiveFrom: "2026-11-02" })).status).toBe(400);
    expect(await versiones()).toEqual([NOV2.from]);
  });

  it("[NEG] no se elimina si ya se aplicó en una quincena anterior; si es nuevo o programado, sí", async () => {
    const viejo = await crear({ effectiveFrom: NOV1.from });
    const res = await borrar(viejo);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/Desactívalo/);
    // Ni siquiera desactivado: las quincenas pasadas lo siguen usando.
    await activar(viejo, { active: false });
    expect((await borrar(viejo)).status).toBe(409);
    expect(await aplicado(NOV1)).toBe(50_000);

    expect((await borrar(await crear())).status).toBe(200);
    expect((await borrar(await crear({ effectiveFrom: DIC1.from }))).status).toBe(200);
    expect((await prisma.bonusVersion.count()) + (await prisma.discountVersion.count())).toBe(2);
  });

  it("a un retirado se le aplica hasta la quincena en que salió, también en un rango largo", async () => {
    await crear({ effectiveFrom: OCT2.from });
    await prisma.employeeActivePeriod.deleteMany({ where: { employeeId: a.ana.id } });
    await prisma.employee.update({ where: { id: a.ana.id }, data: { active: false } });
    await prisma.employeeActivePeriod.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, startDate: "2026-01-01", endDate: "2026-11-03" } });

    const sueltas = [await aplicado(OCT2), await aplicado(NOV1), await aplicado(NOV2), await aplicado(DIC1)];
    expect(sueltas).toEqual([50_000, 50_000, 0, 0]);
    expect(await aplicado(TODO)).toBe(100_000);
    expect(await aplicado(TODO, a.luis.id)).toBe(5 * 50_000);
  });

  it("retirarse y volver: no se le aplica en las quincenas que estuvo fuera", async () => {
    await crear({ effectiveFrom: OCT2.from });
    await prisma.employeeActivePeriod.deleteMany({ where: { employeeId: a.ana.id } });
    await prisma.employeeActivePeriod.createMany({
      data: [
        { tenantId: a.tenantId, employeeId: a.ana.id, startDate: "2026-01-01", endDate: "2026-10-20" },
        { tenantId: a.tenantId, employeeId: a.ana.id, startDate: "2026-12-05", endDate: null },
      ],
    });
    expect(await aplicado(TODO)).toBe(3 * 50_000);
  });

  it("pantalla, PDF, Excel y portal dan el mismo pago con un cambio de valor en medio", async () => {
    await prisma.timeEntry.createMany({
      data: ["2026-10-20", "2026-11-05", "2026-11-18"].map((date) => ({
        tenantId: a.tenantId, employeeId: a.ana.id, date, isSpecial: false,
        checkIn: new Date(`${date}T08:00:00-05:00`), checkOut: new Date(`${date}T18:00:00-05:00`),
      })),
    });
    const id = await crear({ amount: 20_000, effectiveFrom: OCT2.from });
    await editar(id, { amount: 35_000, effectiveFrom: NOV2.from });
    const rango = { from: OCT2.from, to: NOV2.to };
    const q = getRequest({ ...rango, type: "payroll" });

    const f = await fila(rango);
    expect(f.finalPay).toBe(f.grossPay + signo * (20_000 + 20_000 + 35_000));
    await pdf(q);
    expect(datosPdf.employees.find((e) => e.employeeId === a.ana.id)!.finalPay).toBe(f.finalPay);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await excel(q)).arrayBuffer());
    const hoja = wb.getWorksheet("Resumen")!;
    expect(hoja.getRows(1, hoja.rowCount)!.find((r) => r.getCell(1).value === a.ana.name)!.getCell(11).value).toBe(f.finalPay);
    session = a.sessionOf("empleado");
    expect((await (await portal(getRequest(rango))).json()).netPayWithBonusesAndDiscounts).toBe(f.finalPay);
  });
});
