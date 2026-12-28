import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { PERMISSIONS } from "@/lib/permission-keys";
import { sessionCan } from "@/lib/get-permissions";
import { affectedDatesForHoliday, recalculateSpecialForDates } from "@/lib/special-days";
import { isValidCalendarDate } from "@/lib/holidays";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

const createSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    year: z.number().int().min(2000).max(2100).nullable().default(null),
  })
  .refine((v) => isValidCalendarDate(v.month, v.day, v.year), {
    message: "La fecha no es válida",
    path: ["day"],
  });

export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.HOLIDAYS_VIEW))) return forbidden();
  const holidays = await prisma.holiday.findMany({
    where: { tenantId: session.user.tenantId },
    orderBy: [{ month: "asc" }, { day: "asc" }],
  });
  return NextResponse.json(holidays);
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.HOLIDAYS_CREATE))) return forbidden();
  const { tenantId } = session.user;

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const { name, month, day, year } = parsed.data;

  // Festivo y turnos van juntos. La unicidad se revisa dentro: SQLite no la aplica cuando
  // `year` es nulo, y dos altas simultáneas crearían el mismo festivo anual dos veces.
  const result = await serialTransaction(tenantId, async (tx) => {
    const exists = await tx.holiday.findFirst({ where: { tenantId, year, month, day }, select: { id: true } });
    if (exists) return null;
    const holiday = await tx.holiday.create({ data: { tenantId, name, month, day, year } });
    // Recálculo retroactivo: marca como especiales los turnos ya registrados en
    // las fechas que este festivo cubre.
    const dates = await affectedDatesForHoliday(tenantId, holiday, tx);
    return { holiday, recalculated: await recalculateSpecialForDates(tx, tenantId, dates) };
  });
  if (!result) {
    return NextResponse.json(
      { error: "Ya existe un festivo registrado para esa fecha" },
      { status: 409 }
    );
  }
  const { holiday, recalculated } = result;

  await logAudit(req, session, {
    action: "CREATE",
    module: "HOLIDAYS",
    entityId: holiday.id,
    entityLabel: name,
    description: `Registró el festivo "${name}" (${year ?? "cada año"}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}). ${recalculated} turno(s) recalculado(s).`,
    after: { name, month, day, year },
  });

  return NextResponse.json({ ...holiday, recalculated }, { status: 201 });
}
