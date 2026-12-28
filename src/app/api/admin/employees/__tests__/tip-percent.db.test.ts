// RN-25: el porcentaje de propinas tiene vigencia. Cambiarlo no toca los días anteriores, y
// los que sí cambian se recalculan completos o no se cambia nada.

import { getRequest, jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));
const HOY = "2026-12-14";
vi.mock("@/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils")>();
  return { ...actual, todayColombia: () => HOY };
});

import { prisma } from "@/lib/db";
import { recalculateTipForDate } from "@/lib/recalculate-tips";
import { POST as crearEmpleado } from "../route";
import { PUT as editarEmpleado } from "../[id]/route";
import { GET as impacto } from "../[id]/tip-impact/route";
import { POST as crearPropina } from "../../tips/route";

const DIAS = ["2026-12-01", "2026-12-08", "2026-12-14", "2026-12-20"];
let a: SeededTenant;

const editar = (body: unknown, id = a.luis.id) => editarEmpleado(jsonRequest("PUT", body), routeParams({ id }));
/** Parte de Ana y de Luis cada día; ambos trabajan 6 h y hay 90.000 netos. */
const reparto = async () =>
  Object.fromEntries(
    (await prisma.tipEntry.findMany({ include: { distributions: true }, orderBy: { date: "asc" } })).map((t) => [
      t.date.slice(5),
      [a.ana.id, a.luis.id].map((id) => t.distributions.find((d) => d.employeeId === id)?.amount),
    ]),
  );
const IGUAL = [45_000, 45_000];
const MEDIO = [60_000, 30_000];

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  session = a.sessionOf("proprietario");
  for (const date of DIAS) {
    await prisma.timeEntry.createMany({
      data: [a.ana.id, a.luis.id].map((employeeId) => ({
        tenantId: a.tenantId, employeeId, date,
        checkIn: new Date(`${date}T08:00:00-05:00`), checkOut: new Date(`${date}T14:00:00-05:00`),
      })),
    });
    expect((await crearPropina(jsonRequest("POST", { date, totalAmount: 100_000 }))).status).toBe(201);
  }
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Porcentaje de propinas con vigencia (RN-25)", () => {
  it("sin fecha rige desde hoy: los días anteriores quedan como estaban", async () => {
    expect((await editar({ tipPercent: 50 })).status).toBe(200);
    expect(await reparto()).toEqual({ "12-01": IGUAL, "12-08": IGUAL, "12-14": MEDIO, "12-20": MEDIO });
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.luis.id } })).tipPercent).toBe(50);
  });

  it("recalcular después un día anterior sigue usando el porcentaje de ese día", async () => {
    await editar({ tipPercent: 50 });
    await prisma.timeEntry.deleteMany({ where: { employeeId: a.ana.id, date: "2026-12-01" } });
    for (const d of DIAS) await recalculateTipForDate(a.tenantId, d);
    expect(await reparto()).toEqual({ "12-01": [undefined, 90_000], "12-08": IGUAL, "12-14": MEDIO, "12-20": MEDIO });
    const dia1 = await prisma.tipDistribution.findFirstOrThrow({ where: { employeeId: a.luis.id, tipEntry: { date: "2026-12-01" } } });
    expect(dia1.tipPercent).toBe(100);
  });

  it("con fecha pasada recalcula desde ella, y hasta el siguiente cambio", async () => {
    await editar({ tipPercent: 0, tipPercentEffectiveFrom: "2026-12-14" });
    await editar({ tipPercent: 50, tipPercentEffectiveFrom: "2026-12-08" });
    expect(await reparto()).toEqual({ "12-01": IGUAL, "12-08": MEDIO, "12-14": [90_000, 0], "12-20": [90_000, 0] });
    // Hoy sigue rigiendo el 0 %.
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.luis.id } })).tipPercent).toBe(0);
  });

  it("con fecha futura no cambia nada hasta ese día", async () => {
    await editar({ tipPercent: 50, tipPercentEffectiveFrom: "2026-12-20" });
    expect(await reparto()).toEqual({ "12-01": IGUAL, "12-08": IGUAL, "12-14": IGUAL, "12-20": MEDIO });
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.luis.id } })).tipPercent).toBe(100);
    // Guardar la ficha tal como se muestra hoy no deshace el cambio programado.
    await editar({ phone: "300", tipPercent: 100 });
    expect(await prisma.employeeTipPercent.count({ where: { employeeId: a.luis.id } })).toBe(2);
  });

  it("si falla el recálculo de un día no se guarda ni el porcentaje", async () => {
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER fallo BEFORE UPDATE ON "TipEntry" WHEN OLD."date" = '2026-12-20' BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END`
    );
    try {
      await expect(editar({ tipPercent: 50, tipPercentEffectiveFrom: "2026-12-01" })).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER fallo`);
    }
    expect(Object.values(await reparto())).toEqual([IGUAL, IGUAL, IGUAL, IGUAL]);
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.luis.id } })).tipPercent).toBe(100);
    expect(await prisma.employeeTipPercent.count()).toBe(0);
  });

  it("el alta guarda el porcentaje desde su ingreso, y la fecha se valida", async () => {
    const res = await crearEmpleado(jsonRequest("POST", { name: "Marta", tipPercent: 60, startDate: "2026-12-10" }));
    const { id } = await res.json();
    expect(await prisma.employeeTipPercent.findMany({ where: { employeeId: id } })).toEqual([
      expect.objectContaining({ effectiveFrom: "2026-12-10", tipPercent: 60 }),
    ]);
    expect((await editar({ tipPercent: 50, tipPercentEffectiveFrom: "14/12/2026" })).status).toBe(400);
  });

  it("el aviso previo cuenta los días de propinas que cambian; exige permiso y tenant", async () => {
    const pedir = (from: string, id = a.luis.id) => impacto(getRequest({ from }), routeParams({ id }));
    expect(await (await pedir("2026-12-08")).json()).toEqual({ days: 3 });
    await editar({ tipPercent: 50, tipPercentEffectiveFrom: "2026-12-14" });
    expect(await (await pedir("2026-12-08")).json()).toEqual({ days: 1 });
    expect((await pedir("ayer")).status).toBe(400);
    const b = await seedTenant("b");
    expect((await pedir("2026-12-08", b.ana.id)).status).toBe(404);
    session = a.sessionOf("empleado");
    expect((await pedir("2026-12-08")).status).toBe(403);
    session = null;
    expect((await pedir("2026-12-08")).status).toBe(401);
  });
});
