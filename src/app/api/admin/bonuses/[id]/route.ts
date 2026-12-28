import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { bonusInputSchema, quincenaDate } from "@/lib/bonus-validation";
import { saveFixedItemVersion } from "@/lib/fixed-item-service";
import { configOfRow, quincenaStart, wasActiveBefore } from "@/lib/fixed-items";
import { serialTransaction } from "@/lib/serial-transaction";
import { todayColombia } from "@/lib/utils";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

// Schema parcial para toggles ligeros (activar/desactivar) sin reenviar todo el bono.
const patchSchema = z.object({ active: z.boolean(), effectiveFrom: quincenaDate.optional() });

// PUT — editar bono completo.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.BONUSES_EDIT))) return forbidden();
  const { id } = await params;
  const tenantId = session.user.tenantId;

  const existing = await prisma.bonus.findFirst({ where: { id, tenantId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = bonusInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const data = parsed.data;

  const empIds = [...new Set(data.assignments.map((a) => a.employeeId))];
  if (empIds.length > 0) {
    const valid = await prisma.employee.count({
      where: { id: { in: empIds }, tenantId },
    });
    if (valid !== empIds.length) {
      return NextResponse.json(
        { error: { message: "Uno o más empleados no pertenecen a este restaurante" } },
        { status: 400 }
      );
    }
  }

  const needsAssignments =
    data.assignmentType === "SPECIFIC" || data.valueType === "PER_EMPLOYEE";

  // Reemplazo total de asignaciones para reflejar el estado del formulario.
  const effectiveFrom = await serialTransaction(tenantId, async (tx) => {
    const before = await tx.bonus.findUniqueOrThrow({ where: { id }, include: { assignments: { where: { active: true } } } });
    await tx.bonus.update({
      where: { id },
      data: {
        name: data.name,
        description: data.description ?? null,
        valueType: data.valueType,
        amount: data.valueType === "STANDARD" ? (data.amount ?? 0) : 0,
        assignmentType: data.assignmentType,
        frequency: data.frequency,
        monthlyMode: data.frequency === "MONTHLY" ? data.monthlyMode ?? null : null,
        active: data.active ?? before.active,
      },
    });
    await tx.bonusAssignment.deleteMany({ where: { bonusId: id } });
    if (needsAssignments && empIds.length > 0) {
      await tx.bonusAssignment.createMany({
        data: data.assignments.map((a) => ({
          tenantId,
          bonusId: id,
          employeeId: a.employeeId,
          amount: data.valueType === "PER_EMPLOYEE" ? a.amount ?? null : null,
        })),
      });
    }
    const after = await tx.bonus.findUniqueOrThrow({ where: { id }, include: { assignments: true } });
    return saveFixedItemVersion(tx, "BONUS", {
      tenantId, itemId: id, previous: configOfRow(before), next: configOfRow(after), effectiveFrom: data.effectiveFrom, userId: session.user.id,
    });
  });

  await logAudit(req, session, {
    action: "UPDATE",
    module: "BONUSES",
    entityId: id,
    entityLabel: data.name,
    description: `Editó el bono "${existing.name}"${effectiveFrom ? `, desde la quincena del ${effectiveFrom}` : ""}`,
    before: { name: existing.name, amount: existing.amount, valueType: existing.valueType, assignmentType: existing.assignmentType, frequency: existing.frequency, active: existing.active },
    after: { name: data.name, amount: data.amount, valueType: data.valueType, assignmentType: data.assignmentType, frequency: data.frequency, ...(effectiveFrom ? { effectiveFrom } : {}) },
  });

  return NextResponse.json({ success: true });
}

// PATCH — activar/desactivar bono sin reenviar el formulario. Solo full admin.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.BONUSES_EDIT))) return forbidden();
  const { id } = await params;
  const tenantId = session.user.tenantId;

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const change = await serialTransaction(tenantId, async (tx) => {
    const row = await tx.bonus.findFirst({ where: { id, tenantId }, include: { assignments: { where: { active: true } } } });
    if (!row) return null;
    await tx.bonus.update({ where: { id }, data: { active: parsed.data.active } });
    const previous = configOfRow(row);
    const effectiveFrom = await saveFixedItemVersion(tx, "BONUS", {
      tenantId, itemId: id, previous, next: { ...previous, active: parsed.data.active },
      effectiveFrom: parsed.data.effectiveFrom, userId: session.user.id,
    });
    return { existing: row, effectiveFrom };
  });
  if (!change) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { existing, effectiveFrom } = change;

  await logAudit(req, session, {
    action: parsed.data.active ? "ACTIVATE" : "DEACTIVATE",
    module: "BONUSES",
    entityId: id,
    entityLabel: existing.name,
    description: `${parsed.data.active ? "Activó" : "Desactivó"} el bono "${existing.name}"${effectiveFrom ? `, desde la quincena del ${effectiveFrom}` : ""}`,
    before: { active: existing.active },
    after: { active: parsed.data.active, ...(effectiveFrom ? { effectiveFrom } : {}) },
  });

  return NextResponse.json({ success: true });
}

// DELETE — eliminar bono. Solo si ninguna quincena anterior a la actual lo aplicó: los
// reportes se recalculan, así que borrarlo cambiaría lo que ya se pagó. Para eso se desactiva.
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.BONUSES_DELETE))) return forbidden();
  const { id } = await params;
  const tenantId = session.user.tenantId;

  const outcome = await serialTransaction(tenantId, async (tx) => {
    const row = await tx.bonus.findFirst({ where: { id, tenantId }, include: { versions: true } });
    if (!row) return "NOT_FOUND" as const;
    if (wasActiveBefore(row.versions, quincenaStart(todayColombia()), row)) return "HAS_HISTORY" as const;
    await tx.bonus.delete({ where: { id } });
    return { id: row.id, name: row.name, amount: row.amount, valueType: row.valueType, assignmentType: row.assignmentType, frequency: row.frequency, active: row.active };
  });
  if (outcome === "NOT_FOUND") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (outcome === "HAS_HISTORY") {
    return NextResponse.json(
      { error: { message: "Este bono ya se aplicó en quincenas anteriores y eliminarlo cambiaría esos reportes. Desactívalo desde la quincena que quieras." } },
      { status: 409 }
    );
  }
  const existing = outcome;

  await logAudit(req, session, {
    action: "DELETE",
    module: "BONUSES",
    entityId: id,
    entityLabel: existing.name,
    description: `Eliminó el bono "${existing.name}"`,
    before: existing,
  });

  return NextResponse.json({ success: true });
}
