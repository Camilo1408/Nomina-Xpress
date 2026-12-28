// Desbloqueo contra una SQLite real: una red bloqueada por varios usuarios vuelve a entrar.

import { jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { checkLock, lockedUsernames, prismaThrottleStore, registerFailure, throttleKeys } from "@/lib/login-throttle";
import { POST } from "@/app/api/admin/users/[id]/unlock/route";

let a: SeededTenant;
const IP = "200.1.2.3";
const bloqueo = (usuario: string, ip = IP) => checkLock(prismaThrottleStore, throttleKeys(usuario, ip), new Date());

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  session = a.sessionOf("proprietario");
});
afterAll(async () => {
  await prisma.$disconnect();
});

it("[CP-45] desbloquear a un usuario libera también la IP que quedó bloqueada", async () => {
  // Cuatro personas fallan 4 veces cada una desde la misma red: nadie llega a su límite (5),
  // pero la IP pasa del suyo (15) y no entra ninguna.
  const usuarios = ["empleado", "admin", "superadmin", "proprietario"].map((r) => a.users[r as "empleado"].username);
  for (const u of usuarios) {
    for (let i = 0; i < 4; i++) await registerFailure(prismaThrottleStore, throttleKeys(u, IP), new Date());
  }
  for (const u of usuarios) expect(await bloqueo(u)).toBeGreaterThan(0);
  expect((await lockedUsernames()).size).toBe(4); // todos aparecen como bloqueados en la pantalla
  await registerFailure(prismaThrottleStore, throttleKeys("ajeno", "9.9.9.9"), new Date());

  const res = await POST(jsonRequest("POST"), routeParams({ id: a.users.empleado.id }));
  expect(await res.json()).toMatchObject({ ok: true, ips: 1 });

  for (const u of usuarios) expect(await bloqueo(u)).toBe(0);
  expect((await lockedUsernames()).size).toBe(0);
  expect(await prisma.loginThrottle.count({ where: { key: "ip:9.9.9.9" } })).toBe(1);
  const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: a.users.empleado.id } });
  expect(log.description).toContain(IP);
});
