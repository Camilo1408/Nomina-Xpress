/**
 * Qué copias diarias ya vencieron. Lee ramas por stdin (una por línea) e imprime las que sobran.
 *   - Se conservan 90 días de copias diarias.
 *   - De cada mes se conserva la primera durante 12 meses.
 *   - Solo juzga ramas `diario/AAAA-MM-DD`; cualquier otra se deja quieta.
 *   - Si no hay ninguna copia de los últimos 7 días, no borra nada: algo está fallando.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DAY = 86_400_000;

export function expired(branches, now = new Date()) {
  const copies = branches
    .map((name) => ({ name, date: /^diario\/(\d{4}-\d{2}-\d{2})$/.exec(name)?.[1] }))
    .filter((c) => c.date && !Number.isNaN(Date.parse(c.date)))
    .sort((a, b) => a.date.localeCompare(b.date));
  const age = (c) => Math.floor((now.getTime() - Date.parse(c.date)) / DAY);
  if (!copies.some((c) => age(c) <= 7)) return [];

  const months = new Set();
  return copies.filter((c) => {
    const month = c.date.slice(0, 7);
    const first = !months.has(month);
    months.add(month);
    return age(c) > (first ? 366 : 90);
  }).map((c) => c.name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = expired(readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean));
  if (out.length > 0) console.log(out.join("\n"));
}
