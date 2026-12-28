import { prisma } from "@/lib/db";

/**
 * Límite de intentos de inicio de sesión (CP-45, hallazgo H3 del Plan de Calidad).
 *
 * Tres contadores por intento fallido:
 *   - usuario + IP: 5 fallos en 15 min bloquean a ese usuario desde esa IP;
 *   - solo usuario: 20 fallos en 15 min, desde cualquier IP, lo bloquean en todas;
 *   - solo IP: 15 fallos en 15 min, contra cualquier usuario, bloquean esa IP para
 *     todos (frena a quien prueba pocas claves en muchas cuentas). Es más alto que el
 *     de usuario+IP porque el personal de un restaurante suele salir a internet por
 *     una misma IP.
 * El bloqueo es progresivo (15, 30 y 60 min como tope), se levanta solo y un
 * inicio de sesión correcto borra los contadores del usuario, no el de la IP: si lo
 * borrara, quien tenga una cuenta propia lo reiniciaría entrando con ella entre
 * ronda y ronda. Tras 24 h sin fallos se olvida.
 *
 * Los contadores viven en la base (tabla LoginThrottle) porque en Vercel cada
 * request puede caer en una instancia distinta: un contador en memoria no sirve.
 * Los usuarios inexistentes cuentan igual que los reales, para que el bloqueo no
 * revele qué usuarios existen.
 */
export const THROTTLE = {
  userIpLimit: 5,
  userLimit: 20,
  ipLimit: 15,
  windowMs: 15 * 60_000,
  baseLockMs: 15 * 60_000,
  maxLockMs: 60 * 60_000,
  staleMs: 24 * 60 * 60_000,
} as const;

export type ThrottleRecord = {
  failures: number;
  windowStart: Date;
  lockedUntil: Date | null;
  lockCount: number;
  lastFailureAt: Date;
};

export interface ThrottleStore {
  get(key: string): Promise<ThrottleRecord | null>;
  set(key: string, rec: ThrottleRecord): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** Borra los registros cuyo último fallo es anterior a `before`. */
  purgeStale(before: Date): Promise<void>;
}

/** `ip` es null cuando no se conoce la IP: no hay a quién bloquear por IP. */
export type ThrottleKeys = { userIp: string; user: string; ip: string | null };

const MAX_USERNAME_IN_KEY = 100;

export function throttleKeys(username: string, ip: string | null): ThrottleKeys {
  const u = username.trim().toLowerCase().slice(0, MAX_USERNAME_IN_KEY);
  const cleanIp = ip?.trim() || null;
  return {
    userIp: `u:${u}|ip:${cleanIp ?? "?"}`,
    user: `u:${u}`,
    ip: cleanIp ? `ip:${cleanIp}` : null,
  };
}

/** Duración del bloqueo número `lockCount` (1 = primero): 15, 30, 60 min, tope 60. */
export function lockDurationMs(lockCount: number): number {
  const ms = THROTTLE.baseLockMs * 2 ** Math.max(0, lockCount - 1);
  return Math.min(ms, THROTTLE.maxLockMs);
}

/** Milisegundos que le quedan al bloqueo (0 = no está bloqueado). */
export function lockRemainingMs(rec: ThrottleRecord | null, now: Date): number {
  if (!rec?.lockedUntil) return 0;
  return Math.max(0, rec.lockedUntil.getTime() - now.getTime());
}

/** Registra un fallo y, si llega al límite, abre un bloqueo. Función pura. */
export function applyFailure(rec: ThrottleRecord | null, now: Date, limit: number): ThrottleRecord {
  const fresh: ThrottleRecord = {
    failures: 0, windowStart: now, lockedUntil: null, lockCount: 0, lastFailureAt: now,
  };
  let r: ThrottleRecord;
  if (!rec || now.getTime() - rec.lastFailureAt.getTime() >= THROTTLE.staleMs) {
    r = fresh;
  } else if (now.getTime() - rec.windowStart.getTime() >= THROTTLE.windowMs) {
    // Ventana vencida: los fallos empiezan de cero, el historial de bloqueos se conserva.
    r = { ...rec, failures: 0, windowStart: now, lockedUntil: null };
  } else {
    r = { ...rec };
  }
  r.failures += 1;
  r.lastFailureAt = now;
  if (r.failures >= limit) {
    r.lockCount += 1;
    r.lockedUntil = new Date(now.getTime() + lockDurationMs(r.lockCount));
    r.failures = 0;
    r.windowStart = now;
  }
  return r;
}

const getOrNull = (store: ThrottleStore, key: string | null) =>
  key ? store.get(key) : Promise.resolve(null);

/** Milisegundos de bloqueo que le quedan a esta combinación (el mayor de los tres). */
export async function checkLock(store: ThrottleStore, keys: ThrottleKeys, now: Date): Promise<number> {
  const [userIp, user, ip] = await Promise.all([
    store.get(keys.userIp),
    store.get(keys.user),
    getOrNull(store, keys.ip),
  ]);
  return Math.max(lockRemainingMs(userIp, now), lockRemainingMs(user, now), lockRemainingMs(ip, now));
}

/**
 * Cuenta un fallo en los tres contadores (dos si no se conoce la IP). `lockedMs` > 0 si este fallo abrió un
 * bloqueo. Las escrituras no son atómicas: dos intentos simultáneos pueden contar
 * como uno, lo que a lo sumo deja pasar un par de intentos más. Es aceptable.
 */
export async function registerFailure(
  store: ThrottleStore,
  keys: ThrottleKeys,
  now: Date,
): Promise<{ lockedMs: number }> {
  await store.purgeStale(new Date(now.getTime() - THROTTLE.staleMs));
  const [prevUserIp, prevUser, prevIp] = await Promise.all([
    store.get(keys.userIp),
    store.get(keys.user),
    getOrNull(store, keys.ip),
  ]);
  const userIp = applyFailure(prevUserIp, now, THROTTLE.userIpLimit);
  const user = applyFailure(prevUser, now, THROTTLE.userLimit);
  const ip = keys.ip ? applyFailure(prevIp, now, THROTTLE.ipLimit) : null;
  await Promise.all([
    store.set(keys.userIp, userIp),
    store.set(keys.user, user),
    keys.ip && ip ? store.set(keys.ip, ip) : Promise.resolve(),
  ]);
  // applyFailure solo escribe un `lockedUntil` nuevo cuando abre un bloqueo.
  const opened = (prev: ThrottleRecord | null, next: ThrottleRecord) =>
    next.lockedUntil !== null && next.lockedUntil.getTime() !== prev?.lockedUntil?.getTime();
  const lockedMs = Math.max(
    opened(prevUserIp, userIp) ? lockRemainingMs(userIp, now) : 0,
    opened(prevUser, user) ? lockRemainingMs(user, now) : 0,
    ip && opened(prevIp, ip) ? lockRemainingMs(ip, now) : 0,
  );
  return { lockedMs };
}

/** Tras un inicio de sesión correcto. El contador de la IP se conserva a propósito. */
export async function clearThrottle(store: ThrottleStore, keys: ThrottleKeys): Promise<void> {
  await store.remove([keys.userIp, keys.user]);
}

/**
 * Si la tabla de intentos falla (p. ej. la migración aún no corrió en esa base),
 * la operación sigue sin límite: dejar a todos fuera es peor. Queda en el log.
 */
export async function failOpen<T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.error(`[login-throttle] ${label}: sin límite de intentos para este request`, err);
    return fallback;
  }
}

/** Almacén real: tabla LoginThrottle (ver prisma/turso-migrate-login-throttle.mjs). */
export const prismaThrottleStore: ThrottleStore = {
  async get(key) {
    const row = await prisma.loginThrottle.findUnique({ where: { key } });
    if (!row) return null;
    return {
      failures: row.failures,
      windowStart: row.windowStart,
      lockedUntil: row.lockedUntil,
      lockCount: row.lockCount,
      lastFailureAt: row.lastFailureAt,
    };
  },
  async set(key, rec) {
    await prisma.loginThrottle.upsert({ where: { key }, create: { key, ...rec }, update: rec });
  },
  async remove(keys) {
    await prisma.loginThrottle.deleteMany({ where: { key: { in: keys } } });
  },
  async purgeStale(before) {
    await prisma.loginThrottle.deleteMany({ where: { lastFailureAt: { lt: before } } });
  },
};

// ── Desbloqueo (PROPRIETARY/SUPERADMIN o al restablecer la contraseña) ─────────

/** Claves de contador de un usuario: la suya y las de cada IP desde la que falló. */
async function userThrottleKeys(username: string): Promise<string[]> {
  const { user } = throttleKeys(username, null);
  // `startsWith` va a un LIKE: "_" o "%" en el usuario actúan como comodines, así
  // que el filtro exacto se hace aquí para no tocar los contadores de otro usuario.
  const rows = await prisma.loginThrottle.findMany({
    where: { key: { startsWith: user } },
    select: { key: true },
  });
  return rows.map((r) => r.key).filter((k) => k === user || k.startsWith(`${user}|ip:`));
}

/** IP de una clave usuario+IP, o null (clave de otro tipo o IP desconocida). */
function ipOfKey(key: string): string | null {
  const ip = key.startsWith("u:") ? key.split("|ip:")[1] : undefined;
  return ip && ip !== "?" ? ip : null;
}

/**
 * Desbloqueo que pide un PROPRIETARY/SUPERADMIN: borra los contadores del usuario y los de
 * las IP desde las que falló. Sin lo segundo, el usuario seguiría sin poder entrar si su red
 * quedó bloqueada para todos.
 */
export async function unlockLogin(username: string): Promise<{ cleared: number; ips: string[] }> {
  const keys = await userThrottleKeys(username);
  if (keys.length === 0) return { cleared: 0, ips: [] };
  const candidates = [...new Set(keys.map(ipOfKey).filter((ip) => ip !== null))];
  const ipRows = await prisma.loginThrottle.findMany({
    where: { key: { in: candidates.map((ip) => `ip:${ip}`) } },
    select: { key: true },
  });
  const ipKeys = ipRows.map((r) => r.key);
  const { count } = await prisma.loginThrottle.deleteMany({ where: { key: { in: [...keys, ...ipKeys] } } });
  return { cleared: count, ips: ipKeys.map((k) => k.slice(3)) };
}

/**
 * Tras cambiar una contraseña: borra solo los contadores del usuario, no los de la IP (si lo
 * hiciera, quien tenga una cuenta propia reiniciaría el límite por IP cambiando su clave).
 * Nunca lanza: un fallo de esta tabla no debe impedir el cambio.
 */
export async function clearLoginLock(username: string): Promise<void> {
  try {
    const keys = await userThrottleKeys(username);
    if (keys.length > 0) await prisma.loginThrottle.deleteMany({ where: { key: { in: keys } } });
  } catch (err) {
    console.error("[login-throttle] no se pudieron borrar los contadores de", username, err);
  }
}

/**
 * Usuarios (en minúsculas) con un bloqueo vigente: el suyo, el suyo desde una IP, o el de
 * una IP desde la que fallaron en las últimas 24 h.
 */
export async function lockedUsernames(now: Date = new Date()): Promise<Set<string>> {
  const rows = await prisma.loginThrottle.findMany({
    where: { OR: [{ lockedUntil: { gt: now } }, { key: { contains: "|ip:" } }] },
    select: { key: true, lockedUntil: true },
  });
  const isLocked = (r: { lockedUntil: Date | null }) => r.lockedUntil !== null && r.lockedUntil > now;
  const lockedIps = new Set(rows.filter((r) => r.key.startsWith("ip:") && isLocked(r)).map((r) => r.key.slice(3)));
  return new Set(
    rows
      .filter((r) => r.key.startsWith("u:") && (isLocked(r) || lockedIps.has(ipOfKey(r.key) ?? "")))
      .map((r) => r.key.slice(2).split("|ip:")[0]),
  );
}

/** ¿Este usuario aparece en el conjunto que devuelve `lockedUsernames`? */
export function isUsernameLocked(locked: Set<string>, username: string): boolean {
  return locked.has(throttleKeys(username, null).user.slice(2));
}
