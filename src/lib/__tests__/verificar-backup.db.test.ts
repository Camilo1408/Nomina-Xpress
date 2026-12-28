// G15: scripts/verificar-backup.mjs, el simulacro de restauración. Un backup dañado o
// incompleto tiene que notarse aquí y no el día que haga falta.

import { resetDb, seedTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "@/lib/db";

const dir = mkdtempSync(path.join(tmpdir(), "nx-prueba-backup-"));
const bueno = path.join(dir, "backup.sql");
const correr = (script: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [path.resolve(process.cwd(), script), ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
  return { codigo: r.status, salida: r.stdout + r.stderr };
};
const verificar = (archivo: string) => correr("scripts/verificar-backup.mjs", [archivo]);
const copias = () => readdirSync(tmpdir()).filter((f) => f.startsWith("nx-simulacro-"));

beforeAll(async () => {
  await resetDb();
  await seedTenant("a");
  expect(correr("scripts/db-dump.mjs", [bueno], { DUMP_URL: process.env.TURSO_DATABASE_URL!, DUMP_TOKEN: "" }).codigo).toBe(0);
}, 30_000);
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

describe("verificar-backup", { timeout: 30_000 }, () => {
  it("restaura, comprueba, informa la duración, no muestra datos y borra la copia", () => {
    const { codigo, salida } = verificar(bueno);
    expect([codigo, codigo ? salida : ""]).toEqual([0, ""]);
    expect(salida).toMatch(/Resultado: CORRECTO/);
    expect(salida).toMatch(/Duración: \d+([.,]\d+)? s/);
    expect(salida).not.toMatch(/Ana a|admin-a|file:/);
    expect(copias()).toEqual([]);
  });

  it("[NEG] detecta filas perdidas, referencias rotas, un archivo cortado y uno que no es un backup", () => {
    const sql = readFileSync(bueno, "utf8");
    const casos: Array<[string, RegExp]> = [
      [sql.replace(/^INSERT INTO "User".*\n/m, ""), /User: se esperaban 4 filas y hay 3/],
      [sql.replace(/^(INSERT INTO "Tenant".*VALUES \()'[^']+'/m, "$1'otro'"), /referencia rota/],
      [sql.slice(0, Math.floor(sql.length / 2)), /incompleto/],
      ["hola", /no parece un volcado/],
    ];
    for (const [contenido, motivo] of casos) {
      const archivo = path.join(dir, "malo.sql");
      writeFileSync(archivo, contenido);
      const { codigo, salida } = verificar(archivo);
      expect(codigo).toBe(1);
      expect(salida).toMatch(motivo);
    }
    expect(verificar(path.join(dir, "no-existe.sql")).codigo).toBe(1);
    expect(copias()).toEqual([]);
  });
});
