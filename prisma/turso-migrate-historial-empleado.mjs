/**
 * Historial del empleado (RN-22, RN-23): crea `EmployeeRate` (valor de hora con vigencia)
 * y `EmployeeActivePeriod` (periodos activos) y los llena con el estado actual de cada
 * empleado. Seguro para ejecutar varias veces (idempotente): solo completa a los empleados
 * que aún no tienen historial.
 *
 * Qué carga:
 *  - Tarifa: una fila por empleado con vigencia 2000-01-01 y su valor de hora actual. Todo
 *    lo ya registrado se sigue pagando igual: ningún reporte cambia al desplegar.
 *  - Periodo: desde 2000-01-01. Si el empleado está inactivo, el último día trabajado es la
 *    fecha de su último registro de horas; si no tiene ninguno, la (hora de Colombia) de su
 *    último DEACTIVATE en la auditoría; si tampoco, la de su `updatedAt`.
 *    El registro va primero porque una desactivación puede ser muy posterior al último día
 *    trabajado (limpiezas): con la fecha de auditoría figuraría en quincenas sin horas y
 *    recibiría ahí los bonos fijos completos.
 *
 * Usa `@libsql/client`, el mismo cliente de la app: sirve para `file:./dev.db` y para Turso.
 *
 * Uso (PowerShell) — local:
 *   $env:TURSO_DATABASE_URL="file:./dev.db"
 *   node prisma/turso-migrate-historial-empleado.mjs
 *
 * Uso (PowerShell) — producción (demo o cada cliente):
 *   $env:TURSO_DATABASE_URL="libsql://your-db.turso.io"
 *   $env:TURSO_AUTH_TOKEN="eyJ..."
 *   node prisma/turso-migrate-historial-empleado.mjs
 *
 * ROLLBACK:
 *   node prisma/turso-migrate-historial-empleado.mjs --rollback
 *   (borra las dos tablas). La versión anterior del código no las usa: con o sin ellas
 *   funciona igual. Se pierden los cambios de valor de hora con fecha y las fechas de
 *   desactivación registrados después de migrar; `Employee.active` y `hourlyRate*` quedan
 *   con el estado de hoy.
 */

import { createClient } from "@libsql/client";

const HISTORY_START = "2000-01-01";
const url = process.env.TURSO_DATABASE_URL ?? "";
const authToken = process.env.TURSO_AUTH_TOKEN;
const rollback = process.argv.includes("--rollback");

if (!url) {
  console.error("❌  Falta TURSO_DATABASE_URL");
  process.exit(1);
}
if (url.startsWith("libsql://") && !authToken) {
  console.error("❌  Falta TURSO_AUTH_TOKEN para una base remota");
  process.exit(1);
}

const db = createClient(authToken ? { url, authToken } : { url });

/** Fecha "YYYY-MM-DD" en hora de Colombia de un instante guardado por Prisma. */
function colombiaDate(value) {
  if (value === null || value === undefined) return null;
  // Prisma en SQLite guarda DateTime como milisegundos (número) o ISO (texto).
  const d = typeof value === "number" || /^\d+$/.test(String(value)) ? new Date(Number(value)) : new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(d);
}

let seq = 0;
function newId(prefix) {
  seq += 1;
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

async function migrate() {
  console.log("🔄  Migración: historial del empleado (valor de hora y periodos activos)");
  console.log(`    Base: ${url.replace(/\?.*$/, "")}\n`);

  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS "EmployeeRate" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantId" TEXT NOT NULL,
        "employeeId" TEXT NOT NULL,
        "effectiveFrom" TEXT NOT NULL,
        "hourlyRateNormal" REAL NOT NULL,
        "hourlyRateSpecial" REAL NOT NULL,
        "createdBy" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "EmployeeRate_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeRate_employeeId_effectiveFrom_key" ON "EmployeeRate"("employeeId", "effectiveFrom")`,
      `CREATE INDEX IF NOT EXISTS "EmployeeRate_tenantId_employeeId_idx" ON "EmployeeRate"("tenantId", "employeeId")`,
      `CREATE TABLE IF NOT EXISTS "EmployeeActivePeriod" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantId" TEXT NOT NULL,
        "employeeId" TEXT NOT NULL,
        "startDate" TEXT NOT NULL,
        "endDate" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "EmployeeActivePeriod_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS "EmployeeActivePeriod_tenantId_employeeId_idx" ON "EmployeeActivePeriod"("tenantId", "employeeId")`,
    ],
    "write"
  );
  console.log("  ✅  Tablas e índices");

  // Tarifa inicial para quien no tiene ninguna.
  const sinTarifa = await db.execute(
    `SELECT "id", "tenantId", "hourlyRateNormal", "hourlyRateSpecial" FROM "Employee"
     WHERE "id" NOT IN (SELECT "employeeId" FROM "EmployeeRate")`
  );
  if (sinTarifa.rows.length > 0) {
    await db.batch(
      sinTarifa.rows.map((e) => ({
        sql: `INSERT INTO "EmployeeRate" ("id", "tenantId", "employeeId", "effectiveFrom", "hourlyRateNormal", "hourlyRateSpecial", "createdBy")
              VALUES (?, ?, ?, ?, ?, ?, 'migracion')`,
        args: [newId("rate"), e.tenantId, e.id, HISTORY_START, e.hourlyRateNormal, e.hourlyRateSpecial],
      })),
      "write"
    );
  }
  console.log(`  ✅  Tarifa inicial: ${sinTarifa.rows.length} empleado(s)`);

  // Periodo activo para quien no tiene ninguno.
  const sinPeriodo = await db.execute(
    `SELECT e."id", e."tenantId", e."active", e."updatedAt",
            (SELECT MAX(a."createdAt") FROM "AuditLog" a
              WHERE a."module" = 'EMPLOYEES' AND a."action" = 'DEACTIVATE' AND a."entityId" = e."id") AS "deactivatedAt",
            (SELECT MAX(t."date") FROM "TimeEntry" t WHERE t."employeeId" = e."id") AS "lastEntry"
     FROM "Employee" e
     WHERE e."id" NOT IN (SELECT "employeeId" FROM "EmployeeActivePeriod")`
  );
  let inactivos = 0;
  const inserts = sinPeriodo.rows.map((e) => {
    let endDate = null;
    if (!Number(e.active)) {
      inactivos += 1;
      const candidates = [e.lastEntry ? String(e.lastEntry) : null, colombiaDate(e.deactivatedAt), colombiaDate(e.updatedAt)];
      endDate = candidates.find((d) => d) ?? HISTORY_START;
    }
    return {
      sql: `INSERT INTO "EmployeeActivePeriod" ("id", "tenantId", "employeeId", "startDate", "endDate") VALUES (?, ?, ?, ?, ?)`,
      args: [newId("per"), e.tenantId, e.id, HISTORY_START, endDate],
    };
  });
  if (inserts.length > 0) await db.batch(inserts, "write");
  console.log(`  ✅  Periodo activo: ${sinPeriodo.rows.length} empleado(s) (${inactivos} inactivo(s) con fecha de salida)`);

  // Verificación: todo empleado queda con historial.
  const faltan = await db.execute(
    `SELECT COUNT(*) AS n FROM "Employee"
     WHERE "id" NOT IN (SELECT "employeeId" FROM "EmployeeRate")
        OR "id" NOT IN (SELECT "employeeId" FROM "EmployeeActivePeriod")`
  );
  if (Number(faltan.rows[0].n) !== 0) throw new Error(`${faltan.rows[0].n} empleado(s) quedaron sin historial`);

  console.log("\n✅  Migración completada\n");
}

async function undo() {
  console.log("↩️   Rollback: historial del empleado");
  await db.batch([`DROP TABLE IF EXISTS "EmployeeRate"`, `DROP TABLE IF EXISTS "EmployeeActivePeriod"`], "write");
  console.log("✅  Tablas EmployeeRate y EmployeeActivePeriod eliminadas\n");
}

(rollback ? undo() : migrate())
  .catch((err) => {
    console.error(`\n❌  ${err.message}\n`);
    process.exit(1);
  })
  .finally(() => db.close());
