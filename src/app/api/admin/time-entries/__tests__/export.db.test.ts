// Reporte de horas: respeta los filtros de la pantalla, no muestra datos de otro restaurante
// y cada descarga queda auditada.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { MAX_PDF_ROWS } from "@/lib/hours-report";
import { shiftDay } from "@/lib/shift-times";
import { GET as excel } from "../export/excel/route";
import { GET as pdf } from "../export/pdf/route";

const RANGO = { from: "2026-12-01", to: "2026-12-28" };
let a: SeededTenant;
let b: SeededTenant;

const turno = (t: SeededTenant, employeeId: string, date: string, de: string, hasta: string, isSpecial = false) =>
  prisma.timeEntry.create({
    data: {
      tenantId: t.tenantId, employeeId, date, isSpecial,
      checkIn: new Date(`${date}T${de}:00-05:00`), checkOut: new Date(`${date}T${hasta}:00-05:00`),
    },
  });

async function libro(query: Record<string, string>) {
  const res = await excel(getRequest(query));
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return { res, resumen: wb.getWorksheet("Resumen")!, detalle: wb.getWorksheet("Detalle por día")! };
}
const columna = (ws: ExcelJS.Worksheet, col: number) =>
  Array.from({ length: ws.rowCount - 2 }, (_, i) => ws.getRow(i + 3).getCell(col).value);

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  await prisma.holiday.create({ data: { tenantId: a.tenantId, name: "Feria local", month: 12, day: 22 } });
  await prisma.holiday.create({ data: { tenantId: b.tenantId, name: "Fiesta ajena", month: 12, day: 22 } });
  await turno(a, a.ana.id, "2026-12-27", "12:10", "15:00", true);
  await turno(a, a.ana.id, "2026-12-27", "18:10", "22:15", true);
  await turno(a, a.ana.id, "2026-12-22", "08:00", "10:00", true);
  await turno(a, a.luis.id, "2026-12-21", "08:00", "16:00");
  await turno(a, a.luis.id, "2026-11-30", "08:00", "16:00"); // fuera del rango
  await turno(b, b.ana.id, "2026-12-21", "08:00", "16:00");
  session = a.sessionOf("admin");
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Descargar el reporte de horas", () => {
  it("sin empleado trae a todos los del restaurante en el rango, y a nadie más", async () => {
    const { res, resumen, detalle } = await libro(RANGO);
    expect(res.headers.get("content-disposition")).toContain('filename="horas_2026-12-01_2026-12-28.xlsx"');
    expect(columna(resumen, 1)).toEqual(["Ana a", "Luis a"]);
    expect(columna(resumen, 2)).toEqual([2, 1]);
    expect(columna(detalle, 1)).toEqual(["Ana a", "Ana a", "Luis a"]);
    expect(columna(detalle, 9)).toEqual(["Festivo: Feria local", "Domingo", "Normal"]);
  });

  it("el turno partido sale en una fila con sus dos entradas y salidas, y las horas son sumables", async () => {
    const { detalle } = await libro({ ...RANGO, employeeId: a.ana.id });
    const minutos = [4, 5, 6, 7, 8].map((c) => {
      const v = detalle.getRow(4).getCell(c).value;
      return v instanceof Date ? v.getUTCHours() * 60 + v.getUTCMinutes() : Math.round(Number(v) * 1440);
    });
    expect(minutos).toEqual([12 * 60 + 10, 15 * 60, 18 * 60 + 10, 22 * 60 + 15, 6 * 60 + 55]);
  });

  it("[RN-23] con el empleado filtrado trae solo el suyo, aunque esté retirado", async () => {
    await prisma.employee.update({ where: { id: a.ana.id }, data: { active: false } });
    const { res, resumen } = await libro({ ...RANGO, employeeId: a.ana.id });
    expect(res.headers.get("content-disposition")).toContain("horas_ana-a_2026-12-01");
    expect(columna(resumen, 1)).toEqual(["Ana a"]);
  });

  it("[NEG] pedir un empleado de otro restaurante no revela nada", async () => {
    const { res, resumen } = await libro({ ...RANGO, employeeId: b.ana.id });
    expect(res.headers.get("content-disposition")).not.toContain("ana");
    expect(columna(resumen, 1)).toEqual(["No hay horas registradas en este período."]);
  });

  it("el PDF se genera, y cada descarga queda auditada con su formato", async () => {
    const res = await pdf(getRequest({ ...RANGO, employeeId: a.ana.id }));
    expect(res.headers.get("content-disposition")).toContain("horas_ana-a_2026-12-01_2026-12-28.pdf");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    await excel(getRequest(RANGO));
    const filas = await prisma.auditLog.findMany({ where: { tenantId: a.tenantId, action: "EXPORT" }, orderBy: { createdAt: "asc" } });
    expect(filas.map((f) => [f.module, JSON.parse(f.after!).format])).toEqual([["TIME_ENTRIES", "PDF"], ["TIME_ENTRIES", "EXCEL"]]);
  });

  it("[LIM] un PDF demasiado largo se rechaza con un aviso, y el Excel sí sale", async () => {
    const ids = Array.from({ length: Math.ceil((MAX_PDF_ROWS + 1) / 300) }, (_, i) => `muchos-${i}`);
    await prisma.employee.createMany({
      data: ids.map((id) => ({ id, tenantId: a.tenantId, name: id, hourlyRateNormal: 1, hourlyRateSpecial: 1 })),
    });
    await prisma.timeEntry.createMany({
      data: ids.flatMap((employeeId) => Array.from({ length: 300 }, (_, i) => {
        const date = shiftDay("2025-01-01", i);
        return { tenantId: a.tenantId, employeeId, date, checkIn: new Date(`${date}T13:00:00Z`), checkOut: new Date(`${date}T21:00:00Z`) };
      })),
    });
    const anio = { from: "2025-01-01", to: "2025-12-31" };
    const res = await pdf(getRequest(anio));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Excel");
    expect((await excel(getRequest(anio))).status).toBe(200);
    expect((await pdf(getRequest({ ...anio, employeeId: ids[0] }))).status).toBe(200);
  });

  it("[NEG] fechas malas 400; empleado 403; sin sesión 401; y nada de eso se audita", async () => {
    for (const exportar of [excel, pdf]) {
      session = a.sessionOf("admin");
      expect((await exportar(getRequest({ from: RANGO.from }))).status).toBe(400);
      expect((await exportar(getRequest({ from: "2024-01-01", to: "2026-01-01" }))).status).toBe(400);
      session = a.sessionOf("empleado");
      expect((await exportar(getRequest(RANGO))).status).toBe(403);
      session = null;
      expect((await exportar(getRequest(RANGO))).status).toBe(401);
    }
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
