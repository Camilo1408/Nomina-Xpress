// prisma/turso-migrate-porcentaje-propinas.mjs: idempotente, con simulación y rollback, y
// sin tocar propinas ya repartidas.

import { resetDb, seedTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { prisma } from "@/lib/db";

const run = (...args: string[]) =>
  execFileSync(process.execPath, [path.resolve(process.cwd(), "prisma/turso-migrate-porcentaje-propinas.mjs"), ...args], {
    env: { ...process.env, TURSO_AUTH_TOKEN: "" },
    encoding: "utf8",
  });
const existe = async () =>
  (await prisma.$queryRawUnsafe<unknown[]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'EmployeeTipPercent'`)).length > 0;
const borrarTabla = () => prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "EmployeeTipPercent"`);

beforeEach(async () => {
  run();
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("turso-migrate-porcentaje-propinas", () => {
  it("carga el porcentaje actual desde siempre, una sola vez, y respeta el historial que ya exista", async () => {
    const a = await seedTenant("a");
    await prisma.employee.update({ where: { id: a.luis.id }, data: { tipPercent: 50 } });
    await borrarTabla();
    run();
    await prisma.employeeTipPercent.create({
      data: { tenantId: a.tenantId, employeeId: a.luis.id, effectiveFrom: "2026-11-10", tipPercent: 75 },
    });
    run();
    const filas = await prisma.employeeTipPercent.findMany({ orderBy: [{ tipPercent: "desc" }] });
    expect(filas.map((f) => [f.tenantId, f.employeeId, f.effectiveFrom, f.tipPercent])).toEqual([
      [a.tenantId, a.ana.id, "2000-01-01", 100],
      [a.tenantId, a.luis.id, "2026-11-10", 75],
      [a.tenantId, a.luis.id, "2000-01-01", 50],
    ]);
  });

  it("la simulación no escribe nada y avisa de los repartos con otro porcentaje, sin tocarlos", async () => {
    const a = await seedTenant("a");
    const tip = await prisma.tipEntry.create({
      data: {
        tenantId: a.tenantId, date: "2026-11-04", totalAmount: 1_000, menaje: 100, netAmount: 900,
        periodStart: "2026-11-01", periodEnd: "2026-11-15",
        distributions: { create: { tenantId: a.tenantId, employeeId: a.ana.id, hoursWorked: 8, tipPercent: 40, effectiveHours: 3.2, amount: 900 } },
      },
      include: { distributions: true },
    });
    await borrarTabla();
    const salida = run("--dry-run");
    expect(salida).toContain("2 empleado(s)");
    expect(salida).toContain("1 reparto(s)");
    expect(await existe()).toBe(false);
    run();
    expect(await prisma.tipDistribution.findMany()).toEqual(tip.distributions);
  });

  it("el rollback borra la tabla y volver a migrar la recrea", async () => {
    await seedTenant("a");
    run("--rollback", "--dry-run");
    expect(await existe()).toBe(true);
    run("--rollback");
    expect(await existe()).toBe(false);
    run();
    expect(await prisma.employeeTipPercent.count()).toBe(2);
  });
});
