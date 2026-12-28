/**
 * Copia local y desechable de una base, a partir de un volcado de `db-dump.mjs`. La usan
 * `migrar-cliente.mjs` (ensayar una migración) y `verificar-backup.mjs` (simulacro de
 * restauración). Contiene datos personales: `borrar()` siempre, también si algo falla.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function carpetaTemporal(prefijo) {
  const dir = mkdtempSync(path.join(tmpdir(), prefijo));
  return { dir, borrar: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/** Restaura el volcado en `archivo`. */
export function restaurar(volcado, archivo) {
  return conCopia(archivo, (db) => db.exec(readFileSync(volcado, "utf8")));
}

/**
 * Abre la copia con el SQLite de Node y no con @libsql/client: este no suelta el archivo al
 * cerrar, y en Windows la copia (con datos personales) no se podía borrar.
 */
export async function conCopia(archivo, fn) {
  const db = new DatabaseSync(archivo);
  try {
    return await fn({ exec: (sql) => db.exec(sql), execute: async (sql) => ({ rows: db.prepare(sql).all() }) });
  } finally {
    db.close();
  }
}

const filas = async (db, sql) => (await db.execute(sql)).rows;

/** Problemas de integridad del archivo y de las llaves foráneas; lista vacía = todo bien. */
export async function problemas(db) {
  const integridad = (await filas(db, "PRAGMA integrity_check")).map((r) => String(r.integrity_check)).filter((r) => r !== "ok");
  const llaves = new Map();
  for (const r of await filas(db, "PRAGMA foreign_key_check")) llaves.set(`${r.table} → ${r.parent}`, (llaves.get(`${r.table} → ${r.parent}`) ?? 0) + 1);
  return [...integridad, ...[...llaves].map(([k, n]) => `${n} fila(s) con una referencia rota: ${k}`)];
}

/**
 * Columnas, número de filas y huella de los datos de cada tabla. Con `columnas` (el resumen de
 * antes) la huella usa solo las columnas que ya existían: así se ve si cambió algún dato viejo.
 */
export async function resumen(db, antes = {}) {
  const out = {};
  const tablas = await filas(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' ORDER BY name");
  for (const { name } of tablas) {
    const columnas = (await filas(db, `PRAGMA table_info("${name}")`)).map((c) => String(c.name));
    const comparar = antes[name]?.columnas.filter((c) => columnas.includes(c)) ?? columnas;
    const datos = await filas(db, `SELECT ${comparar.map((c) => `"${c}"`).join(", ")} FROM "${name}"`);
    const lineas = datos.map((r) => JSON.stringify(comparar.map((c) => r[c]))).sort();
    out[name] = { columnas, filas: datos.length, huella: createHash("sha256").update(lineas.join("\n")).digest("hex") };
  }
  return out;
}

/** Columnas de cada tabla, sin leer datos. */
export async function esquema(db) {
  const out = {};
  for (const { name } of await filas(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' ORDER BY name")) {
    out[name] = (await filas(db, `PRAGMA table_info("${name}")`)).map((c) => String(c.name));
  }
  return out;
}
