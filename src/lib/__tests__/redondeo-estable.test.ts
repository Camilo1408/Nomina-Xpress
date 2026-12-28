import { describe, expect, it } from "vitest";
import type { Employee, TimeEntry } from "@/generated/prisma";
import { calculatePayroll } from "../payroll";

const empleado = { id: "e1", name: "Ana", hourlyRateNormal: 7_350, hourlyRateSpecial: 7_350 } as unknown as Employee;
const turnos = (minutos: number[], isSpecial = false) =>
  minutos.map((m, i) => {
    const checkIn = new Date(Date.UTC(2026, 11, i + 1, 13));
    return {
      id: `t${i}`, date: `2026-12-0${i + 1}`, isSpecial, checkIn,
      checkOut: new Date(checkIn.getTime() + m * 60_000), checkIn2: null, checkOut2: null,
    } as unknown as TimeEntry;
  });

describe("El orden de los registros no mueve el pago ni un peso", () => {
  // Cada caso vale exactamente medio peso: sumando horas con decimales, daba uno u otro
  // resultado según el orden en que la base entregaba los registros.
  it.each([
    [[606, 736, 707, 206], 276_238],
    [[153, 167, 265, 200], 96_163],
    [[61, 431, 653, 646], 219_398],
    [[121, 368, 89, 235], 99_593],
    [[174, 349, 499, 523], 189_263],
  ])("%j minutos a $7.350 pagan siempre %i", (minutos, esperado) => {
    for (const special of [false, true]) {
      const base = turnos(minutos, special);
      for (let giro = 0; giro < base.length; giro++) {
        const orden = [...base.slice(giro), ...base.slice(0, giro)];
        for (const lista of [orden, [...orden].reverse()]) {
          const r = calculatePayroll(empleado, lista, []);
          expect(r.grossPay).toBe(esperado);
          expect(r.normalPay + r.specialPay).toBe(esperado);
          expect(r.rateSegments[0].normalPay + r.rateSegments[0].specialPay).toBe(esperado);
        }
      }
    }
  });
});
