import { describe, expect, it } from "vitest";
import {
  aggregateHoursReport, formatShift, hoursReportFilename, MAX_REPORT_DAYS, parseHoursReportParams, type HoursEntryInput,
} from "@/lib/hours-report";
import { calculatePayroll } from "@/lib/payroll";

/** Hora de Colombia en un día; `+1` para la madrugada del día siguiente. */
const h = (date: string, time: string) => new Date(`${date}T${time}:00-05:00`);
const registro = (date: string, de: string, a: string | null, extra: Partial<HoursEntryInput> = {}): HoursEntryInput => ({
  employeeId: "ana", employee: { name: "Ana" }, date, checkIn: h(date, de), checkOut: a ? h(date, a) : null,
  checkIn2: null, checkOut2: null, isSpecial: false, ...extra,
});
const parametros = (q: string) => parseHoursReportParams(new URLSearchParams(q));

describe("reporte de horas: días y turnos", () => {
  it("un turno partido guardado en dos registros queda en un solo día, en orden de entrada", () => {
    const [ana] = aggregateHoursReport([
      registro("2026-12-21", "18:10", "22:15"),
      registro("2026-12-21", "12:10", "15:00"),
    ]).employees;
    expect(ana.days).toHaveLength(1);
    expect(ana.days[0].shifts.map(formatShift)).toEqual(["12:10 p. m. – 3:00 p. m.", "6:10 p. m. – 10:15 p. m."]);
    expect(ana.days[0].hours).toBeCloseTo(6 + 55 / 60, 10);
    expect(ana.daysWorked).toBe(1);
  });

  it("también lee el segundo tramo guardado en el mismo registro", () => {
    const [ana] = aggregateHoursReport([
      registro("2026-12-21", "08:00", "12:00", { checkIn2: h("2026-12-21", "14:00"), checkOut2: h("2026-12-21", "17:00") }),
    ]).employees;
    expect(ana.days[0].shifts).toHaveLength(2);
    expect(ana.totalHours).toBe(7);
  });

  it("ordena los empleados por nombre y los días del más antiguo al más reciente", () => {
    const otro = { employeeId: "z", employee: { name: "Álvaro" } };
    const { employees } = aggregateHoursReport([
      registro("2026-12-22", "08:00", "10:00"), registro("2026-12-21", "08:00", "10:00"),
      registro("2026-12-21", "08:00", "10:00", otro),
    ]);
    expect(employees.map((e) => e.name)).toEqual(["Álvaro", "Ana"]);
    expect(employees[1].days.map((d) => d.date)).toEqual(["2026-12-21", "2026-12-22"]);
  });

  it("dos empleados con el mismo nombre no se mezclan", () => {
    const { employees } = aggregateHoursReport([
      registro("2026-12-21", "08:00", "10:00"), registro("2026-12-21", "08:00", "11:00", { employeeId: "ana-2" }),
    ]);
    expect(employees.map((e) => e.totalHours).sort()).toEqual([2, 3]);
  });

  it("[LIM] una salida de madrugada se cuenta en el día de inicio y se señala", () => {
    const [ana] = aggregateHoursReport([
      registro("2026-12-21", "19:00", null, { checkOut: h("2026-12-22", "01:00") }),
    ]).employees;
    expect(formatShift(ana.days[0].shifts[0])).toBe("7:00 p. m. – 1:00 a. m. (+1 día)");
    expect(ana.totalHours).toBe(6);
  });

  it("un turno sin salida se muestra, no suma y queda contado", () => {
    const [ana] = aggregateHoursReport([registro("2026-12-21", "08:00", null), registro("2026-12-22", "08:00", "10:00")]).employees;
    expect(formatShift(ana.days[0].shifts[0])).toBe("8:00 a. m. – Sin salida");
    expect(ana.openShifts).toBe(1);
    expect(ana.totalHours).toBe(2);
  });
});

describe("reporte de horas: tipo de día", () => {
  const tipo = (date: string, isSpecial: boolean, propios: Parameters<typeof aggregateHoursReport>[1] = []) =>
    aggregateHoursReport([registro(date, "08:00", "10:00", { isSpecial })], propios).employees[0].days[0].dayLabel;

  it("distingue normal, domingo, festivo nacional y festivo del restaurante", () => {
    expect(tipo("2026-12-21", false)).toBe("Normal");
    expect(tipo("2026-12-27", true)).toBe("Domingo");
    expect(tipo("2026-12-25", true)).toBe("Festivo: Navidad");
    expect(tipo("2026-12-22", true, [{ name: "Feria", month: 12, day: 22, year: null }])).toBe("Festivo: Feria");
    expect(tipo("2026-12-27", true, [{ name: "Feria", month: 12, day: 27, year: 2026 }])).toBe("Domingo y festivo: Feria");
  });

  it("[NEG] el festivo puntual de otro año no se usa, y sin nombre conocido dice Festivo", () => {
    expect(tipo("2026-12-22", true, [{ name: "Feria", month: 12, day: 22, year: 2025 }])).toBe("Festivo");
  });

  it("manda la marca guardada, que es con la que se paga", () => {
    expect(tipo("2026-12-27", false)).toBe("Normal");
  });

  it("[RN-01] las horas normales y especiales son las mismas de la nómina", () => {
    const entradas = [
      registro("2026-12-21", "08:07", "12:20"), registro("2026-12-25", "13:10", "22:15", { isSpecial: true }),
      registro("2026-12-27", "12:10", "15:01", { isSpecial: true }), registro("2026-12-28", "08:00", null),
    ];
    const [ana] = aggregateHoursReport(entradas).employees;
    const nomina = calculatePayroll(
      { id: "ana", name: "Ana", hourlyRateNormal: 1, hourlyRateSpecial: 1 } as unknown as Parameters<typeof calculatePayroll>[0],
      entradas as unknown as Parameters<typeof calculatePayroll>[1], [],
    );
    expect(ana.normalHours).toBeCloseTo(nomina.normalHours, 2);
    expect(ana.specialHours).toBeCloseTo(nomina.specialHours, 2);
    expect(ana.totalHours).toBeCloseTo(ana.normalHours + ana.specialHours, 10);
  });
});

describe("reporte de horas: filtros", () => {
  it("acepta el rango, con o sin empleado", () => {
    expect(parametros("from=2026-12-01&to=2026-12-28")).toEqual({ ok: true, from: "2026-12-01", to: "2026-12-28", employeeId: undefined });
    expect(parametros("from=2026-12-01&to=2026-12-01&employeeId=x")).toMatchObject({ ok: true, employeeId: "x" });
    expect(parametros("from=2026-12-01&to=2026-12-01&employeeId=")).toMatchObject({ ok: true, employeeId: undefined });
  });

  it("[NEG] rechaza fechas ausentes, inexistentes, invertidas y rangos demasiado largos", () => {
    for (const q of ["", "from=2026-12-01", "from=2026-02-31&to=2026-03-01", "from=2026-12-02&to=2026-12-01"]) {
      expect(parametros(q).ok, q).toBe(false);
    }
    expect(MAX_REPORT_DAYS).toBe(366);
    expect(parametros("from=2028-01-01&to=2028-12-31").ok).toBe(true); // 366 días
    expect(parametros("from=2027-01-01&to=2028-01-02").ok).toBe(false); // 367
  });

  it("el nombre del archivo lleva el empleado filtrado, sin tildes ni signos", () => {
    const p = { from: "2026-12-01", to: "2026-12-28" };
    expect(hoursReportFilename(p, "pdf")).toBe("horas_2026-12-01_2026-12-28.pdf");
    expect(hoursReportFilename(p, "xlsx", 'José "Ñoño" Díaz')).toBe("horas_jose-nono-diaz_2026-12-01_2026-12-28.xlsx");
  });
});
