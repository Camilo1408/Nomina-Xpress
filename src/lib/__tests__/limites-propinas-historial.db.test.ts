// Casos que las pruebas de mutación mostraron sin comprobar: se podía cambiar el código y
// ninguna prueba fallaba. Cada uno cambiaría un pago o un reparto.

import { resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { employeesActiveOnAnyDay, overlapsRange, planDeactivation, planReactivation, recentlyActiveWhere } from "@/lib/employee-history";
import { collectEmployeeHoursForDate, recalculateTipForDate, tipDatesAffected } from "@/lib/recalculate-tips";
import { calculateTips, getPeriodForDate } from "@/lib/tips";

const DIA = "2026-11-04";
const at = (hhmm: string) => new Date(`${DIA}T${hhmm}:00-05:00`);
let a: SeededTenant;

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Horas que cuentan para las propinas", () => {
  const turno = (over: object) =>
    prisma.timeEntry.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, date: DIA, checkIn: at("08:00"), ...over } });
  const horas = async () => (await collectEmployeeHoursForDate(a.tenantId, DIA)).map((e) => e.hoursWorked);

  it("un turno partido suma sus dos partes", async () => {
    await turno({ checkOut: at("12:00"), checkIn2: at("18:00"), checkOut2: at("21:30") });
    expect(await horas()).toEqual([7.5]);
  });

  it("un turno sin salida no suma, ni en la primera parte ni en la segunda", async () => {
    await turno({ checkOut: at("12:00"), checkIn2: at("18:00") });
    expect(await horas()).toEqual([4]);
    await prisma.timeEntry.updateMany({ data: { checkOut: null, checkIn2: null } });
    expect(await horas()).toEqual([0]);
  });
});

describe("Días que cambian con un porcentaje nuevo (RN-25)", () => {
  const propina = (date: string, employeeId: string) =>
    prisma.tipEntry.create({
      data: {
        tenantId: a.tenantId, date, periodStart: "2026-11-01", periodEnd: "2026-11-15", totalAmount: 100, menaje: 10, netAmount: 90,
        distributions: { create: { tenantId: a.tenantId, employeeId, hoursWorked: 1, tipPercent: 100, effectiveHours: 1, amount: 90 } },
      },
    });

  it("solo los del empleado, desde la fecha hasta el cambio registrado más cercano, en orden", async () => {
    await propina("2026-11-06", a.ana.id);
    await propina("2026-11-03", a.ana.id);
    await propina("2026-11-05", a.luis.id);
    await propina("2026-11-01", a.ana.id);
    await propina("2026-11-10", a.ana.id);
    const cambio = (effectiveFrom: string) => ({ tenantId: a.tenantId, employeeId: a.ana.id, effectiveFrom, tipPercent: 50 });
    await prisma.employeeTipPercent.createMany({ data: [cambio("2026-11-20"), cambio("2026-11-10")] });
    expect(await tipDatesAffected(a.tenantId, a.ana.id, "2026-11-03")).toEqual(["2026-11-03", "2026-11-06"]);
  });

  it("recalcular un día sin propinas no crea nada", async () => {
    await recalculateTipForDate(a.tenantId, DIA);
    expect(await prisma.tipEntry.count()).toBe(0);
  });
});

describe("Reparto", () => {
  it("la quincena cambia entre el 15 y el 16", () => {
    expect(getPeriodForDate("2026-11-15")).toEqual({ periodStart: "2026-11-01", periodEnd: "2026-11-15" });
    expect(getPeriodForDate("2026-11-16")).toEqual({ periodStart: "2026-11-16", periodEnd: "2026-11-30" });
    expect(getPeriodForDate("2028-02-16").periodEnd).toBe("2028-02-29");
  });

  it("el valor por hora es el neto entre las horas efectivas", () => {
    const e = (id: string, tipPercent: number) => ({ id, name: id, hoursWorked: 8, tipPercent });
    expect(calculateTips(100_000, [e("x", 100), e("y", 50)]).ratePerHour).toBe(7_500);
  });
});

describe("Periodos activos (RN-23)", () => {
  const p = (startDate: string, endDate: string | null) => ({ startDate, endDate });

  it("el primer y el último día cuentan", () => {
    const uno = [p("2026-11-10", "2026-11-20")];
    expect(overlapsRange(uno, "2026-11-01", "2026-11-10", false)).toBe(true);
    expect(overlapsRange(uno, "2026-11-20", "2026-11-30", false)).toBe(true);
    expect(overlapsRange(uno, "2026-11-01", "2026-11-09", true)).toBe(false);
    expect(overlapsRange(uno, "2026-11-21", "2026-11-30", true)).toBe(false);
  });

  it("sin periodos cargados se toma por activo, salvo que diga lo contrario", () => {
    const lista = [{ id: 1 }, { id: 2, active: false }, { id: 3, active: true }];
    expect(employeesActiveOnAnyDay(lista, [DIA]).map((e) => (e as { id: number }).id)).toEqual([1, 3]);
  });

  it("puede retirarse el mismo día que entró, no antes", () => {
    expect(planDeactivation([p(DIA, null)], DIA, null)).toEqual({ ok: true, endDate: DIA });
    expect(planDeactivation([p(DIA, null)], "2026-11-03", null).ok).toBe(false);
  });

  it("volver exige una fecha posterior a la última salida, en cualquier orden de los periodos", () => {
    const viejos = [p("2026-01-01", "2026-03-01"), p("2026-05-01", "2026-08-01"), p("2025-01-01", "2025-06-01")];
    expect(planReactivation(viejos, "2026-08-01").ok).toBe(false);
    expect(planReactivation([...viejos].reverse(), "2026-07-01").ok).toBe(false);
    expect(planReactivation(viejos, "2026-08-02")).toEqual({ ok: true, startDate: "2026-08-02" });
    expect(planReactivation([viejos[0], p("2026-05-01", null)], "2026-12-01").ok).toBe(false);
  });

  it("«activos recientes» incluye a quien salió hace 45 días y no a quien salió antes", async () => {
    const salida = (employeeId: string, endDate: string) =>
      prisma.employeeActivePeriod.create({ data: { tenantId: a.tenantId, employeeId, startDate: "2026-01-01", endDate } });
    await salida(a.ana.id, "2026-10-17");
    await salida(a.luis.id, "2026-10-16");
    const r = await prisma.employee.findMany({ where: { tenantId: a.tenantId, ...recentlyActiveWhere("2026-12-01") } });
    expect(r.map((e) => e.id)).toEqual([a.ana.id]);
  });
});
