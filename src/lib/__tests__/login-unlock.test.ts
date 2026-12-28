// CP-45: desbloqueo del inicio de sesión por un PROPRIETARY/SUPERADMIN y al
// restablecer la contraseña.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { loginThrottle: { findMany: vi.fn(), deleteMany: vi.fn() } },
}));

import { prisma } from "@/lib/db";
import { unlockLogin, lockedUsernames, clearLoginLock } from "@/lib/login-throttle";

const findMany = prisma.loginThrottle.findMany as ReturnType<typeof vi.fn>;
const deleteMany = prisma.loginThrottle.deleteMany as ReturnType<typeof vi.fn>;

const NOW = new Date("2026-11-06T12:00:00Z");
const LATER = new Date("2026-11-06T12:10:00Z");

type Row = { key: string; lockedUntil: Date | null };
let rows: Row[];

beforeEach(() => {
  vi.clearAllMocks();
  rows = [
    { key: "u:maria", lockedUntil: LATER },
    { key: "u:maria|ip:1.1.1.1", lockedUntil: LATER },
    { key: "u:maria|ip:2.2.2.2", lockedUntil: null },
    // "maria_x" empieza igual que "maria" en un LIKE con comodines: no debe tocarse.
    { key: "u:maria_x|ip:1.1.1.1", lockedUntil: LATER },
    { key: "u:mariaxip", lockedUntil: null },
    { key: "u:pedro|ip:3.3.3.3", lockedUntil: new Date("2026-11-06T11:00:00Z") },
    // Bloqueo de la IP entera: maria y maria_x fallaron desde ella.
    { key: "ip:1.1.1.1", lockedUntil: LATER },
    { key: "ip:9.9.9.9", lockedUntil: LATER },
  ];
  findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if ("OR" in where) {
      const [{ lockedUntil }] = where.OR as [{ lockedUntil: { gt: Date } }];
      return rows.filter((r) => (r.lockedUntil && r.lockedUntil > lockedUntil.gt) || r.key.includes("|ip:"));
    }
    if ("in" in (where.key as object)) {
      const keys = (where.key as { in: string[] }).in;
      return rows.filter((r) => keys.includes(r.key));
    }
    // Simula un LIKE de SQLite sin escapar: "_" vale por cualquier carácter.
    const prefix = (where.key as { startsWith: string }).startsWith;
    const re = new RegExp("^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/_/g, "."));
    return rows.filter((r) => re.test(r.key));
  });
  deleteMany.mockImplementation(async ({ where }: { where: { key: { in: string[] } } }) => {
    const before = rows.length;
    rows = rows.filter((r) => !where.key.in.includes(r.key));
    return { count: before - rows.length };
  });
});

describe("[CP-45] unlockLogin", () => {
  it("borra el contador del usuario y desbloquea las IP desde las que falló, y nada más", async () => {
    expect(await unlockLogin("Maria")).toEqual({ cleared: 4, ips: ["1.1.1.1"] });
    expect(rows.map((r) => r.key)).toEqual([
      "u:maria_x|ip:1.1.1.1",
      "u:mariaxip",
      "u:pedro|ip:3.3.3.3",
      "ip:9.9.9.9",
    ]);
  });

  it("[NEG] una IP desconocida («?») no se confunde con una IP", async () => {
    rows = [{ key: "u:maria|ip:?", lockedUntil: LATER }, { key: "ip:1.1.1.1", lockedUntil: LATER }];
    expect(await unlockLogin("maria")).toEqual({ cleared: 1, ips: [] });
    expect(rows.map((r) => r.key)).toEqual(["ip:1.1.1.1"]);
  });

  it("[NEG] un usuario sin contadores no borra nada", async () => {
    expect(await unlockLogin("nadie")).toEqual({ cleared: 0, ips: [] });
    expect(deleteMany).not.toHaveBeenCalled();
  });
});

describe("[CP-45] lockedUsernames", () => {
  it("devuelve los usuarios con un bloqueo vigente, por usuario o por usuario+IP", async () => {
    const set = await lockedUsernames(NOW);
    expect([...set].sort()).toEqual(["maria", "maria_x"]);
  });

  it("incluye a quien falló desde una IP bloqueada, aunque su usuario no lo esté", async () => {
    rows = [
      { key: "u:ana|ip:1.1.1.1", lockedUntil: null },
      { key: "u:luis|ip:2.2.2.2", lockedUntil: null },
      { key: "ip:1.1.1.1", lockedUntil: LATER },
      { key: "ip:2.2.2.2", lockedUntil: new Date("2026-11-06T11:00:00Z") },
    ];
    expect([...(await lockedUsernames(NOW))]).toEqual(["ana"]);
  });
});

describe("[CP-45] clearLoginLock", () => {
  it("cambiar la contraseña borra los contadores del usuario, pero no desbloquea la IP", async () => {
    // Si lo hiciera, quien tenga una cuenta propia reiniciaría el límite por IP a voluntad.
    await clearLoginLock("maria");
    expect(rows.map((r) => r.key)).toEqual([
      "u:maria_x|ip:1.1.1.1", "u:mariaxip", "u:pedro|ip:3.3.3.3", "ip:1.1.1.1", "ip:9.9.9.9",
    ]);
  });

  it("desbloquea sin lanzar aunque la tabla no exista", async () => {
    findMany.mockRejectedValueOnce(new Error("no such table: LoginThrottle"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(clearLoginLock("maria")).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
