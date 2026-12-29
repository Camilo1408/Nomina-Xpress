"use client";

import { useState } from "react";
import { FileDown, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Format = "pdf" | "excel";

interface Props {
  /** Filtros ya aplicados a la lista, no lo escrito sin filtrar. */
  from: string;
  to: string;
  employeeId?: string;
  /** Sin registros no hay nada que descargar. */
  empty: boolean;
}

export function HoursReportButtons({ from, to, employeeId, empty }: Props) {
  const [exporting, setExporting] = useState<Format | null>(null);

  async function download(format: Format) {
    setExporting(format);
    try {
      const params = new URLSearchParams({ from, to, ...(employeeId ? { employeeId } : {}) });
      const res = await fetch(`/api/admin/time-entries/export/${format}?${params}`);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        toast.error(data?.error ?? "No se pudo generar el reporte");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download =
        res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        `horas_${from}_${to}.${format === "pdf" ? "pdf" : "xlsx"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("No se pudo generar el reporte");
    } finally {
      setExporting(null);
    }
  }

  const disabled = empty || exporting !== null;
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
      <span className="text-sm text-[#7A6358] font-medium">Reporte de horas</span>
      <Button
        variant="outline" size="sm" disabled={disabled} onClick={() => download("excel")}
        className="gap-1.5 border-[#6B8E6B] text-[#6B8E6B] w-full sm:w-auto justify-center"
      >
        <FileSpreadsheet className="w-4 h-4" />
        {exporting === "excel" ? "Generando..." : "Descargar Excel"}
      </Button>
      <Button
        variant="outline" size="sm" disabled={disabled} onClick={() => download("pdf")}
        className="gap-1.5 border-[#B94040] text-[#B94040] w-full sm:w-auto justify-center"
      >
        <FileDown className="w-4 h-4" />
        {exporting === "pdf" ? "Generando..." : "Descargar PDF"}
      </Button>
    </div>
  );
}
