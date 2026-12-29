// RN-19 / H1: lo que auth.ts le entrega a NextAuth, contra una SQLite real. Es el punto por
// donde pasa cada petición: si `jwt` no anula el token, un usuario desactivado sigue dentro.

import { resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

interface Config {
  session: { strategy: string; maxAge: number };
  cookies?: { sessionToken: { name: string; options: Record<string, unknown> } };
  providers: Array<{ authorize: (c: unknown, r: Request) => Promise<unknown> }>;
  events: { signOut: (m: unknown) => Promise<void> };
  callbacks: {
    jwt: (p: { token: Record<string, unknown>; user?: unknown }) => Promise<Record<string, unknown> | null>;
    session: (p: { session: { user: Record<string, unknown> }; token: Record<string, unknown> }) => { user: Record<string, unknown> };
  };
}
// next-auth no carga fuera de Next: se guarda la configuración que recibe para probarla.
const visto = vi.hoisted(() => ({ config: null as unknown }));
vi.mock("next-auth", () => ({
  default: (c: Config) => { visto.config = c; return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }; },
  CredentialsSignin: class extends Error { code = "credentials"; },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import "@/lib/auth";

const cfg = () => visto.config as Config;

let a: SeededTenant;
beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const tokenDe = (who: keyof SeededTenant["users"], over: Record<string, unknown> = {}) => {
  const u = a.users[who];
  return { id: u.id, tenantId: a.tenantId, role: u.role, employeeId: u.employeeId, name: u.username, sv: 0, ...over };
};
const renovar = (token: Record<string, unknown>) => cfg().callbacks.jwt({ token });

describe("Token de sesión (RN-19)", () => {
  it("[CP-14] al entrar guarda usuario, rol, restaurante y versión de sesión", async () => {
    const u = a.users.empleado;
    const token = await cfg().callbacks.jwt({
      token: {},
      user: { id: u.id, role: u.role, tenantId: a.tenantId, employeeId: a.ana.id, sessionVersion: 0 },
    });
    expect(token).toMatchObject({ id: u.id, role: "EMPLOYEE", tenantId: a.tenantId, employeeId: a.ana.id, sv: 0, inventoryAccess: false });
  });

  it("un cambio de rol se ve en la siguiente petición, sin volver a entrar", async () => {
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { role: "SUPERADMIN" } });
    expect(await renovar(tokenDe("admin"))).toMatchObject({ role: "SUPERADMIN" });
  });

  it("[NEG] desactivado, revocado, eliminado o con otro restaurante en el token ⇒ sesión anulada", async () => {
    const otro = await seedTenant("b");
    expect(await renovar(tokenDe("admin", { tenantId: otro.tenantId }))).toBeNull();
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { active: false } });
    expect(await renovar(tokenDe("admin"))).toBeNull();
    await prisma.user.update({ where: { id: a.users.superadmin.id }, data: { sessionVersion: 1 } });
    expect(await renovar(tokenDe("superadmin"))).toBeNull();
    expect(await renovar(tokenDe("empleado", { id: "no-existe" }))).toBeNull();
  });

  it("la sesión que leen las páginas sale del token", async () => {
    const token = (await renovar(tokenDe("admin")))!;
    const { user } = cfg().callbacks.session({ session: { user: {} }, token });
    expect(user).toMatchObject({ id: a.users.admin.id, role: "ADMIN", tenantId: a.tenantId, inventoryAccess: true });
    expect(user.inventoryPermissions).toContain("inventory:view");
  });

  it("dura 12 horas o menos", () => {
    expect(cfg().session.strategy).toBe("jwt");
    expect(cfg().session.maxAge).toBeLessThanOrEqual(12 * 3600);
  });
});

describe("Entrar y salir", () => {
  it("entra con la clave correcta y no con otra", async () => {
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { passwordHash: await bcrypt.hash("clave-de-prueba", 4) } });
    const entrar = (password: string) =>
      cfg().providers[0].authorize({ username: "admin-a", password }, new Request("http://localhost", { headers: { "x-forwarded-for": "10.0.0.1" } }));
    expect(await entrar("clave-de-prueba")).toMatchObject({ id: a.users.admin.id, tenantId: a.tenantId });
    expect(await entrar("otra-clave")).toBeNull();
  });

  it("salir queda en la auditoría del restaurante; sin token no escribe nada", async () => {
    await cfg().events.signOut({ token: tokenDe("admin") });
    await cfg().events.signOut({ token: null });
    await cfg().events.signOut({ session: {} });
    const filas = await prisma.auditLog.findMany();
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ tenantId: a.tenantId, userId: a.users.admin.id, action: "LOGOUT" });
  });
});

describe("Cookie compartida con Inventory", () => {
  it("solo existe con dominio configurado, y es segura", async () => {
    expect(cfg().cookies).toBeUndefined();
    vi.resetModules();
    vi.stubEnv("AUTH_COOKIE_DOMAIN", " .ejemplo.test ");
    await import("@/lib/auth");
    vi.unstubAllEnvs();
    expect(cfg().cookies!.sessionToken).toEqual({
      name: "__Secure-nx.session-token",
      options: { httpOnly: true, sameSite: "lax", path: "/", secure: true, domain: ".ejemplo.test" },
    });
  });
});
