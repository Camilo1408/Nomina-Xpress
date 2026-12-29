import { describe, it, expect } from "vitest";
import { hasAdminAreaAccess } from "../get-permissions";
import { PERMISSIONS, BASE_ROLE_PERMISSIONS, PERMISSION_LABELS } from "../permission-keys";

describe("hasAdminAreaAccess", () => {
  it("empleado base (sin permisos) NO tiene acceso al área admin", () => {
    const perms = new Set<string>(BASE_ROLE_PERMISSIONS.EMPLOYEE); // []
    expect(hasAdminAreaAccess(perms)).toBe(false);
  });

  it("un permiso admin cualquiera SÍ da acceso al área admin", () => {
    expect(hasAdminAreaAccess(new Set([PERMISSIONS.TIME_ENTRIES_VIEW]))).toBe(true);
  });

  it("solo profile:edit NO da acceso al área admin (es del portal)", () => {
    expect(hasAdminAreaAccess(new Set([PERMISSIONS.PROFILE_EDIT]))).toBe(false);
  });

  it("rol custom 'Supervisor de turno' (horas/horarios/propinas/nómina) da acceso", () => {
    const perms = new Set<string>([
      PERMISSIONS.TIME_ENTRIES_VIEW,
      PERMISSIONS.SCHEDULES_VIEW,
      PERMISSIONS.TIPS_VIEW,
      PERMISSIONS.PAYROLL_VIEW,
    ]);
    expect(hasAdminAreaAccess(perms)).toBe(true);
  });

  it("un rol base admin (permisos no vacíos) da acceso", () => {
    expect(hasAdminAreaAccess(new Set(BASE_ROLE_PERMISSIONS.ADMIN))).toBe(true);
  });

  it("set vacío → sin acceso", () => {
    expect(hasAdminAreaAccess(new Set())).toBe(false);
  });

  it("empleado SOLO con permisos de inventario NO entra al área admin (queda en su portal)", () => {
    const perms = new Set<string>([
      PERMISSIONS.INVENTORY_VIEW,
      PERMISSIONS.INVENTORY_STOCK_COUNT,
    ]);
    expect(hasAdminAreaAccess(perms)).toBe(false);
  });

  it("permisos dinámicos de inventario por categoría tampoco dan acceso al área admin", () => {
    const perms = new Set<string>([
      PERMISSIONS.INVENTORY_VIEW,
      "inventory:daily:cocina:view",
      "inventory:daily:cocina:open",
    ]);
    expect(hasAdminAreaAccess(perms)).toBe(false);
  });

  it("inventario + un permiso admin real SÍ da acceso al área admin", () => {
    const perms = new Set<string>([
      PERMISSIONS.INVENTORY_VIEW,
      PERMISSIONS.TIME_ENTRIES_VIEW,
    ]);
    expect(hasAdminAreaAccess(perms)).toBe(true);
  });
});

describe("permisos de exportación de propinas", () => {
  it("ADMIN y SUPERADMIN pueden exportar propinas por defecto", () => {
    for (const role of ["ADMIN", "SUPERADMIN"]) {
      expect(BASE_ROLE_PERMISSIONS[role]).toContain(PERMISSIONS.TIPS_EXPORT_PDF);
      expect(BASE_ROLE_PERMISSIONS[role]).toContain(PERMISSIONS.TIPS_EXPORT_EXCEL);
    }
  });

  it("EMPLOYEE no puede exportar propinas", () => {
    expect(BASE_ROLE_PERMISSIONS.EMPLOYEE).not.toContain(PERMISSIONS.TIPS_EXPORT_PDF);
  });

  it("tienen etiqueta en español", () => {
    expect(PERMISSION_LABELS["tips:export_pdf"]).toBe("Exportar PDF de propinas");
    expect(PERMISSION_LABELS["tips:export_excel"]).toBe("Exportar Excel de propinas");
  });
});

describe("permiso para descargar el reporte de horas", () => {
  it("lo tienen ADMIN y SUPERADMIN, no el empleado, y tiene etiqueta", () => {
    for (const role of ["ADMIN", "SUPERADMIN"]) expect(BASE_ROLE_PERMISSIONS[role]).toContain(PERMISSIONS.TIME_ENTRIES_EXPORT);
    expect(BASE_ROLE_PERMISSIONS.EMPLOYEE).not.toContain(PERMISSIONS.TIME_ENTRIES_EXPORT);
    expect(PERMISSION_LABELS["time_entries:export"]).toBe("Descargar reporte de horas (PDF y Excel)");
  });
});
