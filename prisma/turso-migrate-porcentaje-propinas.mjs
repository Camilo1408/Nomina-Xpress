/**
 * Porcentaje de propinas con vigencia (RN-25): crea `EmployeeTipPercent` y le pone a cada
 * empleado que no tenga historial su porcentaje actual, vigente desde 2000-01-01. Seguro para
 * ejecutar varias veces (idempotente).
 *
 * No toca propinas ya repartidas. Al final avisa, sin cambiar nada, si hay repartos guardados
 * con un porcentaje distinto del actual del empleado: recalcular uno de esos días (al editar
 * sus horas o su total) lo pasaría al porcentaje actual, como hasta ahora.
 *
 * Se corre ANTES de desplegar el código que la usa.
 *
 * Uso (PowerShell) — local:
 *   $env:TURSO_DATABASE_URL="file:./dev.db"
 *   node prisma/turso-migrate-porcentaje-propinas.mjs
 *
 * Uso (PowerShell) — producción (demo o cada cliente):
 *   $env:TURSO_DATABASE_URL="libsql://your-db.turso.io"
 *   $env:TURSO_AUTH_TOKEN="eyJ..."
 *   node prisma/turso-migrate-porcentaje-propinas.mjs
 *
 * Simulación (no escribe nada):  --dry-run
 *
 * ROLLBACK (con la versión ANTERIOR del código ya desplegada, que no usa la tabla):
 *   node prisma/turso-migrate-porcentaje-propinas.mjs --rollback
 *   Se pierden las fechas de vigencia. Los repartos guardados no cambian y
 *   `Employee.tipPercent` conserva el último porcentaje.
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

const db = createClient(authToken ? { url, authToken } : { url });
const count = async (sql) => Number((await db.execute(sql)).rows[0].n);
const tableExists = async () =>
  (await count(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'EmployeeTipPercent'`)) > 0;

let seq = 0;
const newId = () => `tp${Date.now().toString(36)}${(seq += 1).toString(36)}${Math.random().toString(36).slice(2, 10)}`;

async function migrate() {
  console.log(`🔄  Migración: porcentaje de propinas con vigencia${dryRun ? " (simulación)" : ""}`);
  console.log(`    Base: ${url.replace(/\?.*$/, "")}\n`);

  if (!dryRun) {
    await db.batch(
      [
        `CREATE TABLE IF NOT EXISTS "EmployeeTipPercent" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "tenantId" TEXT NOT NULL,
          "employeeId" TEXT NOT NULL,
          "effectiveFrom" TEXT NOT NULL,
          "tipPercent" REAL NOT NULL,
          "createdBy" TEXT,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "EmployeeTipPercent_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee" ("id") ON DELETE CASCADE ON UPDATE CASCADE
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeTipPercent_employeeId_effectiveFrom_key" ON "EmployeeTipPercent"("employeeId", "effectiveFrom")`,
        `CREATE INDEX IF NOT EXISTS "EmployeeTipPercent_tenantId_employeeId_idx" ON "EmployeeTipPercent"("tenantId", "employeeId")`,
      ],
      "write"
    );
    console.log("  ✅  Tabla e índices");
  }

  const sinHistorial = (await tableExists())
    ? `WHERE "id" NOT IN (SELECT "employeeId" FROM "EmployeeTipPercent")`
    : "";
  const pendientes = (await db.execute(`SELECT "id", "tenantId", "tipPercent" FROM "Employee" ${sinHistorial}`)).rows;
  if (!dryRun && pendientes.length > 0) {
    await db.batch(
      pendientes.map((e) => ({
        sql: `INSERT INTO "EmployeeTipPercent" ("id", "tenantId", "employeeId", "effectiveFrom", "tipPercent", "createdBy")
              VALUES (?, ?, ?, ?, ?, 'migracion')`,
        args: [newId(), e.tenantId, e.id, HISTORY_START, e.tipPercent],
      })),
      "write"
    );
  }
  console.log(`  ✅  Porcentaje inicial: ${pendientes.length} empleado(s)`);

  const distintos = await count(
    `SELECT COUNT(*) AS n FROM "TipDistribution" d JOIN "Employee" e ON e."id" = d."employeeId"
     WHERE ABS(d."tipPercent" - e."tipPercent") > 0.001`
  );
  if (distintos > 0) {
    console.log(`  ⚠️   ${distintos} reparto(s) guardado(s) con un porcentaje distinto del actual (no se tocan)`);
  }

  if (!dryRun) {
    const faltan = await count(
      `SELECT COUNT(*) AS n FROM "Employee" WHERE "id" NOT IN (SELECT "employeeId" FROM "EmployeeTipPercent")`
    );
    if (faltan !== 0) throw new Error(`${faltan} empleado(s) quedaron sin porcentaje inicial`);
  }
  console.log(dryRun ? "\n✅  Simulación terminada: no se escribió nada\n" : "\n✅  Migración completada\n");
}

async function undo() {
  console.log(`↩️   Rollback: porcentaje de propinas con vigencia${dryRun ? " (simulación)" : ""}`);
  if (dryRun) {
    const n = (await tableExists()) ? await count(`SELECT COUNT(*) AS n FROM "EmployeeTipPercent"`) : 0;
    console.log(`✅  Se borraría la tabla con ${n} fila(s). No se escribió nada\n`);
    return;
  }
  await db.execute(`DROP TABLE IF EXISTS "EmployeeTipPercent"`);
  console.log("✅  Tabla EmployeeTipPercent eliminada\n");
}

(rollback ? undo() : migrate())
  .catch((err) => {
    console.error(`\n❌  ${err.message}\n`);
    process.exit(1);
  })
  .finally(() => db.close());
