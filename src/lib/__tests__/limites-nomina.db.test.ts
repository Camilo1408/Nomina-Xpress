// Casos de nómina que las pruebas de mutación mostraron sin comprobar: turnos sin salida,
// tarifa que se muestra, límites de los rangos de bonos y premios de concurso en el reporte.

import { resetDb, seedTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { biweeklyPeriodsInRange, bonusAppliesToEmployee, computeBonusApplied, type BonusAssignmentType } from "@/lib/bonuses";
import { calculatePayroll } from "@/lib/payroll";
import { fetchPayrollPeriodData, mapContestBonuses } from "@/lib/payroll-report";
import type { Employee, TimeEntry } from "@/generated/prisma";

const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-05:00`);
const empleado = { id: "e", name: "Ana", hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 } as unknown as Employee;
const turno = (date: string, over: object = {}) =>
  ({ date, isSpecial: false, checkIn: at(date, "08:00"), checkOut: at(date, "12:00"), checkIn2: null, checkOut2: null, ...over }) as unknown as TimeEntry;

describe("[RN-06] horas que se pagan", () => {
  it("[NEG] una parte del turno sin hora de salida no se paga", () => {
    const sinSalida2 = turno("2026-11-04", { checkIn2: at("2026-11-04", "18:00") });
    const soloSalida2 = turno("2026-11-05", { checkOut2: at("2026-11-05", "22:00") });
    expect(calculatePayroll(empleado, [sinSalida2, soloSalida2], []).grossPay).toBe(80_000);
  });
});

describe("[RN-22] tarifas del periodo", () => {
  const tarifas = [
    { effectiveFrom: "2026-01-01", hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 },
    { effectiveFrom: "2026-11-10", hourlyRateNormal: 20_000, hourlyRateSpecial: 30_000 },
  ];
  it("los tramos salen en orden de fecha y se muestra la última tarifa, lleguen como lleguen los registros", () => {
    const registros = [turno("2026-11-12"), turno("2026-11-03")];
    for (const orden of [registros, [...registros].reverse()]) {
      const r = calculatePayroll(empleado, orden, [], tarifas);
      expect(r.rateSegments.map((s) => s.effectiveFrom)).toEqual(["2026-01-01", "2026-11-10"]);
      expect(r.hourlyRateNormal).toBe(20_000);
      expect(r.grossPay).toBe(120_000);
    }
  });
});

describe("[RN-10] quincenas y bonos en los límites", () => {
  const inicios = (a: string, b: string) => biweeklyPeriodsInRange(a, b).map((p) => p.start);

  it("[LIM] cuenta la quincena que empieza el último día del rango y no la del mes siguiente", () => {
    expect(inicios("2026-11-01", "2026-11-16")).toEqual(["2026-11-01", "2026-11-16"]);
    expect(inicios("2026-12-16", "2027-01-01")).toEqual(["2026-12-16", "2027-01-01"]);
    expect(inicios("2026-11-16", "2026-11-16")).toEqual(["2026-11-16"]);
  });

  it("[NEG] un rango invertido o mal escrito cuenta como una sola quincena", () => {
    expect(inicios("2026-11-20", "2026-11-01")).toEqual(["2026-11-20"]);
    expect(inicios("x2026-11-01", "2026-12-31")).toEqual(["x2026-11-01"]);
    expect(inicios("2026-11-01T00", "2026-12-31")).toEqual(["2026-11-01T00"]);
  });

  it("un bono mensual sin modo se paga completo en la primera quincena", () => {
    expect(computeBonusApplied(100, "MONTHLY", null, true)).toBe(100);
    expect(computeBonusApplied(100, "MONTHLY", null, false)).toBe(0);
  });

  it("[NEG] un alcance desconocido no aplica a nadie", () => {
    expect(bonusAppliesToEmployee("OTRO" as BonusAssignmentType, "PAYROLL", true)).toBe(false);
  });
});

describe("Premios de concurso en el reporte", () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("trae solo las cuotas vigentes del periodo y del empleado, con su detalle", async () => {
    const a = await seedTenant("a");
    const { tenantId } = a;
    const contest = await prisma.contest.create({
      data: { tenantId, name: "Ventas", startDate: "2026-10-01", endDate: "2026-10-15", items: { create: { tenantId, name: "Cerveza", goalValue: 10, percent: 2 } } },
      include: { items: true },
    });
    const Q1 = ["2026-11-01", "2026-11-15"], Q2 = ["2026-11-16", "2026-11-30"], OCT = ["2026-10-16", "2026-10-31"];
    const premio = (employeeId: string, cuotas: Array<[string[], number, string]>) =>
      prisma.contestBonus.create({
        data: {
          tenantId, contestId: contest.id, contestItemId: contest.items[0].id, employeeId,
          contestName: "Ventas", itemName: "Cerveza", goalSnapshot: "10 unidades", criteriaSnapshot: "MAYOR_VALOR",
          percentSnapshot: 2, tipBaseSnapshot: 1, reservedAmount: 900, resultValue: 12, periodStart: Q1[0], periodEnd: Q1[1], totalAmount: 900,
          payments: { create: cuotas.map(([p, amount, status], i) => ({ tenantId, employeeId, installment: i + 1, periodStart: p[0], periodEnd: p[1], amount, status })) },
        },
      });
    await premio(a.ana.id, [[OCT, 100, "PAGADO"], [Q1, 300, "PENDIENTE"], [Q1, 250, "PAGADO"], [Q1, 50, "ANULADO"], [Q2, 200, "PENDIENTE"]]);
    await premio(a.luis.id, [[Q1, 900, "PENDIENTE"]]);

    const datos = await fetchPayrollPeriodData(tenantId, Q1[0], Q1[1], [a.ana.id]);
    const { contestBonuses, totalContestBonus } = mapContestBonuses(datos.get(a.ana.id)!.contestPayments);
    expect(totalContestBonus).toBe(550);
    expect(contestBonuses).toEqual([
      { paymentId: expect.any(String), contestName: "Ventas", itemName: "Cerveza", goal: "10 unidades", resultValue: 12, installment: 2, totalInstallments: 5, amount: 300, bonusTotal: 900, status: "PENDIENTE" },
      { paymentId: expect.any(String), contestName: "Ventas", itemName: "Cerveza", goal: "10 unidades", resultValue: 12, installment: 3, totalInstallments: 5, amount: 250, bonusTotal: 900, status: "PAGADO" },
    ]);
  });
});
