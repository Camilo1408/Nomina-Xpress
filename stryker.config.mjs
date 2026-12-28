// Pruebas de mutación: Stryker cambia el código (un `<` por `<=`, un `+` por `-`) y corre las
// pruebas. Un cambio que nadie detecta («sobrevive») es un error que podría llegar a producción.
//
// Es lento: corre cada semana y a demanda (.github/workflows/mutacion.yml), no en cada PR.
// Por módulo:  MODULO=nomina npm run test:mutation
const MODULOS = {
  nomina: ["src/lib/payroll.ts", "src/lib/discounts.ts", "src/lib/bonuses.ts", "src/lib/fixed-items.ts", "src/lib/fixed-item-service.ts", "src/lib/payroll-report.ts"],
  propinas: ["src/lib/tips.ts", "src/lib/recalculate-tips.ts"],
  historial: ["src/lib/employee-history.ts"],
  permisos: ["src/lib/get-permissions.ts", "src/lib/delegation.ts", "src/lib/session-guard.ts"],
};
// Puntuación mínima por módulo: algo menos que lo medido el 27/12/2026. Los mutantes que quedan
// vivos no cambian un pago ni un permiso (textos de menús, columnas de más, condiciones repetidas).
const MINIMO = { nomina: 92, propinas: 92, historial: 97, permisos: 96 };
const modulo = process.env.MODULO;
if (modulo && !MODULOS[modulo]) throw new Error(`MODULO debe ser uno de: ${Object.keys(MODULOS).join(", ")}`);

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  // El driver de SQLite se cae dentro de hilos (el valor por defecto): procesos, como en Vitest.
  vitest: { pool: "forks" },
  mutate: modulo ? MODULOS[modulo] : Object.values(MODULOS).flat(),
  coverageAnalysis: "perTest",
  // Los textos de los mensajes no cambian un pago ni un permiso.
  mutator: { excludedMutations: ["StringLiteral"] },
  ignorePatterns: [".next", ".claude", "coverage", "public/uploads", "*.db", "test-results", "playwright-report"],
  reporters: ["clear-text", "progress-append-only", "html", "json"],
  clearTextReporter: { allowColor: false, logTests: false, reportTests: false },
  htmlReporter: { fileName: `reports/mutation/${modulo ?? "todo"}.html` },
  jsonReporter: { fileName: `reports/mutation/${modulo ?? "todo"}.json` },
  thresholds: { high: 95, low: 90, break: modulo ? MINIMO[modulo] : null },
  timeoutMS: 20_000,
};
