"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pencil, UserX, UserCheck, Trash2 } from "lucide-react";
import { todayColombia } from "@/lib/utils";

export function EmployeeActions({
  employeeId,
  active,
  canEdit,
  canManageLifecycle,
  canDelete,
}: {
  employeeId: string;
  active: boolean;
  canEdit: boolean;
  canManageLifecycle: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"deactivate" | "reactivate" | "delete" | null>(null);
  // RN-23: último día trabajado al desactivar / primer día al reactivar (por defecto hoy).
  const [statusDate, setStatusDate] = useState(todayColombia());

  function openStatusDialog(kind: "deactivate" | "reactivate") {
    setStatusDate(todayColombia());
    setDialog(kind);
  }

  async function errorText(res: Response, fallback: string) {
    const data = (await res.json().catch(() => ({}))) as { error?: unknown };
    return typeof data.error === "string" ? data.error : fallback;
  }

  async function handleDeactivate() {
    setDialog(null);
    const res = await fetch(`/api/admin/employees/${employeeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, deactivationDate: statusDate }),
    });
    if (res.ok) {
      const { removedShifts } = (await res.json()) as { removedShifts?: number };
      toast.success(
        removedShifts
          ? `Personal desactivado. Se quitaron ${removedShifts} turno(s) del horario después del ${statusDate}.`
          : "Personal desactivado"
      );
      router.refresh();
    } else {
      toast.error(await errorText(res, "Error al desactivar"));
    }
  }

  async function handleReactivate() {
    setDialog(null);
    const res = await fetch(`/api/admin/employees/${employeeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: true, reactivationDate: statusDate }),
    });
    if (res.ok) {
      toast.success("Personal reactivado");
      router.refresh();
    } else {
      toast.error(await errorText(res, "Error al reactivar"));
    }
  }

  const dateField = (label: string) => (
    <div className="space-y-1.5 pt-2">
      <Label htmlFor={`status-date-${employeeId}`}>{label}</Label>
      <Input
        id={`status-date-${employeeId}`}
        type="date"
        value={statusDate}
        onChange={(e) => setStatusDate(e.target.value)}
      />
    </div>
  );

  async function handleDelete() {
    setDialog(null);
    const res = await fetch(`/api/admin/employees/${employeeId}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Personal eliminado");
      router.refresh();
    } else {
      toast.error(await errorText(res, "Error al eliminar"));
    }
  }

  return (
    <>
      <div className="flex items-center justify-end gap-1">
        {canEdit && (
          <Link href={`/admin/employees/${employeeId}`}>
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-[#7A6358] hover:text-[#C1643F]" title="Editar">
              <Pencil className="w-4 h-4" />
            </Button>
          </Link>
        )}

        {canManageLifecycle && (active ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openStatusDialog("deactivate")}
            className="h-8 w-8 p-0 text-[#7A6358] hover:text-[#C27A1A]"
            title="Desactivar"
          >
            <UserX className="w-4 h-4" />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openStatusDialog("reactivate")}
            className="h-8 w-8 p-0 text-[#7A6358] hover:text-[#3A7D44]"
            title="Reactivar"
          >
            <UserCheck className="w-4 h-4" />
          </Button>
        ))}

        {canDelete && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDialog("delete")}
            className="h-8 w-8 p-0 text-[#7A6358] hover:text-[#B94040]"
            title="Eliminar permanentemente"
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={dialog === "deactivate"}
        title="Desactivar empleado"
        description="Seguirá apareciendo en los reportes, horarios y propinas hasta su último día trabajado, con lo que se le debe hasta esa fecha. Desde el día siguiente ya no aparece. Sus turnos del horario posteriores a esa fecha se quitan."
        details={dateField("Último día trabajado")}
        confirmLabel="Desactivar"
        cancelLabel="Cancelar"
        variant="warning"
        onConfirm={() => statusDate && handleDeactivate()}
        onCancel={() => setDialog(null)}
      />

      <ConfirmDialog
        open={dialog === "reactivate"}
        title="Reactivar empleado"
        description="Volverá a estar activo desde la fecha indicada. Las quincenas en que estuvo inactivo no cambian."
        details={dateField("Activo desde")}
        confirmLabel="Reactivar"
        cancelLabel="Cancelar"
        variant="success"
        onConfirm={() => statusDate && handleReactivate()}
        onCancel={() => setDialog(null)}
      />

      <ConfirmDialog
        open={dialog === "delete"}
        title="Eliminar empleado"
        description="Solo se puede eliminar a quien no tiene horas ni pagos registrados. Se borran también su acceso y sus turnos programados, y no se puede deshacer. Si ya trabajó, usa Desactivar."
        confirmLabel="Eliminar"
        cancelLabel="Cancelar"
        variant="danger"
        onConfirm={handleDelete}
        onCancel={() => setDialog(null)}
      />
    </>
  );
}
