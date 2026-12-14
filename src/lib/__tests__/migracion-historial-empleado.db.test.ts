// prisma/turso-migrate-historial-empleado.mjs sobre una base con datos anteriores al
// historial: idempotente, no cambia lo que paga ningún reporte y deja a los inactivos con
// su fecha de salida. El rollback borra las dos tablas.

import { resetDb, seedTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { prisma } from "@/lib/db";

const SCRIPT = path.resolve(process.cwd(), "prisma/turso-migrate-historial-empleado.mjs");
const run = (...args: string[]) =>
  execFileSync(process.execPath, [SCRIPT, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, TURSO_AUTH_TOKEN: "" },
    encoding: "utf8",
  });

/** Deja la base como estaba antes de esta versión: sin las tablas del historial. */
async function sinHistorial() {
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "EmployeeRate"`);
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "EmployeeActivePeriod"`);
}

const tablas = async () =>
  (
    await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('EmployeeRate', 'EmployeeActivePeriod') ORDER BY name`
    )
  ).map((t) => t.name);

beforeEach(async () => {
  // Una corrida anterior pudo dejar la base sin las tablas: el script las vuelve a crear.
  run();
  await resetDb();
});

afterAll(async () => {
  run();
  await prisma.$disconnect();
});

describe("turso-migrate-historial-empleado", () => {
  it("crea el historial con el estado actual y es idempotente", async () => {
    const a = await seedTenant("a");
    // Luis está inactivo: su último registro de horas es del 5/11 y su DEACTIVATE quedó en
    // la auditoría el 6/11 (hora de Colombia).
    await prisma.employee.update({ where: { id: a.luis.id }, data: { active: false } });
    await prisma.timeEntry.create({
      data: {
        tenantId: a.tenantId, employeeId: a.luis.id, date: "2026-11-05",
        checkIn: new Date("2026-11-05T08:00:00-05:00"), checkOut: new Date("2026-11-05T16:00:00-05:00"),
      },
    });
    await prisma.auditLog.create({
      data: {
        tenantId: a.tenantId, username: "admin", role: "ADMIN", action: "DEACTIVATE", module: "EMPLOYEES",
        entityId: a.luis.id, description: "Desactivó", createdAt: new Date("2026-11-07T02:00:00Z"),
      },
    });
    await sinHistorial();

    run();
    run(); // segunda vez: no duplica nada

    const rates = await prisma.employeeRate.findMany({ orderBy: { hourlyRateNormal: "desc" } });
    expect(rates.map((r) => [r.employeeId, r.effectiveFrom, r.hourlyRateNormal, r.hourlyRateSpecial])).toEqual([
      [a.ana.id, "2000-01-01", 10_000, 15_000],
      [a.luis.id, "2000-01-01", 8_000, 12_000],
    ]);

    const periods = await prisma.employeeActivePeriod.findMany();
    expect(periods).toHaveLength(2);
    expect(periods.find((p) => p.employeeId === a.ana.id)).toMatchObject({ startDate: "2000-01-01", endDate: null });
    // Su último día es el del último registro (5/11), no el de la desactivación (6/11).
    expect(periods.find((p) => p.employeeId === a.luis.id)).toMatchObject({ startDate: "2000-01-01", endDate: "2026-11-05" });
  });

  it("una desactivación muy posterior al último registro no lo deja activo hasta esa fecha", async () => {
    // Caso real: limpieza de inactivos meses después de su último día trabajado.
    const a = await seedTenant("a");
    await prisma.employee.update({ where: { id: a.luis.id }, data: { active: false } });
    await prisma.timeEntry.create({
      data: {
        tenantId: a.tenantId, employeeId: a.luis.id, date: "2026-07-13",
        checkIn: new Date("2026-07-13T08:00:00-05:00"), checkOut: new Date("2026-07-13T16:00:00-05:00"),
      },
    });
    await prisma.auditLog.create({
      data: {
        tenantId: a.tenantId, username: "admin", role: "ADMIN", action: "DEACTIVATE", module: "EMPLOYEES",
        entityId: a.luis.id, description: "Desactivó", createdAt: new Date("2026-11-16T15:00:00Z"),
      },
    });
    await sinHistorial();
    run();
    const luis = await prisma.employeeActivePeriod.findFirstOrThrow({ where: { employeeId: a.luis.id } });
    expect(luis.endDate).toBe("2026-07-13");
  });

  it("sin registros de horas usa la fecha de la desactivación en la auditoría", async () => {
    const a = await seedTenant("a");
    await prisma.employee.update({ where: { id: a.luis.id }, data: { active: false } });
    await prisma.auditLog.create({
      data: {
        tenantId: a.tenantId, username: "admin", role: "ADMIN", action: "DEACTIVATE", module: "EMPLOYEES",
        entityId: a.luis.id, description: "Desactivó", createdAt: new Date("2026-11-07T02:00:00Z"),
      },
    });
    await sinHistorial();
    run();
    const luis = await prisma.employeeActivePeriod.findFirstOrThrow({ where: { employeeId: a.luis.id } });
    // 2026-11-07T02:00Z es el 6/11 a las 21:00 en Colombia.
    expect(luis.endDate).toBe("2026-11-06");
  });

  it("el rollback borra las dos tablas y volver a migrar las recrea", async () => {
    await seedTenant("a");
    run("--rollback");
    expect(await tablas()).toEqual([]);
    run();
    expect(await tablas()).toEqual(["EmployeeActivePeriod", "EmployeeRate"]);
    expect(await prisma.employeeRate.count()).toBe(2);
  });
});
