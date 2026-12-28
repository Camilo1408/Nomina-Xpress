import { resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { prisma } from "@/lib/db";
import { isBusyError, serialTransaction } from "@/lib/serial-transaction";

let a: SeededTenant;
beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const nota = (tx: { tenant: typeof prisma.tenant }, name: string) =>
  tx.tenant.update({ where: { id: a.tenantId }, data: { name } });

describe("serialTransaction", () => {
  it("espera a que otra conexión suelte la base, en vez de fallar", async () => {
    // Otra instancia del servidor: conexión propia con el candado de escritura tomado.
    const otra = createClient({ url: process.env.TURSO_DATABASE_URL! });
    const candado = await otra.transaction("write");
    setTimeout(() => void candado.commit(), 150);
    let intentos = 0;
    await serialTransaction(a.tenantId, async (tx) => {
      intentos++;
      await nota(tx, "Guardado");
    });
    expect(intentos).toBe(1); // El candado se toma antes de `fn`: no se repite trabajo.
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } })).name).toBe("Guardado");
    otra.close();
  });

  it("toma el candado antes de leer: nadie escribe entre la comprobación y el guardado", async () => {
    const otra = createClient({ url: process.env.TURSO_DATABASE_URL! });
    await serialTransaction(a.tenantId, async (tx) => {
      await tx.tenant.findFirst();
      await expect(otra.execute(`UPDATE "Tenant" SET "name" = 'Colado'`)).rejects.toSatisfy(isBusyError);
    });
    otra.close();
  });

  it("si `fn` falla no queda nada y el error no se reintenta", async () => {
    let intentos = 0;
    await expect(
      serialTransaction(a.tenantId, async (tx) => {
        intentos++;
        await nota(tx, "A medias");
        throw new Error("fallo a mitad");
      })
    ).rejects.toThrow("fallo a mitad");
    expect(intentos).toBe(1);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } })).name).toBe("Restaurante a");
  });
});

describe("scripts/buscar-horas-solapadas.mjs", () => {
  it("encuentra las horas repetidas y no señala turnos seguidos ni de otra persona", async () => {
    const t = (employeeId: string, ini: string, fin: string | null, extra = {}) => ({
      tenantId: a.tenantId, employeeId, date: "2026-11-04",
      checkIn: new Date(`2026-11-04T${ini}:00-05:00`), checkOut: fin ? new Date(`2026-11-04T${fin}:00-05:00`) : null, ...extra,
    });
    await prisma.timeEntry.createMany({
      data: [t(a.ana.id, "08:00", "12:00"), t(a.ana.id, "10:00", "14:00"), t(a.luis.id, "08:00", "12:00"), t(a.luis.id, "12:00", "16:00")],
    });
    const { stdout, status } = spawnSync(process.execPath, ["scripts/buscar-horas-solapadas.mjs"], { encoding: "utf8", env: process.env });
    expect(status).toBe(0);
    expect(stdout).toContain("Ana a");
    expect(stdout).not.toContain("Luis a");
    expect(stdout).toContain("Registros revisados: 4. Casos: 1. Horas repetidas: 2.00.");
  });
});
