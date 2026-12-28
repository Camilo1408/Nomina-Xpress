import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { recalculateTipInTx, tipDatesAffected } from "@/lib/recalculate-tips";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";
import { todayColombia } from "@/lib/utils";
import {
  HISTORY_START,
  isActiveOn,
  planDeactivation,
  planReactivation,
  rateForDate,
  tipPercentForDate,
} from "@/lib/employee-history";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (AAAA-MM-DD)");

const updateSchema = z.object({
  name: z.string().min(2).optional(),
  documentId: z.string().optional(),
  phone: z.string().optional(),
  hourlyRateNormal: z.number().positive().optional(),
  hourlyRateSpecial: z.number().positive().optional(),
  tipPercent: z.number().min(0).max(100).optional(),
  payType: z.enum(["PAYROLL", "SHIFT"]).optional(),
  active: z.boolean().optional(),
  /** RN-23: último día trabajado al desactivar (por defecto hoy). */
  deactivationDate: isoDate.optional(),
  /** RN-23: primer día del nuevo periodo al reactivar (por defecto hoy). */
  reactivationDate: isoDate.optional(),
  /** RN-22: desde cuándo rige el nuevo valor de hora (por defecto hoy). */
  rateEffectiveFrom: isoDate.optional(),
  /** RN-25: desde cuándo rige el nuevo porcentaje de propinas (por defecto hoy). */
  tipPercentEffectiveFrom: isoDate.optional(),
});

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.EMPLOYEES_EDIT))) return forbidden();
  const { id } = await params;
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  // Activar/desactivar empleados requiere el permiso específico
  if (parsed.data.active !== undefined && !(await sessionCan(session, PERMISSIONS.EMPLOYEES_DEACTIVATE))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Snapshot previo para auditoría
  const before = await prisma.employee.findFirst({
    where: { id, tenantId: session.user.tenantId },
  });

  if (!before) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const tenantId = session.user.tenantId;
  const today = todayColombia();
  const {
    deactivationDate,
    reactivationDate,
    rateEffectiveFrom,
    hourlyRateNormal,
    hourlyRateSpecial,
    tipPercent,
    tipPercentEffectiveFrom,
    active,
    ...fields
  } = parsed.data;

  const periods = await prisma.employeeActivePeriod.findMany({
    where: { tenantId, employeeId: id },
    orderBy: { startDate: "asc" },
  });
  // Empleado sin historial (anterior a la migración): su estado actual equivale a un
  // periodo abierto "desde siempre" si está activo.
  const effectivePeriods: Array<{ id: string | null; startDate: string; endDate: string | null }> =
    periods.length === 0 && before.active ? [{ id: null, startDate: HISTORY_START, endDate: null }] : periods;

  // RN-23: plan de cambio de estado, validado antes de escribir nada. El periodo
  // "vigente" es el abierto o, si la baja está programada (último día >= hoy), ese.
  const current =
    effectivePeriods.find((p) => p.endDate === null) ??
    effectivePeriods.find((p) => p.endDate !== null && p.endDate >= today) ??
    null;
  type StatusChange =
    | { kind: "deactivate"; periodId: string | null; endDate: string }
    | { kind: "cancelDeactivation"; periodId: string }
    | { kind: "reactivate"; startDate: string };
  let statusChange: StatusChange | null = null;
  if (active === false && current) {
    const lastEntry = await prisma.timeEntry.findFirst({
      where: { tenantId, employeeId: id },
      orderBy: { date: "desc" },
      select: { date: true },
    });
    const plan = planDeactivation([{ ...current, endDate: null }], deactivationDate ?? today, lastEntry?.date ?? null);
    if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 409 });
    statusChange = { kind: "deactivate", periodId: current.id, endDate: plan.endDate };
  } else if (active === true && current?.endDate && current.id) {
    // Tenía la baja programada: se anula.
    statusChange = { kind: "cancelDeactivation", periodId: current.id };
  } else if (active === true && !current) {
    const plan = planReactivation(effectivePeriods, reactivationDate ?? today);
    if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 409 });
    statusChange = { kind: "reactivate", startDate: plan.startDate };
  }

  // RN-22: cambio de valor de hora con vigencia.
  const rateChanged =
    (hourlyRateNormal !== undefined && hourlyRateNormal !== before.hourlyRateNormal) ||
    (hourlyRateSpecial !== undefined && hourlyRateSpecial !== before.hourlyRateSpecial) ||
    (rateEffectiveFrom !== undefined && (hourlyRateNormal !== undefined || hourlyRateSpecial !== undefined));
  const effectiveFrom = rateEffectiveFrom ?? today;

  // RN-25: el formulario envía siempre el porcentaje; solo cuenta si difiere del que rige hoy.
  const tipHistory = await prisma.employeeTipPercent.findMany({ where: { tenantId, employeeId: id } });
  const tipChanged =
    tipPercent !== undefined &&
    (tipPercent !== tipPercentForDate(tipHistory, today, before.tipPercent) || tipPercentEffectiveFrom !== undefined);
  const tipFrom = tipPercentEffectiveFrom ?? today;

  let removedShifts = 0;
  let recalculatedTipDays = 0;
  const updated = await serialTransaction(tenantId, async (tx) => {
    if (statusChange?.kind === "deactivate") {
      // Los turnos programados después del último día ya no se trabajarán: se quitan del
      // horario (son un plan, no dinero) para que no avise ni ocupe la parrilla.
      const removed = await tx.scheduleShift.deleteMany({
        where: { employeeId: id, date: { gt: statusChange.endDate }, schedule: { tenantId } },
      });
      removedShifts = removed.count;
      if (statusChange.periodId) {
        await tx.employeeActivePeriod.update({
          where: { id: statusChange.periodId },
          data: { endDate: statusChange.endDate },
        });
      } else {
        await tx.employeeActivePeriod.create({
          data: { tenantId, employeeId: id, startDate: HISTORY_START, endDate: statusChange.endDate },
        });
      }
    } else if (statusChange?.kind === "cancelDeactivation") {
      await tx.employeeActivePeriod.update({ where: { id: statusChange.periodId }, data: { endDate: null } });
    } else if (statusChange?.kind === "reactivate") {
      await tx.employeeActivePeriod.create({
        data: { tenantId, employeeId: id, startDate: statusChange.startDate, endDate: null },
      });
    }

    let rateCache: { hourlyRateNormal: number; hourlyRateSpecial: number } = {
      hourlyRateNormal: before.hourlyRateNormal,
      hourlyRateSpecial: before.hourlyRateSpecial,
    };
    if (rateChanged) {
      const existing = await tx.employeeRate.findMany({ where: { tenantId, employeeId: id } });
      if (existing.length === 0) {
        // Primera vez: lo ya devengado queda con la tarifa que tenía.
        await tx.employeeRate.create({
          data: {
            tenantId,
            employeeId: id,
            effectiveFrom: HISTORY_START,
            hourlyRateNormal: before.hourlyRateNormal,
            hourlyRateSpecial: before.hourlyRateSpecial,
            createdBy: session.user.id,
          },
        });
        existing.push({
          id: "",
          tenantId,
          employeeId: id,
          effectiveFrom: HISTORY_START,
          hourlyRateNormal: before.hourlyRateNormal,
          hourlyRateSpecial: before.hourlyRateSpecial,
          createdBy: null,
          createdAt: new Date(),
        });
      }
      // Lo que no se envía conserva el valor que regía en esa fecha.
      const base = rateForDate(existing, effectiveFrom, before);
      const data = {
        hourlyRateNormal: hourlyRateNormal ?? base.hourlyRateNormal,
        hourlyRateSpecial: hourlyRateSpecial ?? base.hourlyRateSpecial,
      };
      await tx.employeeRate.upsert({
        where: { employeeId_effectiveFrom: { employeeId: id, effectiveFrom } },
        create: { tenantId, employeeId: id, effectiveFrom, ...data, createdBy: session.user.id },
        update: { ...data, createdBy: session.user.id },
      });
      const all = await tx.employeeRate.findMany({ where: { tenantId, employeeId: id } });
      rateCache = rateForDate(all, today, before);
    }

    let tipCache = before.tipPercent;
    if (tipChanged) {
      if ((await tx.employeeTipPercent.count({ where: { tenantId, employeeId: id } })) === 0) {
        // Primera vez: lo ya repartido queda con el porcentaje que tenía.
        await tx.employeeTipPercent.create({
          data: { tenantId, employeeId: id, effectiveFrom: HISTORY_START, tipPercent: before.tipPercent, createdBy: session.user.id },
        });
      }
      await tx.employeeTipPercent.upsert({
        where: { employeeId_effectiveFrom: { employeeId: id, effectiveFrom: tipFrom } },
        create: { tenantId, employeeId: id, effectiveFrom: tipFrom, tipPercent, createdBy: session.user.id },
        update: { tipPercent, createdBy: session.user.id },
      });
      const all = await tx.employeeTipPercent.findMany({ where: { tenantId, employeeId: id } });
      tipCache = tipPercentForDate(all, today, before.tipPercent);

      // Porcentaje y repartos juntos: a medias, unos días dirían una cosa y otros otra.
      const dates = await tipDatesAffected(tenantId, id, tipFrom, tx);
      for (const date of dates) {
        await recalculateTipInTx(tx, tenantId, date, `Cambio del porcentaje de propinas de ${before.name}`);
      }
      recalculatedTipDays = dates.length;
    }

    const allPeriods = await tx.employeeActivePeriod.findMany({ where: { tenantId, employeeId: id } });
    // `active` y `hourlyRate*` son la caché del estado de hoy.
    const activeToday = statusChange ? isActiveOn(allPeriods, today, before.active) : before.active;

    return tx.employee.update({
      where: { id },
      data: {
        ...fields,
        active: activeToday,
        hourlyRateNormal: rateCache.hourlyRateNormal,
        hourlyRateSpecial: rateCache.hourlyRateSpecial,
        tipPercent: tipCache,
      },
    });
  }, { timeout: 45_000 });

  // Cambio de estado activo/inactivo se audita como acción específica
  const isToggle = statusChange !== null;
  const toggleText =
    statusChange?.kind === "deactivate"
      ? `Desactivó al empleado "${before.name}" (último día trabajado: ${statusChange.endDate})`
      : statusChange?.kind === "reactivate"
        ? `Activó al empleado "${before.name}" desde el ${statusChange.startDate}`
        : statusChange?.kind === "cancelDeactivation"
          ? `Anuló la desactivación programada del empleado "${before.name}"`
          : "";
  const rateText = rateChanged ? ` (nuevo valor de hora desde el ${effectiveFrom})` : "";
  const tipText = tipChanged
    ? ` (${tipPercent} % de propinas desde el ${tipFrom}; ${recalculatedTipDays} día(s) recalculado(s))`
    : "";
  const shiftsText = removedShifts > 0 ? `; se quitaron ${removedShifts} turno(s) programados después` : "";
  await logAudit(req, session, {
    action: isToggle ? (statusChange?.kind === "deactivate" ? "DEACTIVATE" : "ACTIVATE") : "UPDATE",
    module: "EMPLOYEES",
    entityId: id,
    entityLabel: before?.name ?? null,
    description: isToggle ? toggleText + shiftsText + rateText + tipText : `Editó al empleado "${before.name}"${rateText}${tipText}`,
    before,
    after: {
      ...updated,
      ...(rateChanged ? { rateEffectiveFrom: effectiveFrom } : {}),
      ...(tipChanged ? { tipPercentEffectiveFrom: tipFrom } : {}),
    },
  });

  return NextResponse.json({ success: true, removedShifts });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.EMPLOYEES_DELETE))) return forbidden();
  const { id } = await params;
  const tenantId = session.user.tenantId;

  const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
  if (!employee) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Con historial no se borra: sus horas y pagos sostienen reportes ya entregados y el reparto
  // de propinas de los demás. Comprobar y borrar van juntos, todo o nada.
  let history: string[];
  try {
    history = await serialTransaction(tenantId, async (tx) => {
      const where = { employeeId: id, tenantId };
      const counts: Array<[string, number]> = [
        ["horas registradas", await tx.timeEntry.count({ where })],
        ["propinas", await tx.tipDistribution.count({ where })],
        ["ajustes de pago", await tx.payAdjustment.count({ where })],
        ["resultados de concurso", await tx.contestItemResult.count({ where })],
        ["bonos de concurso", await tx.contestBonus.count({ where })],
      ];
      const found = counts.filter(([, n]) => n > 0).map(([label]) => label);
      if (found.length > 0) return found;

      // El orden importa: estas claves foráneas no tienen onDelete: Cascade en el schema.
      await tx.scheduleShift.deleteMany({ where: { employeeId: id } });
      await tx.user.deleteMany({ where });
      await tx.employee.delete({ where: { id } });
      return [];
    });
  } catch (err) {
    console.error("[admin/employees DELETE]", err);
    return NextResponse.json(
      { error: "No se pudo eliminar al empleado. No se borró ningún dato." },
      { status: 500 }
    );
  }
  if (history.length > 0) {
    return NextResponse.json(
      {
        error: `No se puede eliminar a "${employee.name}": tiene ${history.join(", ")}. Desactívalo para conservar su historial.`,
      },
      { status: 409 }
    );
  }

  await logAudit(req, session, {
    action: "DELETE",
    module: "EMPLOYEES",
    entityId: id,
    entityLabel: employee.name,
    description: `Eliminó al empleado "${employee.name}" (sin horas ni pagos registrados)`,
    before: employee,
  });

  return NextResponse.json({ success: true });
}
