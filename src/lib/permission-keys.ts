// Claves de permisos del sistema — sin dependencias de servidor.
// Importable tanto desde Server Components / API routes como desde cliente.

export const PERMISSIONS = {
  // ── Usuarios del portal ────────────────────────────────────────────────────
  USERS_VIEW:               "users:view",
  USERS_CREATE:             "users:create",
  USERS_EDIT:               "users:edit",
  USERS_DEACTIVATE:         "users:deactivate",
  USERS_ASSIGN_ROLE:        "users:assign_role",
  USERS_MANAGE_PERMISSIONS: "users:manage_permissions",

  // ── Empleados pagables ─────────────────────────────────────────────────────
  EMPLOYEES_VIEW:           "employees:view",
  EMPLOYEES_CREATE:         "employees:create",
  EMPLOYEES_EDIT:           "employees:edit",
  EMPLOYEES_DEACTIVATE:     "employees:deactivate",
  EMPLOYEES_DELETE:         "employees:delete",
  EMPLOYEES_CREDENTIALS:    "employees:credentials",

  // ── Roles y permisos ──────────────────────────────────────────────────────
  ROLES_VIEW:               "roles:view",
  ROLES_CREATE:             "roles:create",
  ROLES_EDIT:               "roles:edit",
  ROLES_DEACTIVATE:         "roles:deactivate",

  // ── Registro de horas ─────────────────────────────────────────────────────
  TIME_ENTRIES_VIEW:        "time_entries:view",
  TIME_ENTRIES_CREATE:      "time_entries:create",
  TIME_ENTRIES_EDIT:        "time_entries:edit",
  TIME_ENTRIES_DELETE:      "time_entries:delete",
  TIME_ENTRIES_EXPORT:      "time_entries:export",

  // ── Horarios ──────────────────────────────────────────────────────────────
  SCHEDULES_VIEW:           "schedules:view",
  SCHEDULES_CREATE:         "schedules:create",
  SCHEDULES_EDIT:           "schedules:edit",
  SCHEDULES_DELETE:         "schedules:delete",
  SCHEDULES_PUBLISH:        "schedules:publish",

  // ── Propinas ──────────────────────────────────────────────────────────────
  TIPS_VIEW:                "tips:view",
  TIPS_CREATE:              "tips:create",
  TIPS_EDIT:                "tips:edit",
  TIPS_DELETE:              "tips:delete",
  TIPS_EXPORT_PDF:          "tips:export_pdf",
  TIPS_EXPORT_EXCEL:        "tips:export_excel",

  // ── Nómina y reportes ─────────────────────────────────────────────────────
  PAYROLL_VIEW:             "payroll:view",
  PAYROLL_GENERATE:         "payroll:generate",
  PAYROLL_EXPORT_PDF:       "payroll:export_pdf",
  PAYROLL_EXPORT_EXCEL:     "payroll:export_excel",

  // ── Ajustes de pago ───────────────────────────────────────────────────────
  PAY_ADJUSTMENTS_VIEW:     "pay_adjustments:view",
  PAY_ADJUSTMENTS_CREATE:   "pay_adjustments:create",
  PAY_ADJUSTMENTS_EDIT:     "pay_adjustments:edit",
  PAY_ADJUSTMENTS_DELETE:   "pay_adjustments:delete",
  // Corregir el período (fechas) al que se imputa un ajuste ya creado.
  // Reservado a PROPRIETARY y SUPERADMIN: mueve dinero de una quincena a otra.
  PAY_ADJUSTMENTS_EDIT_PERIOD: "pay_adjustments:edit_period",

  // ── Bonos ─────────────────────────────────────────────────────────────────
  BONUSES_VIEW:             "bonuses:view",
  BONUSES_CREATE:           "bonuses:create",
  BONUSES_EDIT:             "bonuses:edit",
  BONUSES_DELETE:           "bonuses:delete",
  BONUSES_ASSIGN:           "bonuses:assign",

  // ── Descuentos ────────────────────────────────────────────────────────────
  DISCOUNTS_VIEW:           "discounts:view",
  DISCOUNTS_CREATE:         "discounts:create",
  DISCOUNTS_EDIT:           "discounts:edit",
  DISCOUNTS_DELETE:         "discounts:delete",
  DISCOUNTS_ASSIGN:         "discounts:assign",

  // ── Concursos e incentivos ────────────────────────────────────────────────
  CONTESTS_VIEW:            "contests:view",
  CONTESTS_CREATE:          "contests:create",
  CONTESTS_EDIT:            "contests:edit",
  CONTESTS_DELETE:          "contests:delete",
  // Registrar resultados, adjudicar ganadores y declarar ítems desiertos
  CONTESTS_AWARD:           "contests:award",
  // Marcar cuotas de bonos como pagadas
  CONTESTS_PAY:             "contests:pay",

  // ── Festivos personalizados ───────────────────────────────────────────────
  HOLIDAYS_VIEW:            "holidays:view",
  HOLIDAYS_CREATE:          "holidays:create",
  HOLIDAYS_EDIT:            "holidays:edit",
  HOLIDAYS_DELETE:          "holidays:delete",

  // ── Configuración ─────────────────────────────────────────────────────────
  SETTINGS_VIEW:            "settings:view",
  SETTINGS_EDIT:            "settings:edit",

  // ── Auditoría ─────────────────────────────────────────────────────────────
  AUDIT_VIEW:               "audit:view",

  // ── Inventario (módulo externo, enforced por el app de inventario vía JWT) ──
  INVENTORY_VIEW:               "inventory:view",                // acceder al inventario
  INVENTORY_PRODUCTS_CREATE:    "inventory:products:create",     // crear productos
  INVENTORY_PRODUCTS_EDIT:      "inventory:products:edit",       // editar productos
  INVENTORY_PRODUCTS_DELETE:    "inventory:products:delete",     // eliminar/desactivar productos
  INVENTORY_CATEGORIES_MANAGE:  "inventory:categories:manage",   // crear/editar categorías
  INVENTORY_STOCK_COUNT:        "inventory:stock:count",         // registrar movimientos / inventario diario
  INVENTORY_STOCK_ADJUST:       "inventory:stock:adjust",        // ajustes manuales de stock
  INVENTORY_MOVEMENTS_EDIT:     "inventory:movements:edit",      // editar/eliminar movimientos manuales ya registrados
  INVENTORY_DAILY_REOPEN:       "inventory:daily:reopen",        // reabrir inventario diario cerrado
  INVENTORY_REPORTS_VIEW:       "inventory:reports:view",        // ver reportes de inventario
  INVENTORY_USERS_MANAGE:       "inventory:users:manage",        // gestionar usuarios del inventario (standalone)
  INVENTORY_AUDIT_VIEW:         "inventory:audit:view",          // ver auditoría del inventario (movimientos y acciones)

  // ── Perfil propio ─────────────────────────────────────────────────────────
  PROFILE_EDIT:             "profile:edit",
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSION_KEYS = Object.values(PERMISSIONS) as PermissionKey[];

// Subconjunto de claves del módulo de inventario. El app de inventario las
// consume desde el JWT para enforcing granular. Útil para filtrar los permisos
// efectivos que se transmiten al sistema externo.
export const INVENTORY_PERMISSION_KEYS = ALL_PERMISSION_KEYS.filter((k) =>
  k.startsWith("inventory:")
) as PermissionKey[];

// ─── Permisos DINÁMICOS de inventario diario POR CATEGORÍA ───────────────────
// Contrato con el inventario: por cada categoría raíz (identificada por su slug)
// existen 5 claves. No son estáticas (dependen de las categorías), por eso viven
// fuera de PERMISSIONS y se validan por patrón.
//   inventory:daily:<slug>:view | open | close | edit | history
export type DailyAction = "view" | "open" | "close" | "edit" | "history";
export const DAILY_ACTIONS: DailyAction[] = ["view", "open", "close", "edit", "history"];

export const DAILY_ACTION_LABELS: Record<DailyAction, string> = {
  view: "Ver",
  open: "Abrir jornada",
  close: "Cerrar jornada",
  edit: "Reabrir/editar",
  history: "Historial",
};

// Descripción del alcance de cada acción diaria por categoría. Se muestra como
// leyenda/tooltip en la matriz de roles para que quien asigne el permiso conozca
// exactamente qué habilita.
//
// NOTA sobre `edit`: además de reabrir una jornada CERRADA, esta clave también
// gobierna descartar una jornada ABIERTA y corregir su conteo inicial (alcance
// ampliado en el inventario). No es una clave nueva ni cambia el contrato de
// sincronización — solo se aclara aquí para la UI.
export const DAILY_ACTION_DESCRIPTIONS: Record<DailyAction, string> = {
  view: "Consultar el inventario diario de la categoría.",
  open: "Iniciar (abrir) la jornada de conteo del día.",
  close: "Cerrar la jornada y registrar el conteo final.",
  edit: "Reabrir una jornada cerrada y, además, descartar una jornada abierta o corregir su conteo inicial.",
  history: "Ver el historial de jornadas anteriores.",
};

export function dailyCategoryKey(slug: string, action: DailyAction): string {
  return `inventory:daily:${slug}:${action}`;
}

export function dailyCategoryKeys(slug: string): string[] {
  return DAILY_ACTIONS.map((a) => dailyCategoryKey(slug, a));
}

// Valida que una clave sea del formato dinámico de inventario diario por categoría.
const DAILY_KEY_RE = /^inventory:daily:([a-z0-9-]+):(view|open|close|edit|history)$/;
export function isDailyCategoryKey(key: string): boolean {
  return DAILY_KEY_RE.test(key);
}

export function parseDailyCategoryKey(key: string): { slug: string; action: DailyAction } | null {
  const m = key.match(DAILY_KEY_RE);
  if (!m) return null;
  return { slug: m[1], action: m[2] as DailyAction };
}

// Etiqueta legible para cualquier clave (estática o dinámica por categoría).
// `nameBySlug` mapea slug → nombre de categoría para las claves dinámicas.
export function permissionLabel(key: string, nameBySlug?: Map<string, string>): string {
  if (PERMISSION_LABELS[key]) return PERMISSION_LABELS[key];
  const parsed = parseDailyCategoryKey(key);
  if (parsed) {
    const name = nameBySlug?.get(parsed.slug) ?? parsed.slug;
    return `${name} · ${DAILY_ACTION_LABELS[parsed.action]}`;
  }
  return key;
}

// Una clave de permiso es válida si está en el catálogo estático o es una clave
// dinámica de inventario diario por categoría.
export function isValidPermissionKey(key: string): boolean {
  return ALL_PERMISSION_KEYS.includes(key as PermissionKey) || isDailyCategoryKey(key);
}

// ─── Permisos por rol base del sistema ────────────────────────────────────────
// Cuando un usuario NO tiene un rol personalizado, estos son sus permisos efectivos.
// PROPRIETARY siempre tiene TODOS los permisos (se calcula dinámicamente).

export const BASE_ROLE_PERMISSIONS: Record<string, PermissionKey[]> = {
  EMPLOYEE: [],

  ADMIN: [
    PERMISSIONS.TIME_ENTRIES_VIEW,
    PERMISSIONS.TIME_ENTRIES_CREATE,
    PERMISSIONS.TIME_ENTRIES_EDIT,
    PERMISSIONS.TIME_ENTRIES_DELETE,
    PERMISSIONS.TIME_ENTRIES_EXPORT,
    PERMISSIONS.SCHEDULES_VIEW,
    PERMISSIONS.TIPS_VIEW,
    PERMISSIONS.TIPS_CREATE,
    PERMISSIONS.TIPS_EDIT,
    PERMISSIONS.TIPS_EXPORT_PDF,
    PERMISSIONS.TIPS_EXPORT_EXCEL,
    PERMISSIONS.PAYROLL_VIEW,
    PERMISSIONS.PAYROLL_GENERATE,
    PERMISSIONS.PAYROLL_EXPORT_PDF,
    PERMISSIONS.PAYROLL_EXPORT_EXCEL,
    // Concursos: solo lectura. Crear, adjudicar y pagar quedan en SUPERADMIN.
    PERMISSIONS.CONTESTS_VIEW,
    // Inventario: gestión completa (regla de negocio — ADMIN gestiona todo)
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_PRODUCTS_CREATE,
    PERMISSIONS.INVENTORY_PRODUCTS_EDIT,
    PERMISSIONS.INVENTORY_PRODUCTS_DELETE,
    PERMISSIONS.INVENTORY_CATEGORIES_MANAGE,
    PERMISSIONS.INVENTORY_STOCK_COUNT,
    PERMISSIONS.INVENTORY_STOCK_ADJUST,
    PERMISSIONS.INVENTORY_MOVEMENTS_EDIT,
    PERMISSIONS.INVENTORY_DAILY_REOPEN,
    PERMISSIONS.INVENTORY_REPORTS_VIEW,
    PERMISSIONS.INVENTORY_USERS_MANAGE,
    PERMISSIONS.INVENTORY_AUDIT_VIEW,
    PERMISSIONS.PROFILE_EDIT,
  ],

  SUPERADMIN: [
    PERMISSIONS.EMPLOYEES_VIEW,
    PERMISSIONS.EMPLOYEES_CREATE,
    PERMISSIONS.EMPLOYEES_EDIT,
    PERMISSIONS.EMPLOYEES_DEACTIVATE,
    PERMISSIONS.EMPLOYEES_CREDENTIALS,
    PERMISSIONS.TIME_ENTRIES_VIEW,
    PERMISSIONS.TIME_ENTRIES_CREATE,
    PERMISSIONS.TIME_ENTRIES_EDIT,
    PERMISSIONS.TIME_ENTRIES_DELETE,
    PERMISSIONS.TIME_ENTRIES_EXPORT,
    PERMISSIONS.SCHEDULES_VIEW,
    PERMISSIONS.SCHEDULES_CREATE,
    PERMISSIONS.SCHEDULES_EDIT,
    PERMISSIONS.SCHEDULES_DELETE,
    PERMISSIONS.SCHEDULES_PUBLISH,
    PERMISSIONS.TIPS_VIEW,
    PERMISSIONS.TIPS_CREATE,
    PERMISSIONS.TIPS_EDIT,
    PERMISSIONS.TIPS_DELETE,
    PERMISSIONS.TIPS_EXPORT_PDF,
    PERMISSIONS.TIPS_EXPORT_EXCEL,
    PERMISSIONS.PAYROLL_VIEW,
    PERMISSIONS.PAYROLL_GENERATE,
    PERMISSIONS.PAYROLL_EXPORT_PDF,
    PERMISSIONS.PAYROLL_EXPORT_EXCEL,
    PERMISSIONS.PAY_ADJUSTMENTS_VIEW,
    PERMISSIONS.PAY_ADJUSTMENTS_CREATE,
    PERMISSIONS.PAY_ADJUSTMENTS_EDIT,
    PERMISSIONS.PAY_ADJUSTMENTS_DELETE,
    PERMISSIONS.PAY_ADJUSTMENTS_EDIT_PERIOD,
    PERMISSIONS.BONUSES_VIEW,
    PERMISSIONS.BONUSES_CREATE,
    PERMISSIONS.BONUSES_EDIT,
    PERMISSIONS.BONUSES_DELETE,
    PERMISSIONS.BONUSES_ASSIGN,
    PERMISSIONS.DISCOUNTS_VIEW,
    PERMISSIONS.DISCOUNTS_CREATE,
    PERMISSIONS.DISCOUNTS_EDIT,
    PERMISSIONS.DISCOUNTS_DELETE,
    PERMISSIONS.DISCOUNTS_ASSIGN,
    PERMISSIONS.CONTESTS_VIEW,
    PERMISSIONS.CONTESTS_CREATE,
    PERMISSIONS.CONTESTS_EDIT,
    PERMISSIONS.CONTESTS_DELETE,
    PERMISSIONS.CONTESTS_AWARD,
    PERMISSIONS.CONTESTS_PAY,
    // Festivos personalizados: solo SUPERADMIN (y PROPRIETARY por acceso total)
    PERMISSIONS.HOLIDAYS_VIEW,
    PERMISSIONS.HOLIDAYS_CREATE,
    PERMISSIONS.HOLIDAYS_EDIT,
    PERMISSIONS.HOLIDAYS_DELETE,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.SETTINGS_EDIT,
    // Inventario: gestión completa
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_PRODUCTS_CREATE,
    PERMISSIONS.INVENTORY_PRODUCTS_EDIT,
    PERMISSIONS.INVENTORY_PRODUCTS_DELETE,
    PERMISSIONS.INVENTORY_CATEGORIES_MANAGE,
    PERMISSIONS.INVENTORY_STOCK_COUNT,
    PERMISSIONS.INVENTORY_STOCK_ADJUST,
    PERMISSIONS.INVENTORY_MOVEMENTS_EDIT,
    PERMISSIONS.INVENTORY_DAILY_REOPEN,
    PERMISSIONS.INVENTORY_REPORTS_VIEW,
    PERMISSIONS.INVENTORY_USERS_MANAGE,
    PERMISSIONS.INVENTORY_AUDIT_VIEW,
    PERMISSIONS.PROFILE_EDIT,
  ],

  // PROPRIETARY: todos los permisos — calculado dinámicamente en getEffectivePermissions()
  PROPRIETARY: [],
};

// ─── Grupos de permisos por módulo (para la UI de la matriz) ──────────────────
export const PERMISSION_GROUPS: Array<{
  module: string;
  label: string;
  keys: PermissionKey[];
}> = [
  {
    module: "users",
    label: "Usuarios del portal",
    keys: [
      PERMISSIONS.USERS_VIEW,
      PERMISSIONS.USERS_CREATE,
      PERMISSIONS.USERS_EDIT,
      PERMISSIONS.USERS_DEACTIVATE,
      PERMISSIONS.USERS_ASSIGN_ROLE,
      PERMISSIONS.USERS_MANAGE_PERMISSIONS,
    ],
  },
  {
    module: "employees",
    label: "Personal",
    keys: [
      PERMISSIONS.EMPLOYEES_VIEW,
      PERMISSIONS.EMPLOYEES_CREATE,
      PERMISSIONS.EMPLOYEES_EDIT,
      PERMISSIONS.EMPLOYEES_DEACTIVATE,
      PERMISSIONS.EMPLOYEES_DELETE,
      PERMISSIONS.EMPLOYEES_CREDENTIALS,
    ],
  },
  {
    module: "roles",
    label: "Roles y permisos",
    keys: [
      PERMISSIONS.ROLES_VIEW,
      PERMISSIONS.ROLES_CREATE,
      PERMISSIONS.ROLES_EDIT,
      PERMISSIONS.ROLES_DEACTIVATE,
    ],
  },
  {
    module: "time_entries",
    label: "Registro de horas",
    keys: [
      PERMISSIONS.TIME_ENTRIES_VIEW,
      PERMISSIONS.TIME_ENTRIES_CREATE,
      PERMISSIONS.TIME_ENTRIES_EDIT,
      PERMISSIONS.TIME_ENTRIES_DELETE,
      PERMISSIONS.TIME_ENTRIES_EXPORT,
    ],
  },
  {
    module: "schedules",
    label: "Horarios",
    keys: [
      PERMISSIONS.SCHEDULES_VIEW,
      PERMISSIONS.SCHEDULES_CREATE,
      PERMISSIONS.SCHEDULES_EDIT,
      PERMISSIONS.SCHEDULES_DELETE,
      PERMISSIONS.SCHEDULES_PUBLISH,
    ],
  },
  {
    module: "tips",
    label: "Propinas",
    keys: [
      PERMISSIONS.TIPS_VIEW,
      PERMISSIONS.TIPS_CREATE,
      PERMISSIONS.TIPS_EDIT,
      PERMISSIONS.TIPS_DELETE,
      PERMISSIONS.TIPS_EXPORT_PDF,
      PERMISSIONS.TIPS_EXPORT_EXCEL,
    ],
  },
  {
    module: "payroll",
    label: "Nómina y reportes",
    keys: [
      PERMISSIONS.PAYROLL_VIEW,
      PERMISSIONS.PAYROLL_GENERATE,
      PERMISSIONS.PAYROLL_EXPORT_PDF,
      PERMISSIONS.PAYROLL_EXPORT_EXCEL,
    ],
  },
  {
    module: "pay_adjustments",
    label: "Ajustes de pago",
    keys: [
      PERMISSIONS.PAY_ADJUSTMENTS_VIEW,
      PERMISSIONS.PAY_ADJUSTMENTS_CREATE,
      PERMISSIONS.PAY_ADJUSTMENTS_EDIT,
      PERMISSIONS.PAY_ADJUSTMENTS_DELETE,
      PERMISSIONS.PAY_ADJUSTMENTS_EDIT_PERIOD,
    ],
  },
  {
    module: "bonuses",
    label: "Bonos",
    keys: [
      PERMISSIONS.BONUSES_VIEW,
      PERMISSIONS.BONUSES_CREATE,
      PERMISSIONS.BONUSES_EDIT,
      PERMISSIONS.BONUSES_DELETE,
      PERMISSIONS.BONUSES_ASSIGN,
    ],
  },
  {
    module: "discounts",
    label: "Descuentos",
    keys: [
      PERMISSIONS.DISCOUNTS_VIEW,
      PERMISSIONS.DISCOUNTS_CREATE,
      PERMISSIONS.DISCOUNTS_EDIT,
      PERMISSIONS.DISCOUNTS_DELETE,
      PERMISSIONS.DISCOUNTS_ASSIGN,
    ],
  },
  {
    module: "contests",
    label: "Concursos e incentivos",
    keys: [
      PERMISSIONS.CONTESTS_VIEW,
      PERMISSIONS.CONTESTS_CREATE,
      PERMISSIONS.CONTESTS_EDIT,
      PERMISSIONS.CONTESTS_DELETE,
      PERMISSIONS.CONTESTS_AWARD,
      PERMISSIONS.CONTESTS_PAY,
    ],
  },
  {
    module: "holidays",
    label: "Festivos",
    keys: [
      PERMISSIONS.HOLIDAYS_VIEW,
      PERMISSIONS.HOLIDAYS_CREATE,
      PERMISSIONS.HOLIDAYS_EDIT,
      PERMISSIONS.HOLIDAYS_DELETE,
    ],
  },
  {
    module: "settings",
    label: "Configuración",
    keys: [PERMISSIONS.SETTINGS_VIEW, PERMISSIONS.SETTINGS_EDIT],
  },
  {
    module: "audit",
    label: "Auditoría",
    keys: [PERMISSIONS.AUDIT_VIEW],
  },
  {
    module: "inventory",
    label: "Inventario",
    keys: [
      PERMISSIONS.INVENTORY_VIEW,
      PERMISSIONS.INVENTORY_PRODUCTS_CREATE,
      PERMISSIONS.INVENTORY_PRODUCTS_EDIT,
      PERMISSIONS.INVENTORY_PRODUCTS_DELETE,
      PERMISSIONS.INVENTORY_CATEGORIES_MANAGE,
      PERMISSIONS.INVENTORY_STOCK_COUNT,
      PERMISSIONS.INVENTORY_STOCK_ADJUST,
      PERMISSIONS.INVENTORY_MOVEMENTS_EDIT,
      PERMISSIONS.INVENTORY_DAILY_REOPEN,
      PERMISSIONS.INVENTORY_REPORTS_VIEW,
      PERMISSIONS.INVENTORY_USERS_MANAGE,
      PERMISSIONS.INVENTORY_AUDIT_VIEW,
    ],
  },
  {
    module: "profile",
    label: "Perfil propio",
    keys: [PERMISSIONS.PROFILE_EDIT],
  },
];

// Etiquetas legibles para cada clave de permiso
export const PERMISSION_LABELS: Record<string, string> = {
  "users:view":               "Ver usuarios",
  "users:create":             "Crear usuarios",
  "users:edit":               "Editar usuarios",
  "users:deactivate":         "Desactivar usuarios",
  "users:assign_role":        "Asignar roles",
  "users:manage_permissions": "Gestionar permisos individuales",
  "employees:view":           "Ver personal",
  "employees:create":         "Crear personal",
  "employees:edit":           "Editar personal",
  "employees:deactivate":     "Activar/desactivar personal",
  "employees:delete":         "Eliminar personal",
  "employees:credentials":    "Gestionar credenciales del personal",
  "roles:view":               "Ver roles",
  "roles:create":             "Crear roles",
  "roles:edit":               "Editar roles",
  "roles:deactivate":         "Activar/desactivar roles",
  "time_entries:view":        "Ver registros de horas",
  "time_entries:create":      "Registrar horas",
  "time_entries:edit":        "Editar registros de horas",
  "time_entries:delete":      "Eliminar registros de horas",
  "time_entries:export":      "Descargar reporte de horas (PDF y Excel)",
  "schedules:view":           "Ver horarios",
  "schedules:create":         "Crear horarios",
  "schedules:edit":           "Editar horarios",
  "schedules:delete":         "Eliminar horarios",
  "schedules:publish":        "Publicar/despublicar horarios",
  "tips:view":                "Ver propinas",
  "tips:create":              "Registrar propinas",
  "tips:edit":                "Editar propinas",
  "tips:delete":              "Eliminar propinas",
  "tips:export_pdf":          "Exportar PDF de propinas",
  "tips:export_excel":        "Exportar Excel de propinas",
  "payroll:view":             "Ver nómina",
  "payroll:generate":         "Generar nómina",
  "payroll:export_pdf":       "Exportar PDF de nómina",
  "payroll:export_excel":     "Exportar Excel de nómina",
  "pay_adjustments:view":     "Ver ajustes de pago",
  "pay_adjustments:create":   "Crear ajustes de pago",
  "pay_adjustments:edit":     "Editar ajustes de pago",
  "pay_adjustments:delete":   "Eliminar ajustes de pago",
  "pay_adjustments:edit_period": "Corregir el período (fechas) de un ajuste de pago",
  "bonuses:view":             "Ver bonos",
  "bonuses:create":           "Crear bonos",
  "bonuses:edit":             "Editar bonos",
  "bonuses:delete":           "Eliminar bonos",
  "bonuses:assign":           "Asignar bonos al personal",
  "discounts:view":           "Ver descuentos",
  "discounts:create":         "Crear descuentos",
  "discounts:edit":           "Editar descuentos",
  "discounts:delete":         "Eliminar descuentos",
  "discounts:assign":         "Asignar descuentos al personal",
  "contests:view":            "Ver concursos",
  "contests:create":          "Crear concursos",
  "contests:edit":            "Editar concursos",
  "contests:delete":          "Eliminar concursos",
  "contests:award":           "Registrar resultados y adjudicar ganadores",
  "contests:pay":             "Marcar bonos de concurso como pagados",
  "holidays:view":            "Ver festivos",
  "holidays:create":          "Crear festivos",
  "holidays:edit":            "Editar festivos",
  "holidays:delete":          "Eliminar festivos",
  "settings:view":            "Ver configuración",
  "settings:edit":            "Editar configuración",
  "audit:view":               "Ver auditoría",
  "inventory:view":              "Acceder al inventario",
  "inventory:products:create":   "Crear productos",
  "inventory:products:edit":     "Editar productos",
  "inventory:products:delete":   "Eliminar/desactivar productos",
  "inventory:categories:manage": "Gestionar categorías",
  "inventory:stock:count":       "Registrar movimientos / inventario diario",
  "inventory:stock:adjust":      "Ajustar stock manualmente",
  "inventory:movements:edit":    "Corregir movimientos",
  "inventory:daily:reopen":      "Reabrir inventario diario",
  "inventory:reports:view":      "Ver reportes de inventario",
  "inventory:users:manage":      "Gestionar usuarios del inventario",
  "inventory:audit:view":        "Ver auditoría del inventario",
  "profile:edit":             "Editar perfil propio",
};
