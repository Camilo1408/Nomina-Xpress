/**
 * Busca horas registradas dos veces: turnos del mismo empleado que se pisan. SOLO LEE.
 *
 * Hasta diciembre de 2026 se podían guardar (doble envío, edición, segundo tramo repetido) y
 * el reporte los pagaba completos. Las horas repetidas que muestra son una pista, no una
 * deuda: revisa cada caso antes de corregirlo en la pantalla de Horas.
 *
 * Uso (PowerShell):
 *   $env:TURSO_DATABASE_URL="libsql://..."
 *   $env:TURSO_AUTH_TOKEN="..."
 *   node scripts/buscar-horas-solapadas.mjs
 *   node scripts/buscar-horas-solapadas.mjs --desde 2026-10-01 --hasta 2026-12-31
 *
 * La salida trae nombres y horarios reales: no la pegues en un PR ni la subas al repositorio.
 */
import { createClient } from "@libsql/client";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const url = process.env.TURSO_DATABASE_URL;
if (!url) {
  console.error("Falta TURSO_DATABASE_URL");
  process.exit(1);
}
const from = arg("--desde", "0000-01-01");
const to = arg("--hasta", "9999-12-31");
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });

// Prisma guarda las fechas como texto ISO o como milisegundos, según la versión.
const ms = (v) => (v == null ? null : /^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v)));
const hora = (t) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit" }).format(t);

const { rows } = await db.execute({
  sql: `SELECT t.id, t.employeeId, t.date, t.checkIn, t.checkOut, t.checkIn2, t.checkOut2, e.name AS empleado, n.name AS cliente
        FROM TimeEntry t JOIN Employee e ON e.id = t.employeeId JOIN Tenant n ON n.id = t.tenantId
        WHERE t.date BETWEEN ? AND ? ORDER BY n.name, e.name, t.date`,
  args: [from, to],
});

const byEmployee = new Map();
for (const r of rows) {
  const dayEnd = Date.parse(`${r.date}T23:59:59.999-05:00`);
  const list = byEmployee.get(r.employeeId) ?? [];
  const add = (a, b, tramo) => a != null && list.push({ ...r, tramo, ini: a, fin: b ?? dayEnd, abierto: b == null });
  add(ms(r.checkIn), ms(r.checkOut), 1);
  add(ms(r.checkIn2), ms(r.checkOut2), 2);
  byEmployee.set(r.employeeId, list);
}

let casos = 0;
let horas = 0;
for (const list of byEmployee.values()) {
  list.sort((a, b) => a.ini - b.ini);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length && list[j].ini < list[i].fin; j++) {
      const [a, b] = [list[i], list[j]];
      // Un turno sin salida no se paga: se avisa, pero no suma horas repetidas.
      const repetidas = a.abierto || b.abierto ? 0 : (Math.min(a.fin, b.fin) - b.ini) / 3_600_000;
      casos++;
      horas += repetidas;
      const texto = (x) => `${x.date} ${hora(x.ini)}–${x.abierto ? "sin salida" : hora(x.fin)}`;
      console.log(`${a.cliente} | ${a.empleado} | ${texto(a)} con ${texto(b)} | ${repetidas.toFixed(2)} h repetidas`);
    }
  }
}
console.log(`\nRegistros revisados: ${rows.length}. Casos: ${casos}. Horas repetidas: ${horas.toFixed(2)}.`);
