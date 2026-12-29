import "server-only";

// Solo servidor: carga los registros con los mismos filtros de la pantalla Registro de Horas.
// Por eso incluye a quien trabajó en el rango aunque hoy esté retirado (RN-23).
import { prisma } from "@/lib/db";
import { aggregateHoursReport, type HoursReport, type HoursReportParams } from "@/lib/hours-report";

export async function fetchHoursReport(tenantId: string, { from, to, employeeId }: HoursReportParams): Promise<HoursReport> {
  const [entries, holidays] = await Promise.all([
    prisma.timeEntry.findMany({
      where: { tenantId, date: { gte: from, lte: to }, ...(employeeId ? { employeeId } : {}) },
      select: {
        employeeId: true, date: true, checkIn: true, checkOut: true, checkIn2: true, checkOut2: true, isSpecial: true,
        employee: { select: { name: true } },
      },
    }),
    prisma.holiday.findMany({ where: { tenantId }, select: { name: true, month: true, day: true, year: true } }),
  ]);
  return aggregateHoursReport(entries, holidays);
}
