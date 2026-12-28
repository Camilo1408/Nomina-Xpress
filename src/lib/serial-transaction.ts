import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma";

const MAX_ATTEMPTS = 6;

/** Otra conexión tiene el candado de escritura (SQLite/Turso). La transacción no dejó nada. */
export function isBusyError(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "P1008" || code === "P2034" || /SQLITE_BUSY|database is locked/i.test(message ?? "");
}

/**
 * Transacción «comprobar y luego escribir» sin carreras.
 *
 * Una transacción normal toma el candado al escribir, así que dos peticiones simultáneas
 * pueden leer lo mismo, pasar las dos la validación y guardar las dos. Aquí la primera
 * instrucción es una escritura que no cambia nada: toma el candado de la base antes de leer,
 * y la segunda petición espera y ve lo que guardó la primera.
 *
 * - `fn` debe usar solo `tx`: el cliente global `prisma` quedaría esperando a esta transacción.
 * - `fn` puede repetirse si la base está ocupada: nada de avisos ni llamadas externas dentro.
 */
export async function serialTransaction<T>(
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  { timeout = 15_000 }: { timeout?: number } = {}
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`UPDATE "Tenant" SET "id" = "id" WHERE "id" = ${tenantId}`;
          return fn(tx);
        },
        { maxWait: 10_000, timeout }
      );
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isBusyError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * attempt + Math.random() * 60));
    }
  }
}
