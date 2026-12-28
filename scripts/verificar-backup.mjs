/**
 * Simulacro de restauración (G15): restaura un backup YA DESCIFRADO en una base temporal de
 * este equipo, comprueba que está completo y sano, dice cuánto tardó y borra la copia.
 * No se conecta a ninguna base remota.
 *
 *   node scripts/verificar-backup.mjs backup-<cliente>-AAAA-MM-DD.sql
 *
 * Solo muestra nombres de tablas y conteos. Pasos completos: docs/operacion/BACKUP.md.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { carpetaTemporal, conCopia, problemas, restaurar } from "./lib/base-temporal.mjs";

async function verificar(archivo) {
  const sql = readFileSync(archivo, "utf8");
  // El volcado anota cuántas filas tenía cada tabla: es contra lo que se compara.
  const esperadas = [...sql.matchAll(/^-- Tabla: (\w+) \((\d+) filas\)$/gm)].map((m) => [m[1], Number(m[2])]);
  if (!esperadas.length) return { mal: ["el archivo no parece un volcado de scripts/db-dump.mjs"] };
  if (!/^COMMIT;$/m.test(sql.slice(-200))) return { mal: ["el archivo está incompleto: no llega al final del volcado"] };

  const { dir, borrar } = carpetaTemporal("nx-simulacro-");
  try {
    const copia = path.join(dir, "copia.db");
    await restaurar(archivo, copia);
    return await conCopia(copia, async (db) => {
      const mal = await problemas(db);
      let filas = 0;
      for (const [tabla, n] of esperadas) {
        const hay = Number((await db.execute(`SELECT COUNT(*) AS n FROM "${tabla}"`)).rows[0].n);
        filas += hay;
        if (hay !== n) mal.push(`${tabla}: se esperaban ${n} filas y hay ${hay}`);
      }
      return { mal, tablas: esperadas.length, filas };
    });
  } finally {
    borrar();
  }
}

const archivo = process.argv[2];
const inicio = performance.now();
try {
  if (!archivo) throw new Error("Uso: node scripts/verificar-backup.mjs <backup.sql>");
  const { mal, tablas, filas } = await verificar(archivo);
  if (mal.length) throw new Error(mal.join("\n"));
  console.log(`Archivo: ${path.basename(archivo)}`);
  console.log(`Tablas: ${tablas} · Filas: ${filas} · Integridad y referencias: bien`);
  console.log(`Duración: ${((performance.now() - inicio) / 1000).toFixed(1)} s`);
  console.log("Resultado: CORRECTO");
} catch (err) {
  console.error(`Resultado: FALLÓ\n${err.message}`);
  process.exitCode = 1;
}
