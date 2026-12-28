// G8: scripts/migrar-cliente.mjs, lo que corre el workflow «Migrar la base de un cliente».
// Ensaya la migración en una copia y solo escribe en la base real cuando se le pide.

import { resetDb, seedTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "@/lib/db";

const MIGRACION = "porcentaje-propinas";
const correr = (env: Record<string, string>) => {
  const r = spawnSync(process.execPath, [path.resolve(process.cwd(), "scripts/migrar-cliente.mjs")], {
    env: {
      ...process.env,
      DB_TARGETS: JSON.stringify([
        { name: "prueba", url: process.env.TURSO_DATABASE_URL, token: "" },
        { name: "otro", url: "file:./no-debe-abrirse.db", token: "token-que-no-debe-verse" },
      ]),
      CLIENTE: "prueba", MIGRACION, MODO: "simular", ...env,
    },
    encoding: "utf8",
  });
  return { codigo: r.status, salida: r.stdout + r.stderr };
};
const existe = async () =>
  (await prisma.$queryRawUnsafe<unknown[]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'EmployeeTipPercent'`)).length > 0;
const copias = () => readdirSync(tmpdir()).filter((f) => f.startsWith("nx-migracion-"));

beforeEach(async () => {
  await resetDb();
  spawnSync(process.execPath, [path.resolve(process.cwd(), `prisma/turso-migrate-${MIGRACION}.mjs`)]);
  await seedTenant("a");
  await prisma.$executeRawUnsafe(`DROP TABLE "EmployeeTipPercent"`);
}, 60_000);
afterAll(async () => {
  await prisma.$disconnect();
});

describe("migrar-cliente", { timeout: 60_000 }, () => {
  it("simular ensaya en una copia, dice qué cambiaría, no toca la base y borra la copia", async () => {
    const antes = copias();
    const { codigo, salida } = correr({});
    expect(salida).toContain("tabla nueva: EmployeeTipPercent (2 filas)");
    expect(salida).toContain("Los datos que ya existían no cambian");
    expect(codigo).toBe(0);
    expect(await existe()).toBe(false);
    expect(copias()).toEqual(antes);
  });

  it("aplicar la ejecuta en la base, y repetirla no cambia nada", async () => {
    expect(correr({ MODO: "aplicar" }).codigo).toBe(0);
    expect(await prisma.employeeTipPercent.count()).toBe(2);
    const { codigo, salida } = correr({ MODO: "aplicar" });
    expect([codigo, salida.includes("sin cambios de esquema")]).toEqual([0, true]);
    expect(await prisma.employeeTipPercent.count()).toBe(2);
  });

  it("[NEG] si el ensayo falla, no toca la base aunque se haya pedido aplicar", async () => {
    // Un empleado que apunta a un restaurante inexistente: la copia no pasa la revisión.
    await prisma.$executeRawUnsafe("PRAGMA foreign_keys = OFF");
    await prisma.$executeRawUnsafe(`UPDATE "Employee" SET "tenantId" = 'roto'`);
    await prisma.$executeRawUnsafe("PRAGMA foreign_keys = ON");
    const { codigo, salida } = correr({ MODO: "aplicar" });
    expect(codigo).toBe(1);
    expect(salida).toContain("no se tocó la base");
    expect(await existe()).toBe(false);
  });

  it("[NEG] cliente, migración o modo desconocidos, o sin DB_TARGETS: no abre ninguna base", async () => {
    for (const env of [{ CLIENTE: "all" }, { CLIENTE: "" }, { MIGRACION: "../../x" }, { MIGRACION: "tips" }, { MODO: "si" }, { DB_TARGETS: "" }, { DB_TARGETS: "{" }] as Record<string, string>[]) {
      const { codigo, salida } = correr(env);
      expect(codigo).toBe(1);
      expect(salida).not.toContain("token-que-no-debe-verse");
    }
    expect(await existe()).toBe(false);
  });

  it.each(["concursos", "schedule-restday", "session-version", "login-throttle", "historial-empleado"])(
    "«%s» se ensaya sin errores sobre una base al día", (m) => {
      const { codigo, salida } = correr({ MIGRACION: m });
      expect([codigo, codigo ? salida : ""]).toEqual([0, ""]);
    });
});
