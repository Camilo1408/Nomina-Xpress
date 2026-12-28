"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Label } from "@/components/ui/label";
import { parseConfig, quincenaEnd, quincenaStart, shiftQuincena, type FixedItemVersionLike } from "@/lib/fixed-items";
import { HISTORY_START } from "@/lib/employee-history";
import { formatCurrency, formatDate, todayColombia } from "@/lib/utils";

const label = (start: string) => `${formatDate(start)} al ${formatDate(quincenaEnd(start))}`;

/** Quincena que se propone: la actual, o la del último cambio si está programado para después. */
export function defaultQuincena(versions: FixedItemVersionLike[]): string {
  const current = quincenaStart(todayColombia());
  return versions.reduce((max, v) => (v.effectiveFrom > max ? v.effectiveFrom : max), current);
}

/** Selector «Rige desde la quincena», con el aviso de lo que implica la elegida. */
export function QuincenaSelect({
  id,
  value,
  onChange,
  versions,
}: {
  id: string;
  value: string;
  onChange: (start: string) => void;
  versions: FixedItemVersionLike[];
}) {
  const current = quincenaStart(todayColombia());
  const options = Array.from({ length: 31 }, (_, i) => shiftQuincena(current, 6 - i));
  if (!options.includes(value)) options.unshift(value);
  const replaced = versions.filter((v) => v.effectiveFrom > value).length;

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Rige desde la quincena</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-[#E0D5CA] bg-white px-3 py-2 text-sm text-[#2C1F15]"
      >
        {options.map((start) => (
          <option key={start} value={start}>
            {label(start)}
            {start === current ? " (actual)" : ""}
          </option>
        ))}
      </select>
      <p className="text-xs text-[#7A6358]">Las quincenas anteriores conservan el valor que tenían.</p>
      {value < current && (
        <p className="text-xs text-[#B94040]">
          Es una quincena pasada: cambiarán los reportes desde esa fecha, aunque ya se hayan pagado.
        </p>
      )}
      {replaced > 0 && (
        <p className="text-xs text-[#B94040]">
          Reemplaza {replaced === 1 ? "el cambio que había" : `los ${replaced} cambios que había`} después de esa quincena.
        </p>
      )}
    </div>
  );
}

/** Desde cuándo rige lo que muestra la tarjeta y, si es un cambio programado, qué rige hoy. */
export function vigenciaLabel(versions: FixedItemVersionLike[]): string | null {
  const latest = versions.at(-1);
  if (!latest || latest.effectiveFrom === HISTORY_START) return null;
  const desde = `Desde la quincena del ${formatDate(latest.effectiveFrom)}`;
  const current = quincenaStart(todayColombia());
  if (latest.effectiveFrom <= current) return desde;
  const now = versions.filter((v) => v.effectiveFrom <= current).at(-1);
  if (!now) return `${desde} (programado)`;
  const config = parseConfig(now.config);
  const hoy = !config.active ? "inactivo" : config.valueType === "STANDARD" ? formatCurrency(config.amount) : "valor por empleado";
  return `${desde} (programado; hoy: ${hoy})`;
}

/** Confirma la activación o desactivación y desde qué quincena. Se monta con `key` por elemento. */
export function ToggleVigenciaDialog({
  itemName,
  kind,
  active,
  versions,
  onConfirm,
  onCancel,
}: {
  itemName: string;
  kind: "bono" | "descuento";
  active: boolean;
  versions: FixedItemVersionLike[];
  onConfirm: (effectiveFrom: string) => void;
  onCancel: () => void;
}) {
  const [from, setFrom] = useState(() => defaultQuincena(versions));
  const verb = active ? "Desactivar" : "Activar";
  return (
    <ConfirmDialog
      open
      title={`${verb} ${kind}`}
      description={
        active
          ? `"${itemName}" dejará de aplicarse desde la quincena que elijas.`
          : `"${itemName}" se aplicará desde la quincena que elijas.`
      }
      details={<QuincenaSelect id="toggle-quincena" value={from} onChange={setFrom} versions={versions} />}
      confirmLabel={verb}
      variant={active ? "warning" : "success"}
      onConfirm={() => onConfirm(from)}
      onCancel={onCancel}
    />
  );
}
