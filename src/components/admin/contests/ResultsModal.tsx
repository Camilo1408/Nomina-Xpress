"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import { CONTEST_CRITERIA_LABELS, WINNER_MODE_LABELS, type ContestCriteria, type WinnerMode } from "@/lib/contests";
import { Check, Trophy, X } from "lucide-react";
import { toast } from "sonner";
import type { ContestItem, Employee } from "./types";

/**
 * Registro de resultados y adjudicación de un ítem.
 *
 * El sistema no conoce las ventas —viven en el módulo de inventario, en otra base
 * de datos—, así que la captura es manual. La tabla marca en vivo quién alcanza
 * la meta para que la adjudicación no sea una sorpresa.
 */
export function ResultsModal({
  contestId,
  item,
  contestStatus,
  canAward,
  onClose,
  onSaved,
}: {
  contestId: string;
  item: ContestItem;
  contestStatus: string;
  canAward: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [achieved, setAchieved] = useState<Record<string, string>>({});
  const [manualIds, setManualIds] = useState<string[]>([]);
  // Empatados en el primer puesto: el servidor los devuelve y aquí se elige a uno.
  const [tied, setTied] = useState<{ employeeId: string; name: string }[]>([]);
  const [tieWinner, setTieWinner] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Hay resultados escritos que aún no están en el servidor.
  const [dirty, setDirty] = useState(false);

  const criteria = item.criteria as ContestCriteria;
  const esManual = criteria === "SELECCION_MANUAL";
  const usaFecha = criteria === "PRIMERO_EN_ALCANZAR";

  useEffect(() => {
    (async () => {
      const [empRes, detRes] = await Promise.all([
        fetch("/api/admin/employees"),
        fetch(`/api/admin/contests/${contestId}`),
      ]);
      const emps = await empRes.json().catch(() => []);

      const det = await detRes.json().catch(() => null);
      const fresh = det?.contest?.items?.find((i: ContestItem) => i.id === item.id);
      const vals: Record<string, string> = {};
      const fechas: Record<string, string> = {};
      for (const r of fresh?.results ?? []) {
        vals[r.employeeId] = String(r.value);
        if (r.achievedAt) fechas[r.employeeId] = String(r.achievedAt).slice(0, 10);
      }
      // Quien ya tiene un resultado sigue en la lista aunque se haya retirado: al guardar, el
      // servidor quita del ítem a los que no se envían.
      setEmployees((Array.isArray(emps) ? emps : []).filter((e: Employee) => e.active || e.id in vals));
      setValues(vals);
      setAchieved(fechas);
      setLoading(false);
    })();
  }, [contestId, item.id]);

  function cumple(v: string): boolean {
    const n = parseFloat(v);
    if (isNaN(n)) return false;
    return criteria === "MENOR_VALOR" ? n <= item.goalValue : n >= item.goalValue;
  }

  const conResultado = employees.filter((e) => values[e.id] !== undefined && values[e.id] !== "");
  const califican = conResultado.filter((e) => cumple(values[e.id]));

  /** Al cambiar un resultado, el empate que mostró el servidor deja de valer. */
  function editado() {
    setDirty(true);
    setTied([]);
    setTieWinner("");
  }

  /** Guarda lo que se ve en la tabla. Devuelve cuántos alcanzan la meta, o null si falló. */
  async function enviarResultados(): Promise<{ total: number; califican: number } | null> {
    const results = conResultado.map((e) => ({
      employeeId: e.id,
      value: parseFloat(values[e.id]),
      achievedAt: achieved[e.id] ? new Date(`${achieved[e.id]}T12:00:00`).toISOString() : null,
    }));
    if (results.length === 0) {
      toast.error("Registra al menos un resultado");
      return null;
    }

    setSaving(true);
    const res = await fetch(`/api/admin/contests/${contestId}/items/${item.id}/results`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ results }),
    });
    setSaving(false);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      toast.error(data?.error?.message ?? "No se pudieron guardar los resultados");
      return null;
    }
    setDirty(false);
    return { total: results.length, califican: data?.qualifiedCount ?? 0 };
  }

  async function guardarResultados() {
    const guardado = await enviarResultados();
    if (!guardado) return;
    toast.success(`${guardado.total} resultado(s) guardados · ${guardado.califican} alcanzan la meta`);
    onSaved();
  }

  async function adjudicar() {
    // El premio se decide con lo guardado: si hay cambios sin guardar, se guardan primero.
    if (dirty && !(await enviarResultados())) return;
    const elegidos = tieWinner ? [tieWinner] : manualIds;
    setSaving(true);
    const res = await fetch(`/api/admin/contests/${contestId}/items/${item.id}/award`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(elegidos.length > 0 ? { manualEmployeeIds: elegidos } : {}),
    });
    setSaving(false);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (data?.error?.reason === "EMPATE") {
        setTied(data.error.candidates ?? []);
        setTieWinner("");
      }
      toast.error(data?.error?.message ?? "No se pudo adjudicar");
      return;
    }
    const nombres = (data?.bonuses ?? []).map((b: { employeeName?: string }) => b.employeeName).join(", ");
    toast.success(`Bono generado para ${nombres} por ${formatCurrency(data?.reservedAmount ?? 0)}`);
    onSaved();
    onClose();
  }

  const inputCls =
    "w-full h-8 px-2 rounded-md border border-[#E0D5CA] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#C1643F]/30";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[92vh] flex flex-col">
        <div className="flex items-start justify-between p-5 border-b border-[#E0D5CA]">
          <div>
            <h2 className="text-lg font-heading font-bold text-[#2C1F15]">{item.name}</h2>
            <p className="text-sm text-[#7A6358] mt-0.5">
              Meta: <strong>{item.goalValue} {item.goalUnit}</strong> ·{" "}
              {CONTEST_CRITERIA_LABELS[criteria]} · {WINNER_MODE_LABELS[item.winnerMode as WinnerMode]}
            </p>
            <p className="text-sm text-[#C1643F] mt-1 font-mono">
              Premio en juego: {formatCurrency(item.reserve?.reservedAmount ?? 0)}
              <span className="text-[#A08878]">
                {" "}({item.percent}% sobre {formatCurrency(item.reserve?.tipBase ?? 0)} en {item.reserve?.days ?? 0} día(s))
              </span>
            </p>
          </div>
          <button onClick={onClose} className="text-[#7A6358] hover:text-[#2C1F15]">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-4">
          {loading ? (
            <p className="text-sm text-[#7A6358]">Cargando...</p>
          ) : (
            <>
              <div className="rounded-lg border border-[#E0D5CA] overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-[#F2EDE6]">
                    <tr className="text-left text-xs text-[#7A6358]">
                      {esManual && <th className="px-3 py-2 w-10"></th>}
                      <th className="px-3 py-2 font-medium">Personal</th>
                      <th className="px-3 py-2 font-medium w-32">Resultado</th>
                      {usaFecha && <th className="px-3 py-2 font-medium w-40">Fecha de logro</th>}
                      <th className="px-3 py-2 font-medium w-28">Meta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {employees.map((e) => {
                      const v = values[e.id] ?? "";
                      const ok = v !== "" && cumple(v);
                      return (
                        <tr key={e.id} className="border-t border-[#E0D5CA]">
                          {esManual && (
                            <td className="px-3 py-2">
                              <input type="checkbox" disabled={!ok}
                                checked={manualIds.includes(e.id)}
                                onChange={(ev) =>
                                  setManualIds((p) => ev.target.checked ? [...p, e.id] : p.filter((x) => x !== e.id))
                                }
                                className="accent-[#C1643F]" />
                            </td>
                          )}
                          <td className="px-3 py-2 text-[#2C1F15]">{e.name}{!e.active && <span className="text-xs text-[#A08878]"> · retirado</span>}</td>
                          <td className="px-3 py-2">
                            <input type="number" step="any" value={v}
                              onChange={(ev) => { setValues((p) => ({ ...p, [e.id]: ev.target.value })); editado(); }}
                              placeholder="—" className={inputCls} />
                          </td>
                          {usaFecha && (
                            <td className="px-3 py-2">
                              <input type="date" value={achieved[e.id] ?? ""}
                                onChange={(ev) => { setAchieved((p) => ({ ...p, [e.id]: ev.target.value })); editado(); }}
                                className={inputCls} />
                            </td>
                          )}
                          <td className="px-3 py-2">
                            {v === "" ? (
                              <span className="text-xs text-[#A08878]">sin dato</span>
                            ) : ok ? (
                              <span className="inline-flex items-center gap-1 text-xs text-[#6B8E6B] font-medium">
                                <Check className="w-3.5 h-3.5" /> cumple
                              </span>
                            ) : (
                              <span className="text-xs text-[#B94040]">no cumple</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p className="text-xs text-[#7A6358]">
                {califican.length} de {conResultado.length} con resultado alcanzan la meta.
                {esManual && " Marca a quién premiar entre los que cumplen."}
                {usaFecha && " Sin fecha de logro, un empleado no compite en este criterio."}
              </p>

              {tied.length > 0 && (
                <fieldset className="rounded-lg border border-[#C1643F] bg-[#C1643F]/5 p-3 space-y-2">
                  <legend className="px-1 text-sm font-medium text-[#2C1F15]">
                    Empate en el primer puesto: ¿quién recibe el premio?
                  </legend>
                  {tied.map((t) => (
                    <label key={t.employeeId} className="flex items-center gap-2 text-sm text-[#2C1F15]">
                      <input type="radio" name="desempate" value={t.employeeId}
                        checked={tieWinner === t.employeeId}
                        onChange={() => setTieWinner(t.employeeId)}
                        className="accent-[#C1643F]" />
                      {t.name}
                    </label>
                  ))}
                </fieldset>
              )}

              {contestStatus !== "FINALIZADO" && (
                <p className="text-xs text-[#A08878] italic">
                  El concurso debe estar FINALIZADO para poder adjudicar. Mientras tanto puedes
                  ir guardando resultados.
                </p>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 p-5 border-t border-[#E0D5CA]">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cerrar</Button>
          {canAward && item.outcome === "PENDIENTE" && (
            <>
              <Button variant="outline" onClick={guardarResultados} disabled={saving || loading}
                className="border-[#C1643F] text-[#C1643F] hover:bg-[#C1643F]/10">
                {saving ? "Guardando..." : "Guardar resultados"}
              </Button>
              <Button onClick={adjudicar}
                disabled={saving || loading || contestStatus !== "FINALIZADO" || califican.length === 0 || (tied.length > 0 && !tieWinner)}
                className="bg-[#C1643F] hover:bg-[#A8522F] text-[#FAF7F2] gap-1.5">
                <Trophy className="w-4 h-4" /> {dirty ? "Guardar y adjudicar" : "Adjudicar premio"}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
