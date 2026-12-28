// Tests del guardado de backups. Corre con: node scripts/test-backup-storage.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expired } from "./backup-retention.mjs";

// ── Retención ────────────────────────────────────────────────────────────────
const now = new Date("2027-06-15T08:00:00Z");
const day = (n) => `diario/${new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10)}`;
const daily = Array.from({ length: 500 }, (_, n) => day(n));
const gone = new Set(expired(daily, now));
for (let n = 0; n <= 90; n++) assert.ok(!gone.has(day(n)), `borra ${day(n)}, que tiene ${n} días`);
assert.ok(gone.has("diario/2027-02-02") && !gone.has("diario/2027-02-01"), "la primera del mes se conserva");
assert.ok(!gone.has("diario/2026-07-01") && gone.has("diario/2026-05-01"), "las mensuales duran 12 meses");
assert.deepEqual(expired(["main", "antes-de-migrar/demo-1", "diario/x", "manual/2020-01-01", day(0)], now), []);
assert.deepEqual(expired([day(300), day(299), day(200)], now), [], "sin copias recientes no borra nada");

// ── Guardado contra un repositorio git local ─────────────────────────────────
const tmp = mkdtempSync(path.join(tmpdir(), "backups-"));
try {
  const posix = (p) => p.replaceAll("\\", "/");
  const remote = posix(path.join(tmp, "remoto.git"));
  const dir = path.join(tmp, "copias");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const run = (...args) =>
    spawnSync("bash", ["scripts/store-backup.sh", ...args], { encoding: "utf8", env: { ...process.env, BACKUP_REMOTE: remote } });
  const branches = () =>
    execFileSync("git", ["ls-remote", "--heads", remote], { encoding: "utf8" })
      .split("\n").filter(Boolean).map((l) => l.split("refs/heads/")[1]);
  const today = new Date().toISOString().slice(0, 10);

  assert.equal(run("guardar", posix(dir), "diario/x").status, 1, "una carpeta vacía es un error");
  for (const content of ["uno", "dos"]) {
    writeFileSync(path.join(dir, "a.sql.gpg"), content);
    const r = run("guardar", posix(dir), `diario/${today}`);
    assert.equal(r.status, 0, r.stderr);
  }
  const saved = execFileSync("git", ["-C", remote, "show", `refs/heads/diario/${today}:a.sql.gpg`], { encoding: "utf8" });
  assert.equal(saved, "dos", "repetir el día reemplaza la copia");

  writeFileSync(path.join(dir, "b.sql"), "sin cifrar");
  assert.equal(run("guardar", posix(dir), "diario/2020-01-02").status, 1, "un archivo sin cifrar no sale");
  rmSync(path.join(dir, "b.sql"));

  assert.equal(run("guardar", posix(dir), "diario/2020-01-03").status, 0);
  assert.deepEqual(branches().sort(), ["diario/2020-01-03", `diario/${today}`]);
  const cleanup = run("depurar");
  assert.equal(cleanup.status, 0, cleanup.stderr);
  assert.deepEqual(branches(), [`diario/${today}`]);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}

// ── Respaldo de un cliente: sale cifrado, se restaura y no deja el .sql en claro ─────
const work = mkdtempSync(path.join(tmpdir(), "respaldo-"));
try {
  const posix = (p) => p.replaceAll("\\", "/");
  const base = path.join(work, "base.db");
  const db = new DatabaseSync(base);
  db.exec("CREATE TABLE Prueba (id INTEGER PRIMARY KEY, nombre TEXT); INSERT INTO Prueba VALUES (1, 'uno'), (2, 'dos');");
  db.close();
  const sql = posix(path.join(work, "copias", "a.sql"));
  const frase = "frase-de-prueba";
  const back = (cliente, env = {}) =>
    spawnSync("bash", ["scripts/respaldar-cliente.sh", cliente, sql], {
      encoding: "utf8",
      env: { ...process.env, PASSPHRASE: frase, DB_TARGETS: JSON.stringify([{ name: "prueba", url: `file:${posix(base)}`, token: "" }]), ...env },
    });

  assert.equal(back("otro").status, 1, "un cliente desconocido es un error");
  assert.notEqual(back("prueba", { PASSPHRASE: "" }).status, 0, "sin frase no hay respaldo");
  assert.ok(!existsSync(`${sql}.gpg`));

  const r = back("prueba");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/filas/i.test(r.stdout + r.stderr), "el registro público no muestra conteos");
  assert.ok(!existsSync(sql), "no queda el volcado sin cifrar");
  const plain = execFileSync("gpg", ["--batch", "--quiet", "--pinentry-mode", "loopback", "--passphrase", frase, "--decrypt", `${sql}.gpg`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(plain, /INSERT INTO "Prueba" .*'dos'/);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

// ── El respaldo se guarda antes de migrar ─────────────────────────────────────
const migrate = readFileSync(".github/workflows/migrate-db.yml", "utf8");
const saveAt = migrate.indexOf("store-backup.sh guardar");
assert.ok(saveAt > 0 && saveAt < migrate.indexOf("MODO: aplicar"), "migrate-db.yml debe guardar el respaldo antes de aplicar");

// ── Ningún workflow con acceso a las bases publica archivos ──────────────────
for (const f of readdirSync(".github/workflows")) {
  const yml = readFileSync(`.github/workflows/${f}`, "utf8");
  if (yml.includes("DB_TARGETS")) assert.ok(!yml.includes("actions/upload-artifact"), `${f} publicaría copias en un repositorio público`);
}
console.log("OK: test-backup-storage");
