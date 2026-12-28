// CP-45: escribir la contraseña actual para cambiarla tiene el mismo límite de intentos que
// iniciar sesión. Sin él, quien encuentre una sesión abierta puede probar claves sin freno.

import { jsonRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("next-auth", () => ({ CredentialsSignin: class extends Error {} }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { authorizeCredentials, LoginLockedError } from "@/lib/login";
import { PUT as cambiarClavePortal } from "../route";
import { PUT as cambiarPerfil } from "../../../admin/profile/route";

const ACTUAL = "clave-actual-123";
const NUEVA = "clave-nueva-456";
const MALA = "zz-adivinada-789";
let a: SeededTenant;

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  await prisma.user.updateMany({ data: { passwordHash: await bcrypt.hash(ACTUAL, 4) } });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await prisma.$disconnect();
});

const desde = (ip: string, body?: unknown) => {
  const req = jsonRequest("PUT", body);
  req.headers.set("x-forwarded-for", ip);
  return req;
};

const casos = [
  {
    nombre: "portal del empleado",
    quien: "empleado" as const,
    probar: (clave: string, ip = "1.1.1.1") =>
      cambiarClavePortal(desde(ip, { currentPassword: clave, newPassword: NUEVA })),
  },
  {
    nombre: "perfil de administración",
    quien: "admin" as const,
    probar: (clave: string, ip = "1.1.1.1") =>
      cambiarPerfil(desde(ip, { currentPassword: clave, password: NUEVA })),
  },
];

describe.each(casos)("[CP-45] Contraseña actual en $nombre", ({ quien, probar }) => {
  const usuario = () => prisma.user.findUniqueOrThrow({ where: { id: a.users[quien].id } });
  const fallar = async (veces: number, ip?: string) => {
    const estados: number[] = [];
    for (let i = 0; i < veces; i++) estados.push((await probar(MALA, ip)).status);
    return estados;
  };
  beforeEach(() => {
    session = a.sessionOf(quien);
  });

  it("al quinto fallo bloquea, y ya bloqueado no sirve ni la contraseña correcta", async () => {
    expect(await fallar(5)).toEqual([401, 401, 401, 401, 429]);
    const antes = await usuario();
    const res = await probar(ACTUAL);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/Demasiados intentos fallidos/);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await usuario()).toEqual(antes);
  });

  it("comparte el contador con el inicio de sesión: no se ganan intentos alternando", async () => {
    const { username } = await usuario();
    await fallar(4);
    await expect(authorizeCredentials({ username, password: MALA }, desde("1.1.1.1"))).rejects.toThrow(LoginLockedError);
    expect((await probar(ACTUAL)).status).toBe(429);
  });

  it("un acierto antes del límite cambia la clave y pone el contador en cero", async () => {
    await fallar(4);
    expect((await probar(ACTUAL)).status).toBe(200);
    expect(await bcrypt.compare(NUEVA, (await usuario()).passwordHash)).toBe(true);
    expect(await prisma.loginThrottle.count({ where: { key: { startsWith: "u:" } } })).toBe(0);
  });

  it("cada fallo queda en la auditoría como fallido, sin la clave escrita", async () => {
    await fallar(5);
    const filas = await prisma.auditLog.findMany({ where: { result: "FAILURE" }, orderBy: { createdAt: "asc" } });
    expect(filas).toHaveLength(5);
    expect(filas[4]).toMatchObject({ module: "PROFILE", userId: a.users[quien].id, tenantId: a.tenantId });
    expect(filas[4].description).toMatch(/bloqueado 15 min/i);
    expect(JSON.stringify(filas)).not.toContain(MALA);
  });

  it("si la tabla del límite falla, se puede cambiar la clave igual", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const roto = vi.spyOn(prisma.loginThrottle, "findUnique").mockRejectedValue(new Error("no such table"));
    try {
      expect((await probar(MALA)).status).toBe(401);
      expect((await probar(ACTUAL)).status).toBe(200);
    } finally {
      roto.mockRestore();
    }
  });
});
