import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { buildRestDayShift, buildWorkShift } from "@/lib/schedule-shifts";
import { employeesInSchedule, notifyScheduleEmployees } from "@/lib/schedule-notify";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";
import { inactiveDaysError } from "@/lib/employee-activity";

const shiftSchema = z.object({
  employeeId: z.string(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  startTime2: z.string().nullable().optional(),
  endTime2: z.string().nullable().optional(),
  restDay: z.boolean().optional().default(false),
});

const updateSchema = z.object({
  name: z.string().optional(),
  weekStart: z.string().optional(),
  shifts: z.array(shiftSchema).optional(),
});

/** Igual que en la ruta de creación: el descanso se construye en el servidor. */
function toShiftRow(s: z.infer<typeof shiftSchema>) {
  return s.restDay
    ? buildRestDayShift(s.employeeId, s.date)
    : buildWorkShift(s);
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.SCHEDULES_EDIT))) return forbidden();
  const { id } = await params;
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const existing = await prisma.schedule.findFirst({ where: { id, tenantId: session.user.tenantId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { name, weekStart, shifts } = parsed.data;
  if (shifts) {
    // Validar que todos los empleados referenciados pertenezcan al tenant
    const shiftEmployeeIds = [...new Set(shifts.map((s) => s.employeeId))];
    if (shiftEmployeeIds.length > 0) {
      const validCount = await prisma.employee.count({
        where: { id: { in: shiftEmployeeIds }, tenantId: session.user.tenantId },
      });
      if (validCount !== shiftEmployeeIds.length) {
        return NextResponse.json(
          { error: "Uno o más empleados no pertenecen a este restaurante" },
          { status: 400 }
        );
      }
    }
    // RN-23: sin turnos en días en que el empleado no estaba activo.
    const inactive = await inactiveDaysError(session.user.tenantId, shifts);
    if (inactive) return NextResponse.json({ error: inactive }, { status: 409 });
  }

  // Borrar los turnos y crear los nuevos va junto: si algo falla, el horario queda como estaba.
  const outcome = await serialTransaction(session.user.tenantId, async (tx) => {
    const previous = await tx.schedule.findFirst({
      where: { id, tenantId: session.user.tenantId },
      select: { published: true, shifts: { select: { employeeId: true } } },
    });
    if (!previous) return null;
    if (shifts) {
      await tx.scheduleShift.deleteMany({ where: { scheduleId: id } });
      await tx.scheduleShift.createMany({
        data: shifts.map((s) => ({ scheduleId: id, ...toShiftRow(s) })),
      });
    }
    if (name || weekStart) {
      await tx.schedule.update({
        where: { id },
        data: { ...(name ? { name } : {}), ...(weekStart ? { weekStart } : {}) },
      });
    }
    const before = employeesInSchedule(previous.shifts);
    const after = shifts ? employeesInSchedule(shifts) : before;
    return { published: previous.published, after, removed: before.filter((e) => !after.includes(e)) };
  });
  if (!outcome) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Un horario ya publicado es el que el personal está mirando: si se edita, se avisa a
  // todos los que figuran en él tal como quedó, con turno o con descanso, les haya cambiado
  // algo o no. A quien la edición dejó sin nada se le avisa una vez, con su propio mensaje:
  // si no, seguiría contando con un turno que ya no existe. Un borrador no avisa a nadie.
  if (outcome.published && (shifts || weekStart)) {
    const title = "📅 Horario actualizado";
    const url = "/portal/schedule";
    const label = name ?? existing.name;
    await notifyScheduleEmployees(session.user.tenantId, outcome.after, {
      title,
      body: `Se actualizó el horario "${label}". Revisa cómo quedó tu semana.`,
      url,
    });
    await notifyScheduleEmployees(session.user.tenantId, outcome.removed, {
      title,
      body: `Ya no tienes turnos en el horario "${label}". Revisa el cambio en el portal.`,
      url,
    });
  }

  await logAudit(req, session, {
    action: "UPDATE",
    module: "SCHEDULES",
    entityId: id,
    entityLabel: name ?? existing.name,
    description: `Editó el horario "${existing.name}"${
      shifts ? ` (${shifts.length} turno(s))` : ""
    }`,
    before: { name: existing.name },
    after: { name: name ?? existing.name, shiftsCount: shifts?.length },
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.SCHEDULES_DELETE))) return forbidden();
  const { id } = await params;
  const existing = await prisma.schedule.findFirst({
    where: { id, tenantId: session.user.tenantId },
  });
  await prisma.schedule.deleteMany({ where: { id, tenantId: session.user.tenantId } });

  if (existing) {
    await logAudit(req, session, {
      action: "DELETE",
      module: "SCHEDULES",
      entityId: id,
      entityLabel: existing.name,
      description: `Eliminó el horario "${existing.name}" (semana ${existing.weekStart})`,
      before: existing,
    });
  }

  return NextResponse.json({ success: true });
}
