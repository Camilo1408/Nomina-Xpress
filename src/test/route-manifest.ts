// Manifiesto de rutas (M-08; CP-21, CP-22, CP-23 y CP-49 del Plan de Calidad).
//
// NORMA: toda ruta y todo método de la API se declara aquí con quién puede usarlo. Si falta
// uno, falla `aislamiento-por-ruta.db.test.ts`, que con esta lista llama a cada handler real
// contra una SQLite con dos restaurantes: sin sesión, sin el permiso, con un usuario
// desactivado y con recursos del otro restaurante.

import { PERMISSIONS as P, type PermissionKey } from "@/lib/permission-keys";
import type { SeededRestaurant } from "./two-restaurants";

export type Rol = "PROPRIETARY" | "SUPERADMIN" | "ADMIN" | "EMPLOYEE";

export interface RouteEntry {
  /** Permiso sin el cual responde 403, aunque se tengan todos los demás. */
  permiso?: PermissionKey;
  /** Roles que la usan, cuando no depende (o no solo) de un permiso. */
  roles?: Rol[];
  /** Cuerpo válido. Los identificadores que lleva son del restaurante que se recibe. */
  cuerpo?: (r: SeededRestaurant) => unknown;
  query?: string;
  /** Parámetros de la ruta, en orden de afuera hacia adentro. */
  ids?: (r: SeededRestaurant) => Record<string, string>;
  /** Borrar algo que no existe responde 200 sin tocar nada (en vez de 404). */
  idempotente?: true;
  /** No lee el cuerpo, o lo tiene como opcional: uno mal formado no da 400. */
  cuerpoOpcional?: true;
  /** GET cuya respuesta no nombra datos del restaurante (un conteo, un sí o no, un archivo). */
  sinTexto?: true;
}

const TODO_EL_RANGO = "from=2026-11-01&to=2026-11-30";
const bono = (r: SeededRestaurant) => ({
  name: "Bono nuevo", valueType: "STANDARD", amount: 1000, assignmentType: "SPECIFIC", frequency: "BIWEEKLY",
  assignments: [{ employeeId: r.ana.id }],
});
const turno = (r: SeededRestaurant) => ({ employeeId: r.ana.id, date: "2026-11-09", startTime: "08:00", endTime: "16:00" });
const item = { name: "Vinos", goalValue: 10, criteria: "MAYOR_VALOR", percent: 5, winnerMode: "GANADOR_UNICO" };
const motivo = { reason: "Prueba de aislamiento", confirmImpact: true };
const PORTAL: Rol[] = ["EMPLOYEE", "ADMIN"];

const id = (campo: keyof SeededRestaurant["ids"]) => (r: SeededRestaurant) => ({ id: r.ids[campo] });
const empleado = (r: SeededRestaurant) => ({ id: r.ana.id });
const usuario = (r: SeededRestaurant) => ({ id: r.users.admin.id });
const itemDe = (r: SeededRestaurant) => ({ id: r.ids.concurso, itemId: r.ids.item });
const pagoDe = (r: SeededRestaurant) => ({ id: r.ids.bonoConcurso, paymentId: r.ids.pago });

/** Clave: "<ruta> <MÉTODO>", con la ruta relativa a src/app/api. */
export const ROUTES: Record<string, RouteEntry> = {
  "admin/bonuses GET": { permiso: P.BONUSES_VIEW },
  "admin/bonuses POST": { permiso: P.BONUSES_CREATE, cuerpo: bono },
  "admin/bonuses/[id] PUT": { permiso: P.BONUSES_EDIT, ids: id("bono"), cuerpo: bono },
  "admin/bonuses/[id] PATCH": { permiso: P.BONUSES_EDIT, ids: id("bono"), cuerpo: () => ({ active: false }) },
  "admin/bonuses/[id] DELETE": { permiso: P.BONUSES_DELETE, ids: id("bono") },
  "admin/discounts GET": { permiso: P.DISCOUNTS_VIEW },
  "admin/discounts POST": { permiso: P.DISCOUNTS_CREATE, cuerpo: bono },
  "admin/discounts/[id] PUT": { permiso: P.DISCOUNTS_EDIT, ids: id("descuento"), cuerpo: bono },
  "admin/discounts/[id] PATCH": { permiso: P.DISCOUNTS_EDIT, ids: id("descuento"), cuerpo: () => ({ active: false }) },
  "admin/discounts/[id] DELETE": { permiso: P.DISCOUNTS_DELETE, ids: id("descuento") },

  "admin/contests GET": { permiso: P.CONTESTS_VIEW },
  "admin/contests POST": {
    permiso: P.CONTESTS_CREATE,
    cuerpo: () => ({ name: "Otro", startDate: "2026-12-01", endDate: "2026-12-10", payoutMode: "UNICO", items: [item] }),
  },
  "admin/contests/[id] GET": { permiso: P.CONTESTS_VIEW, ids: id("concurso") },
  "admin/contests/[id] PUT": {
    permiso: P.CONTESTS_EDIT, ids: id("concurso"),
    cuerpo: () => ({ name: "Cambiado", startDate: "2026-11-01", endDate: "2026-11-15", payoutMode: "UNICO", confirmImpact: true }),
  },
  "admin/contests/[id] DELETE": { permiso: P.CONTESTS_DELETE, ids: id("concurso") },
  "admin/contests/[id]/activate POST": { permiso: P.CONTESTS_EDIT, ids: id("concurso"), cuerpo: () => ({ confirmImpact: true }), cuerpoOpcional: true },
  "admin/contests/[id]/cancel POST": { permiso: P.CONTESTS_EDIT, ids: id("concurso"), cuerpo: () => motivo },
  "admin/contests/[id]/finalize POST": { permiso: P.CONTESTS_EDIT, ids: id("concurso") },
  "admin/contests/[id]/impact GET": { permiso: P.CONTESTS_VIEW, ids: id("concurso"), sinTexto: true },
  "admin/contests/[id]/items POST": { permiso: P.CONTESTS_EDIT, ids: id("concurso"), cuerpo: () => item },
  "admin/contests/[id]/items/[itemId] PUT": { permiso: P.CONTESTS_EDIT, ids: itemDe, cuerpo: () => item },
  "admin/contests/[id]/items/[itemId] DELETE": { permiso: P.CONTESTS_EDIT, ids: itemDe },
  "admin/contests/[id]/items/[itemId]/award POST": { permiso: P.CONTESTS_AWARD, ids: itemDe, cuerpo: () => ({}), cuerpoOpcional: true },
  "admin/contests/[id]/items/[itemId]/results PUT": {
    permiso: P.CONTESTS_AWARD, ids: itemDe, cuerpo: (r) => ({ results: [{ employeeId: r.ana.id, value: 3 }] }),
  },
  "admin/contests/[id]/items/[itemId]/void POST": { permiso: P.CONTESTS_AWARD, ids: itemDe, cuerpo: () => motivo },
  "admin/contest-bonuses GET": { permiso: P.CONTESTS_VIEW },
  "admin/contest-bonuses/[id]/void POST": { permiso: P.CONTESTS_AWARD, ids: id("bonoConcurso"), cuerpo: () => motivo },
  "admin/contest-bonuses/[id]/payments/[paymentId] PUT": {
    permiso: P.CONTESTS_PAY, ids: pagoDe, cuerpo: () => ({ periodStart: "2026-11-16", periodEnd: "2026-11-30" }),
  },
  "admin/contest-bonuses/[id]/payments/[paymentId]/pay POST": { permiso: P.CONTESTS_PAY, ids: pagoDe },

  "admin/employees GET": { permiso: P.EMPLOYEES_VIEW },
  "admin/employees POST": { permiso: P.EMPLOYEES_CREATE, cuerpo: () => ({ name: "Nueva persona" }) },
  "admin/employees/[id] PUT": { permiso: P.EMPLOYEES_EDIT, ids: empleado, cuerpo: () => ({ name: "Cambiado" }) },
  "admin/employees/[id] DELETE": { permiso: P.EMPLOYEES_DELETE, ids: empleado },
  "admin/employees/[id]/credentials POST": {
    permiso: P.EMPLOYEES_CREDENTIALS, ids: (r) => ({ id: r.sinCuenta.id }), cuerpo: () => ({ username: "cuenta-nueva", password: "Clave-de-prueba-1" }),
  },
  "admin/employees/[id]/credentials PUT": { permiso: P.EMPLOYEES_CREDENTIALS, ids: empleado, cuerpo: () => ({ username: "otro-nombre" }) },
  "admin/employees/[id]/inventory-access PATCH": {
    permiso: P.EMPLOYEES_EDIT, roles: ["PROPRIETARY", "SUPERADMIN"], ids: empleado, cuerpo: () => ({ inventoryAccess: true }),
  },
  "admin/employees/[id]/rate-impact GET": { permiso: P.EMPLOYEES_EDIT, ids: empleado, query: "from=2026-11-01", sinTexto: true },
  "admin/employees/[id]/tip-impact GET": { permiso: P.EMPLOYEES_EDIT, ids: empleado, query: "from=2026-11-01", sinTexto: true },

  "admin/holidays GET": { permiso: P.HOLIDAYS_VIEW },
  "admin/holidays POST": { permiso: P.HOLIDAYS_CREATE, cuerpo: () => ({ name: "Aniversario", month: 3, day: 4 }) },
  "admin/holidays/[id] PUT": { permiso: P.HOLIDAYS_EDIT, ids: id("festivo"), cuerpo: () => ({ name: "Cambiado", month: 3, day: 4 }) },
  "admin/holidays/[id] DELETE": { permiso: P.HOLIDAYS_DELETE, ids: id("festivo") },

  "admin/pay-adjustments POST": {
    permiso: P.PAY_ADJUSTMENTS_CREATE,
    cuerpo: (r) => ({ employeeId: r.ana.id, type: "BONUS", amount: 1, description: "x", periodStart: "2026-11-01", periodEnd: "2026-11-15" }),
  },
  "admin/pay-adjustments/[id] PUT": { permiso: P.PAY_ADJUSTMENTS_EDIT, ids: id("ajuste"), cuerpo: () => ({ type: "BONUS", amount: 1, description: "x" }) },
  "admin/pay-adjustments/[id] DELETE": { permiso: P.PAY_ADJUSTMENTS_DELETE, ids: id("ajuste"), idempotente: true },

  "admin/profile PUT": { roles: ["PROPRIETARY", "SUPERADMIN", "ADMIN"], cuerpo: () => ({ currentPassword: "no-es-esta" }) },

  "admin/reports/payroll GET": { permiso: P.PAYROLL_VIEW, query: TODO_EL_RANGO },
  "admin/reports/payroll/export/excel GET": { permiso: P.PAYROLL_EXPORT_EXCEL, query: TODO_EL_RANGO, sinTexto: true },
  "admin/reports/payroll/export/pdf GET": { permiso: P.PAYROLL_EXPORT_PDF, query: TODO_EL_RANGO, sinTexto: true },

  "admin/roles GET": { permiso: P.ROLES_VIEW },
  "admin/roles POST": { permiso: P.ROLES_CREATE, cuerpo: () => ({ name: "Rol nuevo", slug: "rol-nuevo", permissions: [] }) },
  "admin/roles/[id] GET": { permiso: P.ROLES_VIEW, ids: id("rol") },
  "admin/roles/[id] PUT": { permiso: P.ROLES_EDIT, ids: id("rol"), cuerpo: () => ({ name: "Cambiado" }) },
  "admin/roles/[id] DELETE": { permiso: P.ROLES_EDIT, ids: id("rol") },

  "admin/schedules GET": { permiso: P.SCHEDULES_VIEW },
  "admin/schedules POST": { permiso: P.SCHEDULES_CREATE, cuerpo: (r) => ({ name: "Otra semana", weekStart: "2026-11-09", shifts: [turno(r)] }) },
  "admin/schedules/[id] PUT": { permiso: P.SCHEDULES_EDIT, ids: id("horario"), cuerpo: (r) => ({ shifts: [{ ...turno(r), date: "2026-11-03" }] }) },
  "admin/schedules/[id] DELETE": { permiso: P.SCHEDULES_DELETE, ids: id("horario"), idempotente: true },
  "admin/schedules/[id]/publish POST": { permiso: P.SCHEDULES_PUBLISH, ids: id("horario") },

  "admin/tenant GET": { permiso: P.SETTINGS_VIEW },
  "admin/tenant PUT": { permiso: P.SETTINGS_EDIT, cuerpo: () => ({ name: "Cambiado" }) },
  "admin/tenant/logo POST": { permiso: P.SETTINGS_EDIT, cuerpoOpcional: true },
  "admin/tenant/logo DELETE": { permiso: P.SETTINGS_EDIT },

  "admin/time-entries GET": { permiso: P.TIME_ENTRIES_VIEW, query: TODO_EL_RANGO },
  "admin/time-entries POST": {
    permiso: P.TIME_ENTRIES_CREATE, cuerpo: (r) => ({ employeeId: r.ana.id, date: "2026-11-05", checkIn: "08:00", checkOut: "16:00" }),
  },
  "admin/time-entries/export/excel GET": { permiso: P.TIME_ENTRIES_EXPORT, query: TODO_EL_RANGO, sinTexto: true },
  "admin/time-entries/export/pdf GET": { permiso: P.TIME_ENTRIES_EXPORT, query: TODO_EL_RANGO, sinTexto: true },
  "admin/time-entries/[id] PUT": { permiso: P.TIME_ENTRIES_EDIT, ids: id("horas"), cuerpo: () => ({ notes: "x" }) },
  "admin/time-entries/[id] DELETE": { permiso: P.TIME_ENTRIES_DELETE, ids: id("horas"), idempotente: true },

  "admin/tips GET": { permiso: P.TIPS_VIEW, query: TODO_EL_RANGO },
  "admin/tips POST": { permiso: P.TIPS_CREATE, cuerpo: () => ({ date: "2026-11-06", totalAmount: 1000 }) },
  "admin/tips/[id] PUT": { permiso: P.TIPS_EDIT, ids: id("propina"), cuerpo: () => ({ totalAmount: 5 }) },
  "admin/tips/[id] DELETE": { permiso: P.TIPS_DELETE, ids: id("propina") },
  "admin/tips/deductions GET": { permiso: P.TIPS_VIEW, query: "date=2026-11-03", sinTexto: true },
  "admin/tips/export/excel GET": { permiso: P.TIPS_EXPORT_EXCEL, query: TODO_EL_RANGO, sinTexto: true },
  "admin/tips/export/pdf GET": { permiso: P.TIPS_EXPORT_PDF, query: TODO_EL_RANGO, sinTexto: true },

  "admin/users GET": { permiso: P.USERS_VIEW },
  "admin/users POST": { permiso: P.USERS_CREATE, cuerpo: () => ({ username: "usuario-nuevo", password: "Clave-de-prueba-1", role: "ADMIN" }) },
  "admin/users/[id] GET": { permiso: P.USERS_VIEW, ids: usuario },
  "admin/users/[id] PUT": { permiso: P.USERS_EDIT, ids: usuario, cuerpo: () => ({ active: false }) },
  "admin/users/[id]/permissions GET": { permiso: P.USERS_MANAGE_PERMISSIONS, ids: usuario, sinTexto: true },
  "admin/users/[id]/permissions PUT": {
    permiso: P.USERS_MANAGE_PERMISSIONS, ids: usuario, cuerpo: () => ({ overrides: [{ permissionKey: P.TIPS_VIEW, granted: true }] }),
  },
  "admin/users/[id]/permissions DELETE": {
    permiso: P.USERS_MANAGE_PERMISSIONS, ids: usuario, cuerpo: () => ({ permissionKey: P.TIPS_VIEW }), cuerpoOpcional: true,
  },
  "admin/users/[id]/unlock POST": { roles: ["PROPRIETARY", "SUPERADMIN"], ids: usuario },

  "employee/contest-bonuses GET": { roles: PORTAL, query: TODO_EL_RANGO },
  "employee/credentials PUT": { roles: ["EMPLOYEE"], cuerpo: () => ({ currentPassword: "no-es-esta", username: "otro-nombre" }) },
  "employee/push-subscribe GET": { roles: PORTAL, sinTexto: true },
  "employee/push-subscribe POST": {
    roles: PORTAL, cuerpo: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/prueba", keys: { p256dh: "k", auth: "a" } }),
  },
  "employee/push-subscribe DELETE": { roles: PORTAL },
  "employee/report GET": { roles: PORTAL, query: TODO_EL_RANGO },
  "employee/schedule GET": { roles: PORTAL },
  "employee/tips GET": { roles: PORTAL, query: TODO_EL_RANGO, sinTexto: true },
};

/** Rutas que no usan la sesión, con el motivo y la prueba que las cubre. */
export const SIN_SESION: Record<string, string> = {
  "auth/[...nextauth]": "es el propio inicio de sesión (auth.db.test.ts)",
  "cron/audit-purge": "la llama Vercel con CRON_SECRET (portal-y-marca.db.test.ts)",
  health: "la consulta el monitor externo; solo dice ok o error (health.db.test.ts)",
  "inventory-permissions/session": "la llama Inventory con un token firmado (session.test.ts)",
  "inventory-permissions/sync": "la llama Inventory con NOMINA_SYNC_SECRET (inventory-sync.db.test.ts)",
};
