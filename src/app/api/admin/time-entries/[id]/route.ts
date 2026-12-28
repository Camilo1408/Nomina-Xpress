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

const updateSchema = z.object({
  employeeId: z.string().min(1).optional(),
  date: z.string().refine(isCalendarDate, "Fecha inválida").optional(),
  checkIn: dateTime.optional(),
  checkOut: dateTime.or(z.literal("")).nullable().optional(),
  checkIn2: dateTime.or(z.literal("")).nullable().optional(),
  checkOut2: dateTime.or(z.literal("")).nullable().optional(),
  notes: z.string().nullable().optional(),
});

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIME_ENTRIES_EDIT))) return forbidden();
  const { id } = await params;
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { employeeId, date, checkIn, checkOut, checkIn2, checkOut2, notes } = parsed.data;

  // Leer el registro actual (para recalcular propinas y validar horarios)
  const existing = await prisma.timeEntry.findFirst({
    where: { id, tenantId: session.user.tenantId },
    select: {
      employeeId: true,
      date: true,
      checkIn: true,
      checkOut: true,
      checkIn2: true,
      checkOut2: true,
      notes: true,
      employee: { select: { name: true } },
    },
  });

  if (!existing) {
    return NextResponse.json({ error: "Registro no encontrado" }, { status: 404 });
  }

  // Si se reasigna el empleado, validar que pertenezca al tenant (no permitir
  // asignaciones inválidas / de otro cliente).
  let targetEmployeeName = existing.employee?.name ?? "empleado";
  if (employeeId !== undefined && employeeId !== existing.employeeId) {
    const target = await prisma.employee.findFirst({
      where: { id: employeeId, tenantId: session.user.tenantId },
      select: { id: true, name: true },
    });
    if (!target) {
      return NextResponse.json({ error: "Empleado no encontrado" }, { status: 404 });
    }
    targetEmployeeName = target.name;
  }

  // Validar que salida > entrada fusionando valores actuales con los nuevos
  const effectiveCheckIn = checkIn ? new Date(checkIn) : existing.checkIn;
  const effectiveCheckOut =
    checkOut !== undefined
      ? checkOut ? new Date(checkOut) : null
      : existing.checkOut ?? null;
  const effectiveCheckIn2 =
    checkIn2 !== undefined
      ? checkIn2 ? new Date(checkIn2) : null
      : existing.checkIn2 ?? null;
  const effectiveCheckOut2 =
    checkOut2 !== undefined
      ? checkOut2 ? new Date(checkOut2) : null
      : existing.checkOut2 ?? null;

  const effectiveEmployeeId = employeeId ?? existing.employeeId;
  const effectiveDate = date ?? existing.date;
  // RN-23: si cambian el empleado o la fecha, el nuevo día debe ser activo.
  if ((employeeId !== undefined && employeeId !== existing.employeeId) || effectiveDate !== existing.date) {
    const inactive = await inactiveDaysError(session.user.tenantId, [
      { employeeId: employeeId ?? existing.employeeId, date: effectiveDate },
    ]);
    if (inactive) return NextResponse.json({ error: inactive }, { status: 409 });
  }

  // Validar la ventana de la salida (posterior a la entrada; cruce de medianoche
  // permitido hasta las 2:00 AM del día siguiente), fusionando actual + nuevo.
  if (effectiveCheckIn) {
    const win1 = validateShiftWindow(effectiveDate, effectiveCheckIn, effectiveCheckOut);
    if (!win1.ok) {
      return NextResponse.json({ error: win1.error }, { status: 400 });
    }
  }
  if (effectiveCheckIn2) {
    const win2 = validateShiftWindow(effectiveDate, effectiveCheckIn2, effectiveCheckOut2);
    if (!win2.ok) {
      return NextResponse.json({ error: win2.error }, { status: 400 });
    }
  }

  const updateData: Record<string, unknown> = {};
  if (employeeId !== undefined) updateData.employeeId = employeeId;
  if (date !== undefined) {
    updateData.date = date;
    updateData.isSpecial = await isSpecialDayForTenant(session.user.tenantId, date);
  }
  if (checkIn !== undefined) updateData.checkIn = new Date(checkIn);
  if (checkOut !== undefined) updateData.checkOut = checkOut ? new Date(checkOut) : null;
  if (checkIn2 !== undefined) updateData.checkIn2 = checkIn2 ? new Date(checkIn2) : null;
  if (checkOut2 !== undefined) updateData.checkOut2 = checkOut2 ? new Date(checkOut2) : null;
  if (notes !== undefined) updateData.notes = notes;

  const shift = {
    checkIn: effectiveCheckIn,
    checkOut: effectiveCheckOut,
    checkIn2: effectiveCheckIn2,
    checkOut2: effectiveCheckOut2,
  };
  const isMoving =
    effectiveEmployeeId !== existing.employeeId || effectiveDate !== existing.date;
  // El formulario reenvía las horas aunque solo cambie la nota. Si nada se mueve no se revisa,
  // para que un registro viejo que ya estaba solapado siga admitiendo una nota.
  const changesHours =
    isMoving ||
    (Object.keys(shift) as Array<keyof typeof shift>).some(
      (k) => (shift[k]?.getTime() ?? null) !== (existing[k]?.getTime() ?? null)
    );

  const conflict = await serialTransaction(session.user.tenantId, async (tx) => {
    if (changesHours) {
      const found = await findTimeEntryConflict(tx, {
        tenantId: session.user.tenantId,
        employeeId: effectiveEmployeeId,
        date: effectiveDate,
        shift,
        excludeId: id,
        entersDay: isMoving,
      });
      if (found) return found;
    }
    await tx.timeEntry.updateMany({
      where: { id, tenantId: session.user.tenantId },
      // Si se tocaron las horas se guarda justo lo que se validó, no solo los campos enviados.
      data: changesHours
        ? { ...updateData, employeeId: effectiveEmployeeId, date: effectiveDate, ...shift }
        : updateData,
    });
    return null;
  });
  if (conflict) return NextResponse.json({ error: conflict.error }, { status: conflict.status });

  // Recalcular propinas en la fecha nueva (y en la vieja si cambió)
  const newDate = (date ?? existing?.date)!;
  await recalculateTipForDate(session.user.tenantId, newDate);
  if (existing?.date && date && existing.date !== date) {
    await recalculateTipForDate(session.user.tenantId, existing.date);
  }

  await logAudit(req, session, {
    action: "UPDATE",
    module: "TIME_ENTRIES",
    entityId: id,
    entityLabel: `${targetEmployeeName} — ${newDate}`,
    description: `Editó el registro de horas de "${existing.employee?.name ?? "empleado"}" del ${existing.date}`,
    before: existing,
    after: updateData,
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIME_ENTRIES_DELETE))) return forbidden();
  const { id } = await params;

  // Leer la fecha antes de borrar para poder recalcular propinas
  const toDelete = await prisma.timeEntry.findFirst({
    where: { id, tenantId: session.user.tenantId },
    select: {
      date: true,
      checkIn: true,
      checkOut: true,
      checkIn2: true,
      checkOut2: true,
      employee: { select: { name: true } },
    },
  });

  await prisma.timeEntry.deleteMany({ where: { id, tenantId: session.user.tenantId } });

  if (toDelete?.date) {
    await recalculateTipForDate(session.user.tenantId, toDelete.date);
  }

  if (toDelete) {
    await logAudit(req, session, {
      action: "DELETE",
      module: "TIME_ENTRIES",
      entityId: id,
      entityLabel: toDelete.employee?.name
        ? `${toDelete.employee.name} — ${toDelete.date}`
        : toDelete.date,
      description: `Eliminó el registro de horas de "${toDelete.employee?.name ?? "empleado"}" del ${toDelete.date}`,
      before: toDelete,
    });
  }

  return NextResponse.json({ success: true });
}
