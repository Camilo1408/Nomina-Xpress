import { describe, expect, it } from "vitest";
import {
  configForQuincena, quincenaEnd, quincenaStart, serializeConfig, shiftQuincena, wasActiveBefore, type FixedItemConfig,
} from "../fixed-items";

const config = (over: Partial<FixedItemConfig> = {}): FixedItemConfig => ({
  valueType: "STANDARD", amount: 1_000, assignmentType: "ALL", frequency: "BIWEEKLY", monthlyMode: null, active: true, assignments: [], ...over,
});
const version = (effectiveFrom: string, over: Partial<FixedItemConfig> = {}) => ({ effectiveFrom, config: serializeConfig(config(over)) });
const fila = { ...config({ amount: 9 }), name: "x" };

describe("Quincenas", () => {
  it.each([
    ["2026-11-01", "2026-11-01"], ["2026-11-15", "2026-11-01"], ["2026-11-16", "2026-11-16"], ["2026-11-30", "2026-11-16"],
  ])("%s pertenece a la que empieza el %s", (dia, inicio) => expect(quincenaStart(dia)).toBe(inicio));

  it.each([
    ["2026-11-01", "2026-11-15"], ["2026-11-16", "2026-11-30"], ["2026-12-16", "2026-12-31"],
    ["2027-02-16", "2027-02-28"], ["2028-02-16", "2028-02-29"],
  ])("la que empieza el %s termina el %s", (inicio, fin) => expect(quincenaEnd(inicio)).toBe(fin));

  it.each([
    ["2026-12-16", 1, "2027-01-01"], ["2027-01-01", -1, "2026-12-16"], ["2026-11-01", 1, "2026-11-16"],
    ["2026-11-16", 1, "2026-12-01"], ["2026-11-16", 0, "2026-11-16"], ["2026-11-15", 0, "2026-11-01"], ["2026-11-01", -24, "2025-11-01"],
  ])("desde %s, %i quincenas: %s", (inicio, n, esperado) => expect(shiftQuincena(inicio, n)).toBe(esperado));
});

describe("[RN-26] Configuración vigente", () => {
  const historial = [version("2026-11-01", { amount: 1 }), version("2026-12-01", { amount: 2 })];
  it("vale la última que empezó, sin importar el orden en que lleguen", () => {
    for (const vs of [historial, [...historial].reverse()]) {
      expect(configForQuincena(vs, "2026-10-16", fila)).toBeNull();
      expect(configForQuincena(vs, "2026-11-16", fila)?.amount).toBe(1);
      expect(configForQuincena(vs, "2026-12-01", fila)?.amount).toBe(2);
    }
    expect(configForQuincena([], "2026-10-16", fila)?.amount).toBe(9);
  });

  it("el orden de las asignaciones no cuenta como un cambio, ni altera la configuración", () => {
    const [x, y] = [{ employeeId: "a", amount: 1 }, { employeeId: "b", amount: 2 }];
    const desordenada = config({ assignments: [y, x] });
    expect(serializeConfig(desordenada)).toBe(serializeConfig(config({ assignments: [x, y] })));
    expect(desordenada.assignments).toEqual([y, x]);
  });

  it("sabe si alguna quincena anterior lo tuvo activo", () => {
    expect(wasActiveBefore([version("2026-11-01")], "2026-11-01", fila)).toBe(false);
    expect(wasActiveBefore([version("2026-11-01")], "2026-11-16", fila)).toBe(true);
    expect(wasActiveBefore([version("2026-11-01", { active: false })], "2026-11-16", fila)).toBe(false);
    expect(wasActiveBefore([], "2026-11-16", { active: true })).toBe(true);
    expect(wasActiveBefore([], "2026-11-16", { active: false })).toBe(false);
  });
});
