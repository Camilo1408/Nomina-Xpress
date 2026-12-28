import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { computeTipsForDate, persistTipCalculation } from "@/lib/recalculate-tips";
import { TipCalculationError } from "@/lib/tips";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

const updateSchema = z.object({
  totalAmount: z.number().positive(),
  notes: z.string().optional().nullable(),
});

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIPS_EDIT))) return forbidden();

  const { id } = await params;
  const tenantId = session.user.tenantId;

  const existing = await prisma.tipEntry.findFirst({ where: { id, tenantId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: { message: "Datos inválidos" } }, { status: 400 });
  }

  const { totalAmount, notes } = parsed.data;

  // Recalcula con el nuevo total, respetando las reservas de concurso del día.
  // Si el total nuevo no alcanza para cubrir el menaje más lo ya congelado por un
  // concurso finalizado, computeTipsForDate lanza y la edición se rechaza en vez
  // de dejar un neto negativo.
  let result;
  try {
    result = await serialTransaction(tenantId, async (tx) => {
      const { calc } = await computeTipsForDate(tenantId, existing.date, totalAmount, tx);
      await tx.tipEntry.update({ where: { id }, data: { totalAmount, notes: notes ?? null } });
      await persistTipCalculation(tx, {
        tenantId,
        tipEntryId: id,
        date: existing.date,
        calc,
        reason: `Edición de las propinas del ${existing.date}`,
      });
      const fresh = await tx.tipEntry.findUniqueOrThrow({
        where: { id },
        include: {
          distributions: {
            include: { employee: { select: { id: true, name: true } } },
            orderBy: { amount: "desc" },
          },
        },
      });
      return { calc, fresh };
    });
  } catch (err) {
    if (err instanceof TipCalculationError) {
      return NextResponse.json({ error: { message: err.message } }, { status: 400 });
    }
    throw err;
  }
  const { calc, fresh } = result;

  await logAudit(req, session, {
    action: "UPDATE",
    module: "TIPS",
    entityId: id,
    entityLabel: `Propinas ${existing.date}`,
    description: `Editó las propinas del ${existing.date}: total ${existing.totalAmount} → ${totalAmount}`,
    before: {
      totalAmount: existing.totalAmount,
      menaje: existing.menaje,
      contestReserved: existing.contestReserved,
      netAmount: existing.netAmount,
      notes: existing.notes,
    },
    after: {
      totalAmount,
      menaje: calc.menaje,
      contestReserved: calc.contestReserved,
      netAmount: calc.netAmount,
      notes,
    },
  });

  return NextResponse.json({ entry: fresh });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIPS_DELETE))) return forbidden();

  const { id } = await params;
  const tenantId = session.user.tenantId;

  const existing = await prisma.tipEntry.findFirst({ where: { id, tenantId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await prisma.tipEntry.delete({ where: { id } });

  await logAudit(req, session, {
    action: "DELETE",
    module: "TIPS",
    entityId: id,
    entityLabel: `Propinas ${existing.date}`,
    description: `Eliminó las propinas del ${existing.date} (total ${existing.totalAmount})`,
    before: existing,
  });

  return NextResponse.json({ ok: true });
}
