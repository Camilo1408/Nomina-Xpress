/**
 * Corre UN script `prisma/turso-migrate-*.mjs` en la base de UN cliente (G8). Lo usa el
 * workflow `.github/workflows/migrate-db.yml`; también se puede correr en local.
 *
 * Siempre ensaya primero en una copia temporal de esa base: corre el script dos veces (debe
 * ser idempotente), revisa la integridad y dice qué cambió. Con MODO=aplicar, y solo si el
 * ensayo salió bien, lo corre en la base real y comprueba que quedó como el ensayo.
 *
 * Variables:
 *   DB_TARGETS  JSON [{ name, url, token }] (el mismo secret del backup)
 *   CLIENTE     un `name` de DB_TARGETS. No existe «todos»: cada base es una decisión.
 *   MIGRACION   nombre sin prefijo ni extensión, p. ej. porcentaje-propinas
 *   MODO        simular | aplicar
 *
 * El registro del workflow es público: solo se escriben nombres de tablas y conteos de lo
 * que cambia, nunca la dirección de la base ni datos.
 */
import { createClient } from "@libsql/client";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { carpetaTemporal, conCopia, esquema, problemas, restaurar, resumen } from "./lib/base-temporal.mjs";

// Los de propinas y bonos (2026-06) solo hablan con Turso por HTTP y ya están en todos los clientes.
const MIGRACIONES = ["concursos", "schedule-restday", "session-version", "login-throttle", "historial-empleado", "porcentaje-propinas", "bonos-vigencia"];
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { DB_TARGETS, CLIENTE, MIGRACION, MODO } = process.env;

class Aviso extends Error {}

function leerCliente() {
  let clientes;
  try {
    clientes = JSON.parse(DB_TARGETS || "");
  } catch {
    throw new Aviso("DB_TARGETS falta o no es un JSON válido");
  }
  if (!["simular", "aplicar"].includes(MODO)) throw new Aviso("MODO debe ser «simular» o «aplicar»");
  if (!MIGRACIONES.includes(MIGRACION)) throw new Aviso(`MIGRACION debe ser una de: ${MIGRACIONES.join(", ")}`);
  const cliente = clientes.find((c) => c.name === CLIENTE);
  if (!CLIENTE || !cliente?.url) throw new Aviso(`No hay un cliente «${CLIENTE ?? ""}» en DB_TARGETS`);
  return cliente;
}

/** Corre un script del repo. Su salida se oculta (puede nombrar la base) salvo que falle. */
function correr(script, args, env, ocultar) {
  const r = spawnSync(process.execPath, [path.join(raiz, script), ...args], { env: { ...process.env, DB_TARGETS: "", ...env }, encoding: "utf8" });
  if (r.status === 0) return;
  let salida = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  for (const secreto of ocultar.filter(Boolean)) salida = salida.replaceAll(secreto, "***");
  throw new Aviso(`Falló ${script}:\n${salida.trim()}`);
}

function describir(antes, despues) {
  const lineas = [];
  for (const [tabla, d] of Object.entries(despues)) {
    const a = antes[tabla];
    if (!a) {
      lineas.push(`tabla nueva: ${tabla} (${d.filas} filas)`);
      continue;
    }
    const nuevas = d.columnas.filter((c) => !a.columnas.includes(c));
    if (nuevas.length) lineas.push(`columnas nuevas en ${tabla}: ${nuevas.join(", ")}`);
  }
  return lineas;
}

async function main() {
  const { url, token } = leerCliente();
  const script = `prisma/turso-migrate-${MIGRACION}.mjs`;
  const secretos = [url, token];
  const { dir, borrar } = carpetaTemporal("nx-migracion-");
  let ensayado;
  try {
    console.log(`Ensayo de «${MIGRACION}» en una copia de «${CLIENTE}»`);
    const volcado = path.join(dir, "copia.sql");
    correr("scripts/db-dump.mjs", [volcado], { DUMP_URL: url, DUMP_TOKEN: token ?? "" }, secretos);
    const copia = path.join(dir, "copia.db");
    await restaurar(volcado, copia);
    const env = { TURSO_DATABASE_URL: `file:${copia.replaceAll("\\", "/")}`, TURSO_AUTH_TOKEN: "" };

    const antes = await conCopia(copia, (db) => resumen(db));
    correr(script, [], env, secretos);
    const despues = await conCopia(copia, (db) => resumen(db, antes));
    correr(script, [], env, secretos);
    const segunda = await conCopia(copia, (db) => resumen(db, antes));
    if (JSON.stringify(segunda) !== JSON.stringify(despues)) throw new Aviso("No es idempotente: la segunda corrida cambió la copia");
    const mal = await conCopia(copia, problemas);
    if (mal.length) throw new Aviso(`La copia quedó con problemas:\n${mal.join("\n")}`);

    const cambios = describir(antes, despues);
    console.log(cambios.length ? cambios.map((c) => `  + ${c}`).join("\n") : "  = sin cambios de esquema: ya estaba aplicada");
    const tocadas = Object.keys(antes).filter((t) => antes[t].huella !== despues[t]?.huella);
    console.log(tocadas.length ? `  ! Cambian datos que ya existían en: ${tocadas.join(", ")}` : "  Los datos que ya existían no cambian");
    ensayado = Object.fromEntries(Object.entries(despues).map(([t, d]) => [t, d.columnas]));
  } catch (err) {
    console.error(`El ensayo falló: no se tocó la base de «${CLIENTE}».`);
    throw err;
  } finally {
    borrar();
  }

  if (MODO === "simular") {
    console.log("Simulación terminada: la base real no se tocó.");
    return;
  }
  console.log(`Aplicando en la base de «${CLIENTE}»`);
  correr(script, [], { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: token ?? "" }, secretos);
  const db = createClient(token ? { url, authToken: token } : { url });
  const real = await esquema(db).finally(() => db.close());
  if (JSON.stringify(real) !== JSON.stringify(ensayado)) {
    throw new Aviso("Se aplicó, pero el esquema no quedó igual al del ensayo. Revísalo antes de desplegar el código.");
  }
  console.log("Aplicada: la base quedó igual que el ensayo.");
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Aviso ? err.message : err.stack}`);
  process.exitCode = 1;
});
