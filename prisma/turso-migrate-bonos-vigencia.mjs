/**
 * Bonos y descuentos con vigencia (RN-26): crea `BonusVersion` y `DiscountVersion` y guarda la
 * configuración actual de cada bono y descuento como vigente desde 2000-01-01. Seguro para
 * ejecutar varias veces (idempotente).
 *
 * No cambia ningún reporte: hasta el primer cambio que se haga después, todas las quincenas
 * siguen usando la configuración que ya usaban.
 *
 * Se corre ANTES de desplegar el código que la usa.
 *
 * Uso (PowerShell) — local:
 *   $env:TURSO_DATABASE_URL="file:./dev.db"
 *   node prisma/turso-migrate-bonos-vigencia.mjs
 *
 * Uso (PowerShell) — producción (demo o cada cliente):
 *   $env:TURSO_DATABASE_URL="libsql://your-db.turso.io"
 *   $env:TURSO_AUTH_TOKEN="eyJ..."
 *   node prisma/turso-migrate-bonos-vigencia.mjs
 *
 * Simulación (no escribe nada):  --dry-run
 *
 * ROLLBACK (con la versión ANTERIOR del código ya desplegada, que no usa las tablas):
 *   node prisma/turso-migrate-bonos-vigencia.mjs --rollback
 *   Se pierden las fechas de vigencia: cada bono y descuento vuelve a aplicar su última
 *   configuración a todas las quincenas, como antes.
 */

import { createClient } from "@libsql/client";

const HISTORY_START = "2000-01-01";
const url = process.env.TURSO_DATABASE_URL ?? "";
const authToken = process.env.TURSO_AUTH_TOKEN;
const rollback = process.argv.includes("--rollback");
const dryRun = process.argv.includes("--dry-run");

if (!url) {
  console.error("❌  Falta TURSO_DATABASE_URL");
  process.exit(1);
}
if (url.startsWith("libsql://") && !authToken) {
  console.error("❌  Falta TURSO_AUTH_TOKEN para una base remota");
  process.exit(1);
}

const FAMILIAS = [
  { nombre: "bono(s)", item: "Bonus", fk: "bonusId", asignacion: "BonusAssignment", tabla: "BonusVersion" },
  { nombre: "descuento(s)", item: "Discount", fk: "discountId", asignacion: "DiscountAssignment", tabla: "DiscountVersion" },
];

const db = createClient(authToken ? { url, authToken } : { url });
const count = async (sql) => Number((await db.execute(sql)).rows[0].n);
const tableExists = async (tabla) =>
  (await count(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '${tabla}'`)) > 0;

let seq = 0;
const newId = () => `fv${Date.now().toString(36)}${(seq += 1).toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Mismo JSON que `serializeConfig` en src/lib/fixed-items.ts. */
const configuracion = (fila, asignaciones) =>
  JSON.stringify({
    valueType: fila.valueType,
    amount: Number(fila.amount),
    assignmentType: fila.assignmentType,
    frequency: fila.frequency,
    monthlyMode: fila.monthlyMode ?? null,
    active: Boolean(Number(fila.active)),
    assignments: asignaciones
      .map((a) => ({ employeeId: a.employeeId, amount: a.amount == null ? null : Number(a.amount) }))
      .sort((a, b) => (a.employeeId < b.employeeId ? -1 : 1)),
  });

async function migrate() {
  console.log(`🔄  Migración: bonos y descuentos con vigencia${dryRun ? " (simulación)" : ""}`);
  console.log(`    Base: ${url.replace(/\?.*$/, "")}\n`);

  for (const f of FAMILIAS) {
    if (!dryRun) {
      await db.batch(
        [
          `CREATE TABLE IF NOT EXISTS "${f.tabla}" (
            "id" TEXT NOT NULL PRIMARY KEY,
            "tenantId" TEXT NOT NULL,
            "${f.fk}" TEXT NOT NULL,
            "effectiveFrom" TEXT NOT NULL,
            "config" TEXT NOT NULL,
            "createdBy" TEXT,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT "${f.tabla}_${f.fk}_fkey" FOREIGN KEY ("${f.fk}") REFERENCES "${f.item}" ("id") ON DELETE CASCADE ON UPDATE CASCADE
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS "${f.tabla}_${f.fk}_effectiveFrom_key" ON "${f.tabla}"("${f.fk}", "effectiveFrom")`,
          `CREATE INDEX IF NOT EXISTS "${f.tabla}_tenantId_${f.fk}_idx" ON "${f.tabla}"("tenantId", "${f.fk}")`,
        ],
        "write"
      );
    }
    const sinHistorial = (await tableExists(f.tabla)) ? `WHERE "id" NOT IN (SELECT "${f.fk}" FROM "${f.tabla}")` : "";
    const pendientes = (await db.execute(`SELECT * FROM "${f.item}" ${sinHistorial}`)).rows;
    const asignaciones = (await db.execute(`SELECT "${f.fk}" AS item, "employeeId", "amount" FROM "${f.asignacion}" WHERE "active" = 1`)).rows;
    if (!dryRun && pendientes.length > 0) {
      await db.batch(
        pendientes.map((fila) => ({
          sql: `INSERT INTO "${f.tabla}" ("id", "tenantId", "${f.fk}", "effectiveFrom", "config", "createdBy") VALUES (?, ?, ?, ?, ?, 'migracion')`,
          args: [newId(), fila.tenantId, fila.id, HISTORY_START, configuracion(fila, asignaciones.filter((a) => a.item === fila.id))],
        })),
        "write"
      );
    }
    console.log(`  ✅  ${f.tabla}: configuración inicial de ${pendientes.length} ${f.nombre}`);

    if (!dryRun) {
      const faltan = await count(`SELECT COUNT(*) AS n FROM "${f.item}" WHERE "id" NOT IN (SELECT "${f.fk}" FROM "${f.tabla}")`);
      if (faltan !== 0) throw new Error(`${faltan} ${f.nombre} quedaron sin configuración inicial`);
    }
  }
  console.log(dryRun ? "\n✅  Simulación terminada: no se escribió nada\n" : "\n✅  Migración completada\n");
}

async function undo() {
  console.log(`↩️   Rollback: bonos y descuentos con vigencia${dryRun ? " (simulación)" : ""}`);
  for (const { tabla } of FAMILIAS) {
    if (dryRun) {
      const n = (await tableExists(tabla)) ? await count(`SELECT COUNT(*) AS n FROM "${tabla}"`) : 0;
      console.log(`✅  Se borraría ${tabla} con ${n} fila(s)`);
    } else {
      await db.execute(`DROP TABLE IF EXISTS "${tabla}"`);
      console.log(`✅  Tabla ${tabla} eliminada`);
    }
  }
}

(rollback ? undo() : migrate())
  .catch((err) => {
    console.error(`\n❌  ${err.message}\n`);
    process.exit(1);
  })
  .finally(() => db.close());
