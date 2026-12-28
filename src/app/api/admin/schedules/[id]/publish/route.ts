import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { employeesInSchedule, notifyScheduleEmployees } from "@/lib/schedule-notify";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, unauthorized } from "@/lib/api-response";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.SCHEDULES_PUBLISH))) return forbidden();

  const { id } = await params;
  const schedule = await prisma.schedule.findFirst({
    where: { id, tenantId: session.user.tenantId },
    include: { shifts: { select: { employeeId: true } } },
  });
  if (!schedule) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // La pantalla dice qué estado quiere. Alternar «lo contrario de lo que haya» haría que un
  // doble clic publicara y despublicara. Sin cuerpo se alterna, como antes.
  const body = (await req.json().catch(() => null)) as { published?: unknown } | null;
  const wanted = typeof body?.published === "boolean" ? body.published : !schedule.published;

  // Solo puede haber UN horario publicado a la vez. Al publicar uno nuevo se
  // despublican los demás: el portal del empleado muestra el horario publicado
  // más reciente, y con dos publicados a la vez el personal podría estar
  // mirando una semana vieja o quedarse con turnos de dos horarios distintos.
  //
  // Los publicados se buscan dentro de la misma transacción: si se leyeran antes, dos
  // publicaciones simultáneas no se verían entre sí y quedarían las dos.
  const outcome = await serialTransaction(session.user.tenantId, async (tx) => {
    const current = await tx.schedule.findFirst({
      where: { id, tenantId: session.user.tenantId },
      select: { published: true },
    });
    if (!current) return null;
    if (current.published === wanted) return { changed: false, desplazados: [] };

    const others = { tenantId: session.user.tenantId, published: true, id: { not: id } };
    const desplazados = wanted
      ? await tx.schedule.findMany({ where: others, select: { id: true, name: true } })
      : [];
    if (desplazados.length > 0) await tx.schedule.updateMany({ where: others, data: { published: false } });
    await tx.schedule.update({ where: { id }, data: { published: wanted } });
    return { changed: true, desplazados };
  });
  if (!outcome) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Ya estaba así (doble clic): ni aviso ni auditoría repetidos.
  if (!outcome.changed) return NextResponse.json({ success: true, published: wanted, unpublished: [] });

  const newPublished = wanted;
  const { desplazados } = outcome;

  // Al publicar se avisa a todos los que figuran en el horario, con turno o con descanso.
  // Quien no tiene nada asignado no recibe aviso.
  if (newPublished) {
    await notifyScheduleEmployees(session.user.tenantId, employeesInSchedule(schedule.shifts), {
      title: "📅 Horario actualizado",
      body: `Se publicó el horario "${schedule.name}". ¡Revísalo ahora!`,
      url: "/portal/schedule",
    });
  }

  const desplazadosTexto = desplazados.map((d) => `"${d.name}"`).join(", ");

  await logAudit(req, session, {
    action: newPublished ? "PUBLISH" : "UNPUBLISH",
    module: "SCHEDULES",
    entityId: id,
    entityLabel: schedule.name,
    description:
      `${newPublished ? "Publicó" : "Despublicó"} el horario "${schedule.name}"` +
      (desplazados.length > 0
        ? ` y despublicó automáticamente ${desplazadosTexto}`
        : ""),
    before: { published: schedule.published },
    after: {
      published: newPublished,
      despublicados: desplazados.map((d) => d.name),
    },
  });

  return NextResponse.json({
    success: true,
    published: newPublished,
    unpublished: desplazados.map((d) => d.name),
  });
}
