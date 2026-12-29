"use client";

import { useId, useState } from "react";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import type { BonusApplied } from "@/lib/bonuses";
import type { DiscountApplied } from "@/lib/discounts";
import type { PayrollResult } from "@/lib/payroll";
import { formatCurrency, formatPeriod } from "@/lib/utils";

type Adjustment = PayrollResult["adjustments"][number];

interface Line {
  key: string;
  label: string;
  /** Aclaración bajo el concepto. */
  note?: string;
  noteTitle?: string;
  amount: number;
  adds: boolean;
  adjustment?: Adjustment;
}

/** Un período largo trae decenas de líneas: se muestran las primeras y el resto se abre a pedido. */
const VISIBLE = 3;
const times = (n: number) => (n > 1 ? ` · ${n} quincenas` : "");
const ACTION = "p-1 rounded text-[#7A6358] transition-colors";

/** Ajustes, bonos y descuentos de una persona: concepto a la izquierda, valor en columna a la derecha. */
export function PayLines({ emp, period, onEdit, onDelete }: {
  emp: { employeeName: string; adjustments: Adjustment[]; bonuses: BonusApplied[]; discounts: DiscountApplied[] };
  /** Rango consultado: el período de un ajuste solo se muestra si es otro. */
  period: { from: string; to: string } | null;
  onEdit?: (adj: Adjustment) => void;
  onDelete?: (adj: Adjustment) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const lines: Line[] = [
    ...emp.adjustments.map((a) => {
      const other = !!period && (a.periodStart !== period.from || a.periodEnd !== period.to);
      return {
        key: a.id, label: a.description, amount: a.amount, adds: a.type === "BONUS", adjustment: a,
        note: other ? formatPeriod(a.periodStart, a.periodEnd) : undefined,
        noteTitle: "El período de este ajuste no coincide con el rango consultado",
      };
    }),
    ...emp.bonuses.map((b, i) => ({ key: `b-${b.bonusId}-${i}`, label: b.name, note: `Bono${times(b.periodsCount)}`, amount: b.appliedAmount, adds: true })),
    ...emp.discounts.map((d, i) => ({ key: `d-${d.discountId}-${i}`, label: d.name, note: `Descuento${times(d.periodsCount)}`, amount: d.appliedAmount, adds: false })),
  ];
  if (lines.length === 0) return null;
  const hasActions = emp.adjustments.length > 0 && !!(onEdit || onDelete);

  // Con una sola línea de más, el botón ocuparía lo mismo que mostrarla.
  const collapsible = lines.length > VISIBLE + 1;
  const shown = collapsible && !open ? lines.slice(0, VISIBLE) : lines;

  return (
    <div className="mt-2 rounded-md border border-[#E0D5CA] bg-white">
      <ul
        id={listId}
        aria-label={`Ajustes, bonos y descuentos de ${emp.employeeName}`}
        className="divide-y divide-[#F2EDE6]"
      >
        {shown.map(({ key, label, note, noteTitle, amount, adds, adjustment }) => (
          <li key={key} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
            <div className="min-w-0 flex-1">
              <p className="text-[#2C1F15] break-words">{label}</p>
              {note && <p className="text-[11px] text-[#7A6358]" title={noteTitle}>{note}</p>}
            </div>
            <span className={`font-mono whitespace-nowrap ${adds ? "text-[#4F6F4F]" : "text-[#B94040]"}`}>
              {adds ? "+" : "−"}{formatCurrency(amount)}
            </span>
            {hasActions && (
              <span className="flex w-12 shrink-0 justify-end">
                {adjustment && onEdit && (
                  <button type="button" onClick={() => onEdit(adjustment)} className={`${ACTION} hover:text-[#C1643F]`} title="Editar ajuste" aria-label={`Editar ${label}`}>
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
                {adjustment && onDelete && (
                  <button type="button" onClick={() => onDelete(adjustment)} className={`${ACTION} hover:text-[#B94040]`} title="Eliminar ajuste" aria-label={`Eliminar ${label}`}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {collapsible && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={listId}
          className="flex w-full items-center justify-center gap-1 border-t border-[#E0D5CA] px-2.5 py-2 text-xs font-medium text-[#A8522F] hover:bg-[#C1643F]/8"
        >
          {open ? "Ver menos" : `Ver los ${lines.length - VISIBLE} restantes`}
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
}
