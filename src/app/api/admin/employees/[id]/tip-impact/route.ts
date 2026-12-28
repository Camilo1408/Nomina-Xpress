// RN-25: aviso previo a un cambio del porcentaje de propinas. Dice cuántos días ya repartidos
// se recalcularían si el nuevo valor rige desde `from`. No escribe nada.

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, unauthorized } from "@/lib/api-response";
import { tipDatesAffected } from "@/lib/recalculate-tips";
import { isCalendarDate } from "@/lib/time-entry-rules";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.EMPLOYEES_EDIT))) return forbidden();
  const { id } = await params;
  const { tenantId } = session.user;

  const from = new URL(req.url).searchParams.get("from") ?? "";
  if (!isCalendarDate(from)) return NextResponse.json({ error: "Fecha inválida (AAAA-MM-DD)" }, { status: 400 });
  const employee = await prisma.employee.findFirst({ where: { id, tenantId }, select: { id: true } });
  if (!employee) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({ days: (await tipDatesAffected(tenantId, id, from)).length });
}
