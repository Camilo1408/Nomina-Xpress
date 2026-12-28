import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getPeriodForDate, TipCalculationError } from "@/lib/tips";
import { computeTipsForDate, persistTipCalculation } from "@/lib/recalculate-tips";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

const createSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalAmount: z.number().positive(),
  notes: z.string().optional(),
});

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIPS_VIEW))) return forbidden();

  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  const tenantId = session.user.tenantId;

  const entries = await prisma.tipEntry.findMany({
    where: {
      tenantId,
      ...(from && to ? { date: { gte: from, lte: to } } : {}),
    },
    include: {
      distributions: {
        include: { employee: { select: { id: true, name: true } } },
        orderBy: { amount: "desc" },
      },
      // Desglose de lo reservado por cada ítem de concurso ese día, para que en
      // la pantalla de propinas se vea de dónde sale cada peso descontado.
      contestReserves: {
        where: { status: "RESERVADA" },
        select: {
          id: true,
          contestItemId: true,
          percent: true,
          amount: true,
          contestItem: { select: { name: true, contest: { select: { name: true } } } },
        },
      },
    },
    orderBy: { date: "desc" },
  });

  return NextResponse.json({ entries });
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIPS_CREATE))) return forbidden();

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: { message: "Datos inválidos", details: parsed.error.flatten() } }, { status: 400 });
  }

  const { date, totalAmount, notes } = parsed.data;
  const tenantId = session.user.tenantId;

  const { periodStart, periodEnd } = getPeriodForDate(date);

  // Leer las horas y guardar el reparto van en la misma transacción: si no, unas horas
  // registradas a la vez podrían quedar fuera del reparto del día.
  let result;
  try {
    result = await serialTransaction(tenantId, async (tx) => {
      const existing = await tx.tipEntry.findUnique({ where: { tenantId_date: { tenantId, date } }, select: { id: true } });
      if (existing) return null;

      // Horas del día por empleado + porcentajes de concursos activos que reservan
      // sobre este día. Un solo punto de entrada, compartido con el recálculo.
      const { calc } = await computeTipsForDate(tenantId, date, totalAmount, tx);
      const created = await tx.tipEntry.create({
        data: {
          tenantId,
          date,
          totalAmount,
          menaje: calc.menaje,
          netAmount: calc.netAmount,
          contestReserved: calc.contestReserved,
          periodStart,
          periodEnd,
          notes: notes ?? null,
        },
      });
      await persistTipCalculation(tx, {
        tenantId,
        tipEntryId: created.id,
        date,
        calc,
        reason: `Registro de propinas del ${date}`,
      });
      const entry = await tx.tipEntry.findUniqueOrThrow({
        where: { id: created.id },
        include: {
          distributions: {
            include: { employee: { select: { id: true, name: true } } },
            orderBy: { amount: "desc" },
          },
        },
      });
      return { calc, entry };
    });
  } catch (err) {
    if (err instanceof TipCalculationError) {
      return NextResponse.json({ error: { message: err.message } }, { status: 400 });
    }
    throw err;
  }
  if (!result) {
    return NextResponse.json({ error: { message: `Ya existe un registro de propinas para ${date}` } }, { status: 409 });
  }
  const { calc, entry } = result;

  const reservaTexto =
    calc.contestReserved > 0
      ? `, reservando ${calc.contestReserved} para ${calc.contestReserves.length} ítem(s) de concurso`
      : "";

  await logAudit(req, session, {
    action: "CREATE",
    module: "TIPS",
    entityId: entry.id,
    entityLabel: `Propinas ${date}`,
    description: `Registró propinas del ${date} por un total de ${totalAmount}, distribuidas a ${entry.distributions.length} empleado(s)${reservaTexto}`,
    after: {
      date,
      totalAmount,
      menaje: calc.menaje,
      contestReserved: calc.contestReserved,
      netAmount: calc.netAmount,
      notes,
    },
  });

  return NextResponse.json({ entry }, { status: 201 });
}
