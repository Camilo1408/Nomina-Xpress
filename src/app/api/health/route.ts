import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

const LIMITE_MS = 5_000;

/**
 * Estado de la aplicación para el monitor externo (G15). Es pública: solo dice si funciona.
 * El motivo de un fallo queda en el log del servidor.
 *
 * Consulta las columnas y tablas de las últimas migraciones, no un `SELECT 1`: si el código
 * llega antes que su migración la base responde, pero nadie puede entrar o pagar (pasó en el
 * demo el 05/11/2026). Buscar un id vacío no lee ninguna fila. Al agregar una tabla que el
 * código necesite para arrancar, súmala aquí.
 *
 * `LoginThrottle` también cuenta aunque sin ella se pueda entrar: el límite de intentos falla
 * abierto, y al demo le faltó desde noviembre de 2026 sin que nadie lo notara.
 */
export async function GET() {
  const where = { id: "" };
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([
        prisma.user.findFirst({ where, select: { sessionVersion: true } }),
        prisma.employeeRate.findFirst({ where }),
        prisma.employeeTipPercent.findFirst({ where }),
        prisma.bonusVersion.findFirst({ where }),
        prisma.discountVersion.findFirst({ where }),
        prisma.loginThrottle.findFirst({ where: { key: "" } }),
      ]),
      new Promise((_, reject) => {
        reloj = setTimeout(() => reject(new Error(`la base no respondió en ${LIMITE_MS} ms`)), LIMITE_MS);
      }),
    ]);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[health]", err);
    return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  } finally {
    clearTimeout(reloj);
  }
}
