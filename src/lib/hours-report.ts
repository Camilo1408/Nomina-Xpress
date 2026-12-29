// Reporte de horas trabajadas por empleado y día. Funciones puras (sin Prisma): el PDF y el
// Excel parten de aquí, así que muestran los mismos turnos y los mismos totales.

import { z } from "zod";
import { colombianHolidayName, dateFromString } from "@/lib/holidays";
import { flattenEntryShifts, formatTime12, type DailyShift, type ShiftRange } from "@/lib/shift-times";
import { isCalendarDate } from "@/lib/time-entry-rules";

/** Un año, incluido el bisiesto. */
export const MAX_REPORT_DAYS = 366;

/**
 * Filas (empleado y día) que admite el PDF. Medido el 28/12/2026: 3.680 filas (40 personas,
 * 3 meses) tardan 12 s en generarse; el Excel, 0,3 s. Por encima se ofrece el Excel.
 */
export const MAX_PDF_ROWS = 4_000;
export const PDF_TOO_LONG_ERROR =
  "El reporte es demasiado largo para un PDF. Elige menos días o un empleado, o descárgalo en Excel.";
export const fitsInPdf = (report: HoursReport) => report.employees.reduce((n, e) => n + e.days.length, 0) <= MAX_PDF_ROWS;

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

export interface HoursEntryInput extends DailyShift {
  employeeId: string;
  employee: { name: string };
  date: string;
  isSpecial: boolean;
}

/** Festivo propio del restaurante (`Holiday`); `year: null` se repite cada año. */
export interface CustomHoliday {
  name: string;
  month: number;
  day: number;
  year: number | null;
}

export interface HoursShift {
  /** "HH:mm" en hora de Colombia. */
  start: string;
  /** null = turno sin salida registrada. */
  end: string | null;
  /** La salida cae en la madrugada del día siguiente. */
  nextDay: boolean;
}

export interface HoursDay {
  date: string;
  weekday: string;
  /** En orden de entrada: el primero es el Turno 1. */
  shifts: HoursShift[];
  hours: number;
  isSpecial: boolean;
  /** "Normal", "Domingo", "Festivo: Navidad", "Domingo y festivo: …". */
  dayLabel: string;
}

export interface HoursEmployee {
  employeeId: string;
  name: string;
  days: HoursDay[];
  daysWorked: number;
  normalHours: number;
  specialHours: number;
  totalHours: number;
  /** Turnos sin salida: se listan, pero no suman horas. */
  openShifts: number;
}

export interface HoursReport {
  employees: HoursEmployee[];
}

const bogota = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function bogotaParts(d: Date) {
  const p = Object.fromEntries(bogota.formatToParts(d).map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function toShift(date: string, { checkIn, checkOut }: ShiftRange): HoursShift {
  const out = checkOut && bogotaParts(checkOut);
  return { start: bogotaParts(checkIn).time, end: out ? out.time : null, nextDay: !!out && out.date > date };
}

export function formatShift(s: HoursShift): string {
  if (!s.end) return `${formatTime12(s.start)} – Sin salida`;
  return `${formatTime12(s.start)} – ${formatTime12(s.end)}${s.nextDay ? " (+1 día)" : ""}`;
}

/**
 * Manda la marca guardada en los registros, que es con la que se paga: el calendario solo
 * le pone nombre. Un día sin la marca es normal aunque caiga en domingo.
 */
function dayLabel(date: string, isSpecial: boolean, holidays: CustomHoliday[]): string {
  if (!isSpecial) return "Normal";
  const day = dateFromString(date);
  const [y, m, d] = date.split("-").map(Number);
  const holiday =
    colombianHolidayName(day) ??
    holidays.find((f) => f.month === m && f.day === d && (f.year === null || f.year === y))?.name;
  if (day.getUTCDay() === 0) return holiday ? `Domingo y festivo: ${holiday}` : "Domingo";
  return holiday ? `Festivo: ${holiday}` : "Festivo";
}

export function aggregateHoursReport(entries: HoursEntryInput[], holidays: CustomHoliday[] = []): HoursReport {
  const byEmployee = new Map<string, { name: string; days: Map<string, HoursEntryInput[]> }>();
  for (const e of entries) {
    const emp = byEmployee.get(e.employeeId) ?? { name: e.employee.name, days: new Map<string, HoursEntryInput[]>() };
    emp.days.set(e.date, [...(emp.days.get(e.date) ?? []), e]);
    byEmployee.set(e.employeeId, emp);
  }

  const employees = [...byEmployee].map(([employeeId, { name, days }]): HoursEmployee => {
    // Milisegundos enteros, como la nómina: el orden de los registros no mueve el total.
    let normalMs = 0;
    let specialMs = 0;
    let openShifts = 0;

    const list = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, dayEntries]): HoursDay => {
      const ranges = dayEntries
        .flatMap((e) => flattenEntryShifts(e).map((r) => ({ ...r, isSpecial: e.isSpecial })))
        .sort((a, b) => a.checkIn.getTime() - b.checkIn.getTime());
      let dayMs = 0;
      for (const r of ranges) {
        if (!r.checkOut) {
          openShifts++;
          continue;
        }
        const ms = Math.max(0, r.checkOut.getTime() - r.checkIn.getTime());
        dayMs += ms;
        if (r.isSpecial) specialMs += ms;
        else normalMs += ms;
      }
      const isSpecial = dayEntries.some((e) => e.isSpecial);
      return {
        date,
        weekday: WEEKDAYS[dateFromString(date).getUTCDay()],
        shifts: ranges.map((r) => toShift(date, r)),
        hours: dayMs / MS_PER_HOUR,
        isSpecial,
        dayLabel: dayLabel(date, isSpecial, holidays),
      };
    });

    return {
      employeeId, name, days: list, daysWorked: list.length, openShifts,
      normalHours: normalMs / MS_PER_HOUR,
      specialHours: specialMs / MS_PER_HOUR,
      totalHours: (normalMs + specialMs) / MS_PER_HOUR,
    };
  });

  return { employees: employees.sort((a, b) => a.name.localeCompare(b.name, "es")) };
}

const paramsSchema = z
  .object({
    from: z.string({ error: "Debes indicar las fechas Desde y Hasta" }).refine(isCalendarDate, "Fecha Desde inválida"),
    to: z.string({ error: "Debes indicar las fechas Desde y Hasta" }).refine(isCalendarDate, "Fecha Hasta inválida"),
    employeeId: z.string().max(100).optional(),
  })
  .refine(({ from, to }) => from <= to, "La fecha Desde no puede ser posterior a Hasta")
  .refine(
    ({ from, to }) => (Date.parse(to) - Date.parse(from)) / MS_PER_DAY < MAX_REPORT_DAYS,
    "El reporte admite como máximo un año. Elige un rango más corto."
  );

export type HoursReportParams = { from: string; to: string; employeeId?: string };

export function parseHoursReportParams(
  params: URLSearchParams
): ({ ok: true } & HoursReportParams) | { ok: false; error: string } {
  const result = paramsSchema.safeParse({
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    employeeId: params.get("employeeId") || undefined,
  });
  if (!result.success) return { ok: false, error: result.error.issues[0].message };
  const { from, to, employeeId } = result.data;
  return { ok: true, from, to, employeeId };
}

/** "horas_ana-perez_2026-12-01_2026-12-15.pdf"; sin empleado filtrado, sin su nombre. */
export function hoursReportFilename(period: { from: string; to: string }, ext: "pdf" | "xlsx", employeeName?: string): string {
  const slug = (employeeName ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `horas_${slug ? `${slug}_` : ""}${period.from}_${period.to}.${ext}`;
}
