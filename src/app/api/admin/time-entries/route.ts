import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isSpecialDayForTenant } from "@/lib/special-days";
import { recalculateTipForDate } from "@/lib/recalculate-tips";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { validateShiftWindow } from "@/lib/shift-times";
import { serialTransaction } from "@/lib/serial-transaction";
import { findTimeEntryConflict, isCalendarDate, isDateTime } from "@/lib/time-entry-rules";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";
import { inactiveDaysError } from "@/lib/employee-activity";

const dateTime = z.string().refine(isDateTime, "Hora inválida");

const createSchema = z.object({
  employeeId: z.string(),
  date: z.string().refine(isCalendarDate, "Fecha inválida"),
  checkIn: dateTime,
  checkOut: dateTime.or(z.literal("")).nullable().optional(),
  checkIn2: dateTime.or(z.literal("")).nullable().optional(),
  checkOut2: dateTime.or(z.literal("")).nullable().optional(),
  notes: z.string().nullable().optional(),
});

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIME_ENTRIES_VIEW))) return forbidden();
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const employeeId = url.searchParams.get("employeeId");

  const entries = await prisma.timeEntry.findMany({
    where: {
      tenantId: session.user.tenantId,
      ...(from && to ? { date: { gte: from, lte: to } } : {}),
      ...(employeeId ? { employeeId } : {}),
    },
    include: { employee: { select: { id: true, name: true } } },
    orderBy: [{ date: "desc" }, { checkIn: "desc" }],
  });
  return NextResponse.json(entries);
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIME_ENTRIES_CREATE))) return forbidden();
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { date, checkIn, checkOut, checkIn2, checkOut2, employeeId, notes } = parsed.data;

  // Validar que el empleado pertenezca al tenant antes de escribir
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, tenantId: session.user.tenantId },
    select: { id: true, name: true },
  });
  if (!employee) {
    return NextResponse.json({ error: "Empleado no encontrado" }, { status: 404 });
  }

  // RN-23: solo días en que el empleado estaba activo.
  const inactive = await inactiveDaysError(session.user.tenantId, [{ employeeId, date }]);
  if (inactive) return NextResponse.json({ error: inactive }, { status: 409 });

  // Validar la ventana de la salida: posterior a la entrada, con cruce de
  // medianoche permitido hasta las 2:00 AM del día siguiente.
  const win1 = validateShiftWindow(date, new Date(checkIn), checkOut ? new Date(checkOut) : null);
  if (!win1.ok) {
    return NextResponse.json({ error: win1.error }, { status: 400 });
  }
  if (checkIn2) {
    const win2 = validateShiftWindow(date, new Date(checkIn2), checkOut2 ? new Date(checkOut2) : null);
    if (!win2.ok) {
      return NextResponse.json({ error: win2.error }, { status: 400 });
    }
  }

  const shift = {
    checkIn: new Date(checkIn),
    checkOut: checkOut ? new Date(checkOut) : null,
    checkIn2: checkIn2 ? new Date(checkIn2) : null,
    checkOut2: checkOut2 ? new Date(checkOut2) : null,
  };

  // Revisar y guardar en la misma transacción: un doble envío no puede pagar dos veces.
  const result = await serialTransaction(session.user.tenantId, async (tx) => {
    const conflict = await findTimeEntryConflict(tx, {
      tenantId: session.user.tenantId,
      employeeId,
      date,
      shift,
      entersDay: true,
    });
    if (conflict) return { conflict };
    const special = await isSpecialDayForTenant(session.user.tenantId, date, tx);
    const entry = await tx.timeEntry.create({
      data: {
        tenantId: session.user.tenantId,
        employeeId,
        date,
        ...shift,
        isSpecial: special,
        notes: notes ?? null,
      },
    });
    return { entry };
  });
  if (result.conflict) {
    return NextResponse.json({ error: result.conflict.error }, { status: result.conflict.status });
  }
  const { entry } = result;

  // Si hay propinas registradas para este día, recalcular distribuciones
  await recalculateTipForDate(session.user.tenantId, date);

  await logAudit(req, session, {
    action: "CREATE",
    module: "TIME_ENTRIES",
    entityId: entry.id,
    entityLabel: `${employee.name} — ${date}`,
    description: `Registró horas de "${employee.name}" el ${date}`,
    after: { date, checkIn, checkOut, checkIn2, checkOut2, isSpecial: entry.isSpecial, notes },
  });

  return NextResponse.json(entry, { status: 201 });
}
