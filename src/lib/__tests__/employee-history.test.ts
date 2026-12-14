// RN-22 (valor de hora con vigencia) y RN-23 (periodos activos): reglas puras.

import { describe, expect, it } from "vitest";
import {
  isActiveOn,
  overlapsRange,
  rateForDate,
  planDeactivation,
  planReactivation,
  employeesActiveOnAnyDay,
} from "@/lib/employee-history";

const P = (startDate: string, endDate: string | null = null) => ({ startDate, endDate });
const R = (effectiveFrom: string, normal: number, special = normal * 2) => ({
  effectiveFrom,
  hourlyRateNormal: normal,
  hourlyRateSpecial: special,
});

describe("isActiveOn / overlapsRange (RN-23)", () => {
  const periodos = [P("2026-01-01", "2026-03-10"), P("2026-05-01")];

  it("el último día trabajado cuenta como activo; el siguiente no", () => {
    expect(isActiveOn(periodos, "2026-03-10", true)).toBe(true);
    expect(isActiveOn(periodos, "2026-03-11", true)).toBe(false);
  });

  it("el hueco entre desactivación y reactivación queda inactivo", () => {
    expect(isActiveOn(periodos, "2026-04-15", true)).toBe(false);
    expect(isActiveOn(periodos, "2026-05-01", true)).toBe(true);
    expect(isActiveOn(periodos, "2030-01-01", true)).toBe(true);
  });

  it("antes del ingreso no está activo", () => {
    expect(isActiveOn(periodos, "2025-12-31", true)).toBe(false);
  });

  it("aparece en un rango si algún periodo se cruza con él", () => {
    expect(overlapsRange(periodos, "2026-03-01", "2026-03-15", true)).toBe(true); // sale a mitad
    expect(overlapsRange(periodos, "2026-03-16", "2026-03-31", true)).toBe(false); // ya salió
    expect(overlapsRange(periodos, "2026-04-16", "2026-04-30", true)).toBe(false); // hueco
    expect(overlapsRange(periodos, "2026-04-16", "2026-05-15", true)).toBe(true); // reingresa
  });

  it("sin periodos (empleado anterior a la migración) usa la bandera `active`", () => {
    expect(isActiveOn([], "2026-03-11", true)).toBe(true);
    expect(isActiveOn([], "2026-03-11", false)).toBe(false);
    expect(overlapsRange([], "2026-03-01", "2026-03-15", false)).toBe(false);
  });
});

describe("rateForDate (RN-22)", () => {
  const tarifas = [R("2026-01-01", 6000), R("2026-03-01", 7000), R("2026-06-01", 8000)];
  const actual = { hourlyRateNormal: 9999, hourlyRateSpecial: 9999 };

  it("usa la tarifa de mayor vigencia <= fecha, sin importar el orden de las filas", () => {
    const desordenadas = [tarifas[2], tarifas[0], tarifas[1]];
    expect(rateForDate(desordenadas, "2026-02-28", actual).hourlyRateNormal).toBe(6000);
    expect(rateForDate(desordenadas, "2026-03-01", actual).hourlyRateNormal).toBe(7000);
    expect(rateForDate(desordenadas, "2026-05-31", actual).hourlyRateNormal).toBe(7000);
    expect(rateForDate(desordenadas, "2026-12-01", actual).hourlyRateNormal).toBe(8000);
  });

  it("un registro anterior a la primera vigencia usa la más antigua", () => {
    expect(rateForDate(tarifas, "2025-06-01", actual)).toMatchObject({ effectiveFrom: "2026-01-01", hourlyRateNormal: 6000 });
  });

  it("sin historial usa la tarifa guardada en el empleado", () => {
    expect(rateForDate([], "2026-03-01", actual)).toMatchObject({ effectiveFrom: null, hourlyRateNormal: 9999 });
  });
});

describe("planDeactivation", () => {
  it("cierra el periodo abierto con el último día trabajado", () => {
    expect(planDeactivation([P("2026-01-01")], "2026-03-10", null)).toEqual({ ok: true, endDate: "2026-03-10" });
  });

  it("rechaza si ya hay horas registradas después del último día", () => {
    const r = planDeactivation([P("2026-01-01")], "2026-03-10", "2026-03-12");
    expect(r.ok).toBe(false);
  });

  it("rechaza una fecha anterior al inicio del periodo", () => {
    expect(planDeactivation([P("2026-03-01")], "2026-02-28", null).ok).toBe(false);
  });

  it("rechaza si no hay periodo abierto (ya estaba desactivado)", () => {
    expect(planDeactivation([P("2026-01-01", "2026-02-01")], "2026-03-10", null).ok).toBe(false);
  });
});

describe("planReactivation", () => {
  it("abre un periodo nuevo posterior al último día trabajado", () => {
    expect(planReactivation([P("2026-01-01", "2026-03-10")], "2026-03-11")).toEqual({ ok: true, startDate: "2026-03-11" });
  });

  it("rechaza reactivar en una fecha que se solapa con el periodo anterior", () => {
    expect(planReactivation([P("2026-01-01", "2026-03-10")], "2026-03-10").ok).toBe(false);
  });

  it("rechaza reactivar a quien sigue activo", () => {
    expect(planReactivation([P("2026-01-01")], "2026-03-11").ok).toBe(false);
  });
});

describe("employeesActiveOnAnyDay (parrilla de horarios)", () => {
  const semana = (inicio: number) =>
    Array.from({ length: 7 }, (_, i) => `2026-11-${String(inicio + i).padStart(2, "0")}`);
  const sale = { id: "sale", active: false, activePeriods: [P("2026-01-01", "2026-11-04")] };
  const sigue = { id: "sigue", active: true, activePeriods: [P("2026-01-01")] };
  const legado = { id: "legado", active: true };

  it("quien sale a mitad de semana figura en esa semana y desaparece en la siguiente", () => {
    expect(employeesActiveOnAnyDay([sale, sigue, legado], semana(2)).map((e) => e.id)).toEqual(["sale", "sigue", "legado"]);
    expect(employeesActiveOnAnyDay([sale, sigue, legado], semana(9)).map((e) => e.id)).toEqual(["sigue", "legado"]);
  });
});
