// Borrar un empleado: solo si nunca tuvo horas ni dinero, y todo o nada.

import { jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { DELETE } from "../[id]/route";

const DIA = "2026-11-04";
let a: SeededTenant;
let b: SeededTenant;
const borrar = (id: string) => DELETE(jsonRequest("DELETE"), routeParams({ id }));

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  session = a.sessionOf("proprietario");
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** Una fila de cada tipo de historial que impide borrar. */
const historial: Record<string, () => Promise<unknown>> = {
  "horas registradas": () =>
    prisma.timeEntry.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, date: DIA, checkIn: new Date(`${DIA}T13:00:00Z`) } }),
  propinas: () =>
    prisma.tipEntry.create({
      data: {
        tenantId: a.tenantId, date: DIA, totalAmount: 10, menaje: 0, netAmount: 10, periodStart: "2026-11-01", periodEnd: "2026-11-15",
        distributions: { create: { tenantId: a.tenantId, employeeId: a.ana.id, hoursWorked: 1, tipPercent: 100, effectiveHours: 1, amount: 10 } },
      },
    }),
  "ajustes de pago": () =>
    prisma.payAdjustment.create({
      data: { tenantId: a.tenantId, employeeId: a.ana.id, periodStart: "2026-11-01", periodEnd: "2026-11-15", type: "ADDITION", amount: 5, description: "x" },
    }),
};

async function concurso() {
  return prisma.contest.create({
    data: {
      tenantId: a.tenantId, name: "C", startDate: DIA, endDate: DIA, status: "FINALIZADO", payoutMode: "UNICO",
      items: { create: { tenantId: a.tenantId, name: "I", goalValue: 1, goalUnit: "u", criteria: "MAYOR_VALOR", percent: 5, winnerMode: "GANADOR_UNICO" } },
    },
    include: { items: true },
  });
}
historial["resultados de concurso"] = async () => {
  const c = await concurso();
  await prisma.contestItemResult.create({ data: { tenantId: a.tenantId, contestItemId: c.items[0].id, employeeId: a.ana.id, value: 2 } });
};
historial["bonos de concurso"] = async () => {
  const c = await concurso();
  await prisma.contestBonus.create({
    data: {
      tenantId: a.tenantId, contestId: c.id, contestItemId: c.items[0].id, employeeId: a.ana.id, contestName: "C", itemName: "I",
      goalSnapshot: "1 u", criteriaSnapshot: "MAYOR_VALOR", percentSnapshot: 5, tipBaseSnapshot: 100, reservedAmount: 5, resultValue: 2,
      periodStart: DIA, periodEnd: DIA, shareRatio: 1, totalAmount: 5, paidAmount: 0, status: "PENDIENTE",
    },
  });
};

/** Todo lo que cuelga del empleado, para comprobar que no se perdió nada. */
async function foto() {
  const where = { employeeId: a.ana.id };
  return Promise.all([
    prisma.employee.count({ where: { id: a.ana.id } }), prisma.user.count({ where }), prisma.timeEntry.count({ where }),
    prisma.tipDistribution.count({ where }), prisma.payAdjustment.count({ where }), prisma.contestBonus.count({ where }),
    prisma.contestItemResult.count({ where }), prisma.scheduleShift.count({ where }),
  ]);
}

describe("DELETE /api/admin/employees/[id]", () => {
  it.each(Object.keys(historial))("[NEG] con %s responde 409, dice por qué y no borra nada", async (tipo) => {
    await historial[tipo]();
    const antes = await foto();
    const res = await borrar(a.ana.id);
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error).toContain(tipo);
    expect(error).toMatch(/desactívalo/i);
    expect(await foto()).toEqual(antes);
  });

  it("sin historial se elimina con su acceso y sus turnos programados", async () => {
    await prisma.schedule.create({
      data: { tenantId: a.tenantId, name: "S", weekStart: "2026-11-02", shifts: { create: { employeeId: a.ana.id, date: DIA, startTime: "08:00", endTime: "12:00" } } },
    });
    expect((await borrar(a.ana.id)).status).toBe(200);
    expect(await foto()).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await prisma.employee.count({ where: { id: a.luis.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "DELETE", module: "EMPLOYEES" } })).toBe(1);
  });

  it("si falla a la mitad, el acceso y los turnos siguen ahí", async () => {
    await prisma.schedule.create({
      data: { tenantId: a.tenantId, name: "S", weekStart: "2026-11-02", shifts: { create: { employeeId: a.ana.id, date: DIA, startTime: "08:00", endTime: "12:00" } } },
    });
    const antes = await foto();
    await prisma.$executeRawUnsafe(`CREATE TRIGGER falla_borrar BEFORE DELETE ON "Employee" BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END`);
    try {
      expect((await borrar(a.ana.id)).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER falla_borrar`);
    }
    expect(await foto()).toEqual(antes);
  });

  it("[RN-01][CP-50] otro tenant 404, sin permiso 403 y sin sesión 401, sin borrar", async () => {
    expect((await borrar(b.ana.id)).status).toBe(404);
    session = a.sessionOf("empleado");
    expect((await borrar(a.luis.id)).status).toBe(403);
    session = null;
    expect((await borrar(a.luis.id)).status).toBe(401);
    expect(await prisma.employee.count()).toBe(4);
  });
});
