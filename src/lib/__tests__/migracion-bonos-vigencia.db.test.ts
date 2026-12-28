// prisma/turso-migrate-bonos-vigencia.mjs: idempotente, con simulación y rollback, y guarda
// exactamente la configuración que el código lee de la fila (ningún reporte cambia).

import { resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { prisma } from "@/lib/db";
import { HISTORY_START } from "@/lib/employee-history";
import { configOfRow, serializeConfig } from "@/lib/fixed-items";

const run = (...args: string[]) =>
  execFileSync(process.execPath, [path.resolve(process.cwd(), "prisma/turso-migrate-bonos-vigencia.mjs"), ...args], {
    env: { ...process.env, TURSO_AUTH_TOKEN: "" },
    encoding: "utf8",
  });
const tablas = async () =>
  (await prisma.$queryRawUnsafe<unknown[]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('BonusVersion', 'DiscountVersion')`)).length;

let a: SeededTenant;
beforeEach(async () => {
  run();
  await resetDb();
  a = await seedTenant("a");
  const fijo = { tenantId: a.tenantId, frequency: "BIWEEKLY" };
  await prisma.bonus.create({
    data: {
      ...fijo, name: "Por persona", valueType: "PER_EMPLOYEE", amount: 0, assignmentType: "SPECIFIC", active: false,
      assignments: { create: [a.luis, a.ana].map((e, i) => ({ tenantId: a.tenantId, employeeId: e.id, amount: 30_000 + i })) },
    },
  });
  await prisma.discount.create({ data: { ...fijo, name: "Mensual", valueType: "STANDARD", amount: 12_500.5, assignmentType: "ALL", frequency: "MONTHLY", monthlyMode: "SPLIT" } });
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("turso-migrate-bonos-vigencia", () => {
  it("guarda la configuración actual desde siempre, una sola vez, y respeta el historial que exista", async () => {
    run("--rollback");
    run();
    const bono = await prisma.bonus.findFirstOrThrow({ include: { assignments: true, versions: true } });
    const descuento = await prisma.discount.findFirstOrThrow({ include: { assignments: true, versions: true } });
    for (const fila of [bono, descuento]) {
      expect(fila.versions.map((v) => [v.tenantId, v.effectiveFrom, v.config])).toEqual([
        [a.tenantId, HISTORY_START, serializeConfig(configOfRow(fila))],
      ]);
    }
    await prisma.bonusVersion.create({ data: { tenantId: a.tenantId, bonusId: bono.id, effectiveFrom: "2026-11-16", config: "{}" } });
    run();
    expect([await prisma.bonusVersion.count(), await prisma.discountVersion.count()]).toEqual([2, 1]);
  });

  it("la simulación cuenta lo que haría y no escribe nada", async () => {
    run("--rollback");
    const salida = run("--dry-run");
    expect(salida).toContain("1 bono(s)");
    expect(salida).toContain("1 descuento(s)");
    expect(await tablas()).toBe(0);
    run();
    run("--rollback", "--dry-run");
    expect(await tablas()).toBe(2);
  });

  it("borrar un bono borra su historial", async () => {
    run("--rollback");
    run();
    await prisma.bonus.deleteMany();
    expect([await prisma.bonusVersion.count(), await prisma.discountVersion.count()]).toEqual([0, 1]);
  });
});
