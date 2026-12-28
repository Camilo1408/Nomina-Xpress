import type { Prisma } from "@/generated/prisma";
import {
  dayShiftsOverlap,
  hasInternalOverlap,
  MAX_DAILY_HOURS,
  shiftDay,
  sumDailyHours,
  type DailyShift,
} from "@/lib/shift-times";

/** Texto que JavaScript entiende como fecha y hora; evita guardar o comparar un `Invalid Date`. */
export const isDateTime = (value: string) => !Number.isNaN(Date.parse(value));

/** "YYYY-MM-DD" que existe en el calendario: 2026-02-31 cumple el formato, pero no existe. */
export const isCalendarDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && isDateTime(`${value}T00:00:00Z`) && shiftDay(value, 0) === value;

export type TimeEntryConflict = { error: string; status: 400 | 409 };

export const OVERLAP_ERROR =
  "El horario ingresado se superpone con un turno ya registrado para este empleado.";
export const INTERNAL_OVERLAP_ERROR = "El segundo turno se superpone con el primero.";

/**
 * Reglas de un registro frente a los demás del mismo empleado. Una sola función para crear y
 * editar: cuando cada ruta tenía su copia, la de editar no revisaba los solapes.
 *
 * Mira también el día anterior y el siguiente porque un turno puede terminar a las 2:00 a. m.
 * Llamar dentro de `serialTransaction`, en la misma transacción que guarda.
 */
export async function findTimeEntryConflict(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    employeeId: string;
    date: string;
    shift: DailyShift;
    /** Registro que se edita: no compite consigo mismo. */
    excludeId?: string;
    /** El registro llega a un día donde no estaba (alta, o cambio de fecha o empleado). */
    entersDay: boolean;
  }
): Promise<TimeEntryConflict | null> {
  const { tenantId, employeeId, date, shift, excludeId, entersDay } = params;

  if (hasInternalOverlap(date, shift)) return { error: INTERNAL_OVERLAP_ERROR, status: 400 };

  const nearby = await tx.timeEntry.findMany({
    where: {
      tenantId,
      employeeId,
      date: { in: [shiftDay(date, -1), date, shiftDay(date, 1)] },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { date: true, checkIn: true, checkOut: true, checkIn2: true, checkOut2: true },
  });
  const sameDay = nearby.filter((e) => e.date === date);

  if (entersDay && sameDay.length >= 2) {
    return {
      error: "El empleado ya tiene 2 registros para este día. El máximo permitido son 2 turnos diarios.",
      status: 409,
    };
  }

  if (nearby.some((other) => dayShiftsOverlap(date, shift, other.date, other))) {
    return { error: OVERLAP_ERROR, status: 409 };
  }

  const dailyTotal = sumDailyHours([...sameDay, shift]);
  if (dailyTotal > MAX_DAILY_HOURS) {
    return {
      error: `El total de horas del día para este empleado superaría el máximo de ${MAX_DAILY_HOURS} h (quedaría en ${dailyTotal.toFixed(1)} h).`,
      status: 409,
    };
  }
  return null;
}
