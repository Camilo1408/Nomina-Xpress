// RN-22 (valor de hora con vigencia) y RN-23 (periodos activos) contra una SQLite real:
// desactivar a mitad de quincena, reportes pasados y futuros, reactivación con hueco,
// cambio de tarifa con vigencia pasada / hoy / futura sin tocar lo ya devengado.

import { getRequest, jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));
// "Hoy" fijo: las pruebas no dependen del día en que corran.
const HOY = "2026-12-14";
vi.mock("@/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils")>();
  return { ...actual, todayColombia: () => HOY };
});

import { prisma } from "@/lib/db";
import { POST as crearEmpleado } from "../route";
import { PUT as editarEmpleado } from "../[id]/route";
import { GET as impactoTarifa } from "../[id]/rate-impact/route";
import { GET as reporteNomina } from "../../reports/payroll/route";
import { POST as crearHoras } from "../../time-entries/route";
import { POST as crearHorario } from "../../schedules/route";
import { POST as crearPropina } from "../../tips/route";
import { recalculateTipForDate } from "@/lib/recalculate-tips";

const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-05:00`);

const editar = (id: string, body: unknown) => editarEmpleado(jsonRequest("PUT", body), routeParams({ id }));

type ReportEmployee = { employeeId: string; normalHours: number; grossPay: number; rateSegments: unknown[] };
async function reporte(from: string, to: string): Promise<ReportEmployee[]> {
  const res = await reporteNomina(getRequest({ from, to, type: "payroll" }));
  expect(res.status).toBe(200);
  return (await res.json()).employees;
}
const ids = (rows: ReportEmployee[]) => rows.map((r) => r.employeeId).sort();

/** Un turno de 8 h (08:00–16:00) en `date`. */
async function horas(t: SeededTenant, employeeId: string, date: string, especial = false) {
  await prisma.timeEntry.create({
    data: { tenantId: t.tenantId, employeeId, date, checkIn: at(date, "08:00"), checkOut: at(date, "16:00"), isSpecial: especial },
  });
}

let a: SeededTenant;

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  session = a.sessionOf("proprietario");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Desactivar con fecha (RN-23)", () => {
  it("a mitad de quincena: aparece en esa quincena con lo trabajado hasta su último día y no en la siguiente", async () => {
    await horas(a, a.ana.id, "2026-11-03");
    await horas(a, a.ana.id, "2026-11-06");

    const res = await editar(a.ana.id, { active: false, deactivationDate: "2026-11-06" });
    expect(res.status).toBe(200);

    const ana = await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id }, include: { activePeriods: true } });
    expect(ana.active).toBe(false);
    expect(ana.activePeriods).toEqual([expect.objectContaining({ endDate: "2026-11-06" })]);

    // Quincena de salida: 16 h × 10.000.
    const salida = await reporte("2026-11-01", "2026-11-15");
    expect(ids(salida)).toEqual([a.ana.id, a.luis.id].sort());
    expect(salida.find((e) => e.employeeId === a.ana.id)).toMatchObject({ normalHours: 16, grossPay: 160_000 });

    // Quincenas pasadas: sigue apareciendo. Futuras: ya no.
    expect(ids(await reporte("2026-10-16", "2026-10-31"))).toContain(a.ana.id);
    expect(ids(await reporte("2026-11-16", "2026-11-30"))).toEqual([a.luis.id]);
  });

  it("bloquea la desactivación si hay horas registradas después del último día", async () => {
    await horas(a, a.ana.id, "2026-11-09");
    const res = await editar(a.ana.id, { active: false, deactivationDate: "2026-11-06" });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("2026-11-09");
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id } })).active).toBe(true);
  });

  it("quita del horario los turnos programados después del último día, no los anteriores", async () => {
    await prisma.schedule.create({
      data: {
        tenantId: a.tenantId, name: "Semana", weekStart: "2026-11-02", published: true,
        shifts: {
          create: ["2026-11-05", "2026-11-06", "2026-11-07"].map((date) => ({
            employeeId: a.ana.id, date, startTime: "08:00", endTime: "16:00",
          })),
        },
      },
    });
    const res = await editar(a.ana.id, { active: false, deactivationDate: "2026-11-06" });
    expect(await res.json()).toMatchObject({ removedShifts: 1 });
    const quedan = await prisma.scheduleShift.findMany({ orderBy: { date: "asc" } });
    expect(quedan.map((s) => s.date)).toEqual(["2026-11-05", "2026-11-06"]);
  });

  it("sin fecha, el último día es hoy", async () => {
    await editar(a.ana.id, { active: false });
    const [p] = await prisma.employeeActivePeriod.findMany({ where: { employeeId: a.ana.id } });
    expect(p.endDate).toBe(HOY);
  });

  it("con fecha futura sigue activo hasta ese día y no admite horas después", async () => {
    await editar(a.ana.id, { active: false, deactivationDate: "2026-12-20" });
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id } })).active).toBe(true);

    const ok = await crearHoras(jsonRequest("POST", {
      employeeId: a.ana.id, date: "2026-12-20",
      checkIn: "2026-12-20T08:00:00-05:00", checkOut: "2026-12-20T12:00:00-05:00",
    }));
    expect(ok.status).toBe(201);
    const fuera = await crearHoras(jsonRequest("POST", {
      employeeId: a.ana.id, date: "2026-12-21",
      checkIn: "2026-12-21T08:00:00-05:00", checkOut: "2026-12-21T12:00:00-05:00",
    }));
    expect(fuera.status).toBe(409);
  });

  it("una baja programada se puede mover de fecha o anular", async () => {
    await editar(a.ana.id, { active: false, deactivationDate: "2026-12-20" });
    await editar(a.ana.id, { active: false, deactivationDate: "2026-12-22" });
    let periodos = await prisma.employeeActivePeriod.findMany({ where: { employeeId: a.ana.id } });
    expect(periodos).toEqual([expect.objectContaining({ endDate: "2026-12-22" })]);

    expect((await editar(a.ana.id, { active: true })).status).toBe(200);
    periodos = await prisma.employeeActivePeriod.findMany({ where: { employeeId: a.ana.id } });
    expect(periodos).toEqual([expect.objectContaining({ endDate: null })]);
  });

  it("reactivar abre un periodo nuevo: las quincenas del hueco no lo muestran", async () => {
    await editar(a.ana.id, { active: false, deactivationDate: "2026-10-10" });
    const res = await editar(a.ana.id, { active: true, reactivationDate: "2026-11-20" });
    expect(res.status).toBe(200);
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id } })).active).toBe(true);

    expect(ids(await reporte("2026-10-01", "2026-10-15"))).toContain(a.ana.id);
    expect(ids(await reporte("2026-10-16", "2026-10-31"))).not.toContain(a.ana.id);
    expect(ids(await reporte("2026-11-01", "2026-11-15"))).not.toContain(a.ana.id);
    expect(ids(await reporte("2026-11-16", "2026-11-30"))).toContain(a.ana.id);

    // Reactivar en una fecha que se solapa con el periodo anterior se rechaza.
    await editar(a.ana.id, { active: false, deactivationDate: "2026-11-25" });
    expect((await editar(a.ana.id, { active: true, reactivationDate: "2026-11-25" })).status).toBe(409);
  });

  it("no acepta horas ni turnos en días en que estuvo inactivo", async () => {
    await editar(a.ana.id, { active: false, deactivationDate: "2026-11-06" });

    const horasRes = await crearHoras(jsonRequest("POST", {
      employeeId: a.ana.id, date: "2026-11-10",
      checkIn: "2026-11-10T08:00:00-05:00", checkOut: "2026-11-10T12:00:00-05:00",
    }));
    expect(horasRes.status).toBe(409);

    const horarioRes = await crearHorario(jsonRequest("POST", {
      name: "Semana", weekStart: "2026-11-02",
      shifts: [
        { employeeId: a.ana.id, date: "2026-11-06", startTime: "08:00", endTime: "16:00" },
        { employeeId: a.ana.id, date: "2026-11-07", startTime: "08:00", endTime: "16:00" },
      ],
    }));
    expect(horarioRes.status).toBe(409);
    expect(await prisma.schedule.count()).toBe(0);
  });

  it("recalcular las propinas de un día en que trabajó conserva su parte", async () => {
    await horas(a, a.ana.id, "2026-11-04");
    await horas(a, a.luis.id, "2026-11-04");
    expect((await crearPropina(jsonRequest("POST", { date: "2026-11-04", totalAmount: 100_000 }))).status).toBe(201);

    await editar(a.ana.id, { active: false, deactivationDate: "2026-11-06" });
    await recalculateTipForDate(a.tenantId, "2026-11-04");

    const dists = await prisma.tipDistribution.findMany();
    expect(dists.map((d) => d.employeeId).sort()).toEqual([a.ana.id, a.luis.id].sort());
  });
});

describe("Valor de hora con vigencia (RN-22)", () => {
  // Ana: 10.000 normal / 15.000 especial. Un turno de 8 h en cada fecha.
  beforeEach(async () => {
    for (const d of ["2026-11-03", "2026-11-10", "2026-11-17", "2026-12-15"]) await horas(a, a.ana.id, d);
  });
  const brutoAna = async (from: string, to: string) =>
    (await reporte(from, to)).find((e) => e.employeeId === a.ana.id)!.grossPay;

  it("vigencia pasada: desde esa fecha se paga con el nuevo valor y lo anterior no cambia", async () => {
    const antes = await brutoAna("2026-11-01", "2026-11-05");
    const res = await editar(a.ana.id, { hourlyRateNormal: 12_000, hourlyRateSpecial: 18_000, rateEffectiveFrom: "2026-11-08" });
    expect(res.status).toBe(200);

    expect(await brutoAna("2026-11-01", "2026-11-05")).toBe(antes); // 80.000, intacto
    expect(antes).toBe(80_000);
    // Quincena partida: 8 h × 10.000 + 8 h × 12.000.
    const q = (await reporte("2026-11-01", "2026-11-15")).find((e) => e.employeeId === a.ana.id)!;
    expect(q.grossPay).toBe(176_000);
    expect(q.rateSegments).toHaveLength(2);
    // Hoy ya rige el nuevo valor.
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id } })).hourlyRateNormal).toBe(12_000);
  });

  it("vigencia hoy: lo devengado hasta ayer queda con el valor anterior", async () => {
    await editar(a.ana.id, { hourlyRateNormal: 12_000, hourlyRateSpecial: 18_000 });
    expect(await brutoAna("2026-11-01", "2026-11-30")).toBe(240_000);
    expect(await brutoAna("2026-12-15", "2026-12-15")).toBe(96_000);
    const tarifas = await prisma.employeeRate.findMany({ where: { employeeId: a.ana.id }, orderBy: { effectiveFrom: "asc" } });
    expect(tarifas.map((t) => t.effectiveFrom)).toEqual(["2000-01-01", HOY]);
  });

  it("vigencia futura: no cambia nada hasta esa fecha ni la tarifa que se muestra hoy", async () => {
    await editar(a.ana.id, { hourlyRateNormal: 12_000, hourlyRateSpecial: 18_000, rateEffectiveFrom: "2026-12-15" });
    expect(await brutoAna("2026-11-01", "2026-11-30")).toBe(240_000);
    expect(await brutoAna("2026-12-15", "2026-12-31")).toBe(96_000);
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: a.ana.id } })).hourlyRateNormal).toBe(10_000);
  });

  it("varios cambios: cada uno rige hasta el siguiente y repetir una vigencia la sustituye", async () => {
    await editar(a.ana.id, { hourlyRateNormal: 11_000, rateEffectiveFrom: "2026-11-08" });
    await editar(a.ana.id, { hourlyRateNormal: 13_000, rateEffectiveFrom: "2026-11-15" });
    await editar(a.ana.id, { hourlyRateNormal: 12_000, rateEffectiveFrom: "2026-11-15" });
    // 03 → 10.000, 10 → 11.000, 17 → 12.000. La tarifa especial no cambió (15.000).
    expect(await brutoAna("2026-11-01", "2026-11-30")).toBe(80_000 + 88_000 + 96_000);
    const especial = await prisma.employeeRate.findMany({ where: { employeeId: a.ana.id } });
    expect(especial.every((t) => t.hourlyRateSpecial === 15_000)).toBe(true);
  });

  it("el aviso previo dice cuántos registros y quincenas se recalculan", async () => {
    const res = await impactoTarifa(getRequest({ from: "2026-11-08" }), routeParams({ id: a.ana.id }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: 3,
      periods: ["2026-11-01 – 2026-11-15", "2026-11-16 – 2026-11-30", "2026-12-01 – 2026-12-15"],
    });
  });

  it("valida la fecha de vigencia", async () => {
    expect((await editar(a.ana.id, { hourlyRateNormal: 12_000, rateEffectiveFrom: "15/11/2026" })).status).toBe(400);
  });
});

describe("Alta con fecha de ingreso", () => {
  it("crea el periodo activo y la primera tarifa desde esa fecha", async () => {
    const res = await crearEmpleado(jsonRequest("POST", {
      name: "Marta", hourlyRateNormal: 9_000, hourlyRateSpecial: 14_000, startDate: "2026-11-10",
    }));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const emp = await prisma.employee.findUniqueOrThrow({ where: { id }, include: { activePeriods: true, rates: true } });
    expect(emp.activePeriods).toEqual([expect.objectContaining({ startDate: "2026-11-10", endDate: null })]);
    expect(emp.rates).toEqual([expect.objectContaining({ effectiveFrom: "2026-11-10", hourlyRateNormal: 9_000 })]);

    expect(ids(await reporte("2026-10-16", "2026-10-31"))).not.toContain(id);
    expect(ids(await reporte("2026-11-01", "2026-11-15"))).toContain(id);
  });
});
