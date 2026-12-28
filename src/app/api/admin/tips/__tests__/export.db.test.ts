// Exportar propinas: el Excel trae las cifras guardadas del restaurante de la sesión y de
// ningún otro, y la exportación queda auditada.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { GET as excel } from "../export/excel/route";
import { GET as pdf } from "../export/pdf/route";

const RANGO = { from: "2026-11-01", to: "2026-11-15" };
let a: SeededTenant;
let b: SeededTenant;

const propina = (t: SeededTenant, monto: number) =>
  prisma.tipEntry.create({
    data: {
      tenantId: t.tenantId, date: "2026-11-04", periodStart: RANGO.from, periodEnd: RANGO.to,
      totalAmount: monto, menaje: monto * 0.1, netAmount: monto * 0.9,
      distributions: { create: { tenantId: t.tenantId, employeeId: t.ana.id, hoursWorked: 8, tipPercent: 100, effectiveHours: 8, amount: monto * 0.9 } },
    },
  });

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  await propina(a, 100_000);
  await propina(b, 777_770);
  session = a.sessionOf("admin");
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Exportar propinas", () => {
  it("[RN-01] el Excel trae el reparto de su restaurante y nada del otro", async () => {
    const res = await excel(getRequest(RANGO));
    expect(res.headers.get("content-disposition")).toContain("propinas_2026-11-01_2026-11-15.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const celdas = wb.worksheets.flatMap((h) => h.getSheetValues().flat().map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))));
    const texto = celdas.join("|");
    expect(texto).toContain("Ana a");
    expect(celdas).toContain("90000");
    expect(texto).not.toMatch(/Ana b|777770|699993/);
  });

  it("el PDF se genera, y cada exportación queda auditada con su formato", async () => {
    const res = await pdf(getRequest(RANGO));
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    await excel(getRequest(RANGO));
    const filas = await prisma.auditLog.findMany({ where: { tenantId: a.tenantId, action: "EXPORT" }, orderBy: { createdAt: "asc" } });
    expect(filas.map((f) => JSON.parse(f.after!).format)).toEqual(["PDF", "EXCEL"]);
  });

  it("[NEG] sin fechas 400; empleado 403; sin sesión 401; y nada de eso se audita", async () => {
    for (const exportar of [excel, pdf]) {
      session = a.sessionOf("admin");
      expect((await exportar(getRequest({ from: RANGO.from }))).status).toBe(400);
      session = a.sessionOf("empleado");
      expect((await exportar(getRequest(RANGO))).status).toBe(403);
      session = null;
      expect((await exportar(getRequest(RANGO))).status).toBe(401);
    }
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
