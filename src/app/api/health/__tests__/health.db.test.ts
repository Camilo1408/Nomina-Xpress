// G15: lo que consulta el monitor externo. Debe fallar cuando la aplicación no podría
// atender a nadie, y nunca contar por qué a quien pregunta.

import "@/test/db"; // primero: fija la base de pruebas
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { GET } from "../route";

afterAll(async () => {
  await prisma.$disconnect();
});

const consultar = async () => {
  const res = await GET();
  return { estado: res.status, cache: res.headers.get("cache-control"), cuerpo: await res.text() };
};

describe("GET /api/health", () => {
  it("con la base al día responde 200, sin caché", async () => {
    expect(await consultar()).toEqual({ estado: 200, cache: "no-store", cuerpo: '{"ok":true}' });
  });

  it("[NEG] si falta una migración (tabla o columna) responde 503 sin detalles", async () => {
    const consola = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [romper, arreglar] of [
      [`ALTER TABLE "EmployeeTipPercent" RENAME TO "x"`, `ALTER TABLE "x" RENAME TO "EmployeeTipPercent"`],
      [`ALTER TABLE "BonusVersion" RENAME TO "x"`, `ALTER TABLE "x" RENAME TO "BonusVersion"`],
      [`ALTER TABLE "DiscountVersion" RENAME TO "x"`, `ALTER TABLE "x" RENAME TO "DiscountVersion"`],
      [`ALTER TABLE "LoginThrottle" RENAME TO "x"`, `ALTER TABLE "x" RENAME TO "LoginThrottle"`],
      [`ALTER TABLE "User" RENAME COLUMN "sessionVersion" TO "x"`, `ALTER TABLE "User" RENAME COLUMN "x" TO "sessionVersion"`],
    ]) {
      await prisma.$executeRawUnsafe(romper);
      expect(await consultar()).toEqual({ estado: 503, cache: "no-store", cuerpo: '{"ok":false}' });
      await prisma.$executeRawUnsafe(arreglar);
    }
    expect(consola).toHaveBeenCalledTimes(5);
    consola.mockRestore();
    expect((await consultar()).estado).toBe(200);
  });

  it("[NEG] si la base no contesta en 5 segundos responde 503", async () => {
    vi.useFakeTimers();
    const consola = vi.spyOn(console, "error").mockImplementation(() => {});
    const colgada = vi.spyOn(prisma.user, "findFirst").mockReturnValue(new Promise(() => {}) as never);
    const respuesta = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await respuesta).status).toBe(503);
    colgada.mockRestore();
    consola.mockRestore();
    vi.useRealTimers();
  });
});
