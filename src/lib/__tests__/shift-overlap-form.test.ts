import { describe, expect, it } from "vitest";
import { findShiftOverlap, type DailyShift, type ShiftRange } from "../shift-times";

const HOY = "2026-12-28";
const at = (hhmm: string, day = HOY) => new Date(`${day}T${hhmm}:00-05:00`);
const turno = (a: string, b: string | null, dayOut = HOY): ShiftRange => ({ checkIn: at(a), checkOut: b ? at(b, dayOut) : null });
const guardado = (r: ShiftRange, date = HOY, r2?: ShiftRange) => ({
  date,
  entry: { ...r, checkIn2: r2?.checkIn ?? null, checkOut2: r2?.checkOut ?? null } satisfies DailyShift,
});

describe("[RN-24] Solape detectado en el formulario", () => {
  it("turno partido dentro del primero (caso reportado: 10:22–20:50 y 11:20–15:00)", () => {
    const clash = findShiftOverlap(HOY, [turno("10:22", "20:50"), turno("11:20", "15:00")], []);
    expect(clash?.map((s) => [s.date, s.checkIn, s.checkOut, s.pending])).toEqual([
      [HOY, at("10:22"), at("20:50"), true],
      [HOY, at("11:20"), at("15:00"), true],
    ]);
  });

  it("contra uno ya guardado, los devuelve por hora de entrada y dice cuál es nuevo", () => {
    const clash = findShiftOverlap(HOY, [turno("11:20", "15:00")], [guardado(turno("10:22", "20:50"))]);
    expect(clash?.map((s) => s.pending)).toEqual([false, true]);
    expect(findShiftOverlap(HOY, [turno("08:00", "11:00")], [guardado(turno("10:22", "20:50"))])?.map((s) => s.pending)).toEqual([true, false]);
  });

  it("revisa el segundo tramo de un registro guardado", () => {
    const partido = guardado(turno("08:00", "10:00"), HOY, turno("14:00", "18:00"));
    expect(findShiftOverlap(HOY, [turno("17:00", "19:00")], [partido])?.[0].checkIn).toEqual(at("14:00"));
    expect(findShiftOverlap(HOY, [turno("10:00", "14:00")], [partido])).toBeNull();
  });

  it("revisa la madrugada del día anterior", () => {
    const anoche = guardado({ checkIn: at("18:00", "2026-12-27"), checkOut: at("02:00") }, "2026-12-27");
    expect(findShiftOverlap(HOY, [turno("01:00", "05:00")], [anoche])?.[0].date).toBe("2026-12-27");
    expect(findShiftOverlap(HOY, [turno("02:00", "05:00")], [anoche])).toBeNull();
  });

  it("un turno sin salida ocupa el resto del día", () => {
    expect(findShiftOverlap(HOY, [turno("08:00", null), turno("15:00", "18:00")], [])).not.toBeNull();
    expect(findShiftOverlap(HOY, [turno("08:00", "12:00"), turno("15:00", null)], [])).toBeNull();
  });

  it("turnos seguidos, que solo se tocan, se permiten", () => {
    expect(findShiftOverlap(HOY, [turno("08:00", "12:00"), turno("12:00", "16:00")], [])).toBeNull();
  });
});
