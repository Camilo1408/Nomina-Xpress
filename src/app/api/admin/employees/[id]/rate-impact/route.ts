// RN-22: aviso previo a un cambio de valor de hora. Dice cuántos registros de horas y qué
// quincenas cambiarían de valor si el nuevo valor rige desde `from` (hasta el siguiente
// cambio ya registrado, si lo hay). No escribe nada.

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, unauthorized } from "@/lib/api-response";
import { getBiweeklyPeriodForDate } from "@/lib/utils";

const fromSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.EMPLOYEES_EDIT))) return forbidden();
  const { id } = await params;
  const parsed = fromSchema.safeParse(new URL(req.url).searchParams.get("from"));
  if (!parsed.success) {
    return NextResponse.json({ error: "Fecha inválida (AAAA-MM-DD)" }, { status: 400 });
  }
  const from = parsed.data;
  const tenantId = session.user.tenantId;

  const employee = await prisma.employee.findFirst({ where: { id, tenantId }, select: { id: true } });
  if (!employee) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const next = await prisma.employeeRate.findFirst({
    where: { tenantId, employeeId: id, effectiveFrom: { gt: from } },
    orderBy: { effectiveFrom: "asc" },
    select: { effectiveFrom: true },
  });

  const entries = await prisma.timeEntry.findMany({
    where: {
      tenantId,
      employeeId: id,
      date: { gte: from, ...(next ? { lt: next.effectiveFrom } : {}) },
    },
    select: { date: true },
    orderBy: { date: "asc" },
  });

  const periods = [
    ...new Set(
      entries.map((e) => {
        const [y, m, d] = e.date.split("-").map(Number);
        const p = getBiweeklyPeriodForDate(y, m, d);
        return `${p.from} – ${p.to}`;
      })
    ),
  ];

  return NextResponse.json({ entries: entries.length, periods });
}
