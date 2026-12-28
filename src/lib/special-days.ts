import "server-only";
import { prisma } from "@/lib/db";
import { dateFromString, isColombianHoliday } from "@/lib/holidays";
import type { Holiday, Prisma } from "@/generated/prisma";

/**
 * Versión tenant-aware de `isSpecialDay`. Un día es especial si es:
 *   1. Domingo, o
 *   2. Festivo NACIONAL colombiano (librería `date-holidays`), o
 *   3. Festivo PERSONALIZADO del cliente registrado en la tabla `Holiday`
 *      (coincidencia por mes/día, con `year = null` recurrente o `year` puntual).
 *
 * Es la fuente de verdad que se persiste en `TimeEntry.isSpecial` al crear/editar
 * turnos. Recibe la fecha como "YYYY-MM-DD".
 */
export async function isSpecialDayForTenant(
  tenantId: string,
  dateStr: string,
  db: Prisma.TransactionClient = prisma
): Promise<boolean> {
  const date = dateFromString(dateStr);
  // Domingo o festivo nacional: resolución síncrona, sin tocar la BD.
  if (date.getUTCDay() === 0 || isColombianHoliday(date)) return true;

  // Festivo personalizado del cliente.
  const [year, month, day] = dateStr.split("-").map(Number);
  const custom = await db.holiday.findFirst({
    where: {
      tenantId,
      month,
      day,
      OR: [{ year: null }, { year }],
    },
    select: { id: true },
  });
  return custom !== null;
}

/**
 * Recalcula `TimeEntry.isSpecial` para un conjunto de fechas. Se llama en la MISMA
 * transacción que crea, edita o elimina el festivo: de eso depende la tarifa con que se
 * pagan los turnos YA registrados, y a medias quedarían unos días pagados como especiales
 * y otros no.
 */
export async function recalculateSpecialForDates(
  tx: Prisma.TransactionClient,
  tenantId: string,
  dates: string[]
): Promise<number> {
  let affected = 0;
  for (const date of new Set(dates)) {
    const isSpecial = await isSpecialDayForTenant(tenantId, date, tx);
    const res = await tx.timeEntry.updateMany({ where: { tenantId, date }, data: { isSpecial } });
    affected += res.count;
  }
  return affected;
}

/**
 * Devuelve las fechas concretas ("YYYY-MM-DD") con turnos registrados que se ven
 * afectadas por un festivo, para recalcular su `isSpecial`:
 *   - Festivo puntual (year != null): la única fecha exacta.
 *   - Festivo recurrente (year == null): todas las fechas con turnos cuyo mes/día
 *     coincidan, en cualquier año.
 */
export async function affectedDatesForHoliday(
  tenantId: string,
  holiday: Pick<Holiday, "year" | "month" | "day">,
  db: Prisma.TransactionClient = prisma
): Promise<string[]> {
  const mm = String(holiday.month).padStart(2, "0");
  const dd = String(holiday.day).padStart(2, "0");

  if (holiday.year !== null) {
    return [`${holiday.year}-${mm}-${dd}`];
  }

  const rows = await db.timeEntry.findMany({
    where: { tenantId, date: { endsWith: `-${mm}-${dd}` } },
    select: { date: true },
    distinct: ["date"],
  });
  return rows.map((r) => r.date);
}
