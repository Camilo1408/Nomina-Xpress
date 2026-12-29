import { defineConfig, configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    // Base SQLite plantilla para las pruebas de integración (*.db.test.ts).
    globalSetup: ["./vitest.global-setup.ts"],
    // `.claude/` guarda copias de trabajo de agentes (worktrees): no son pruebas del
    // proyecto. Sin esta exclusión, en local se contaban 7 archivos ajenos (456 casos en
    // vez de los 386 reales) y el número no coincidía con el del CI.
    // `e2e/` y `e2e-integracion/` son pruebas de navegador de Playwright, no de Vitest.
    exclude: [...configDefaults.exclude, ".claude/**", ".stryker-tmp/**", "e2e/**", "e2e-integracion/**",
      // Recorre todas las rutas (un minuto): repetida por cada mutante, Stryker no terminaría.
      ...(process.env.STRYKER_MUTATOR_WORKER ? ["**/aislamiento-por-ruta.db.test.ts", "**/escalabilidad.db.test.ts"] : [])],
    // Muchas pruebas usan una SQLite real: con toda la suite en paralelo, 5 s no siempre alcanzan.
    testTimeout: 20_000,
    // M-01 / G4: cobertura de la lógica de negocio (src/lib y rutas de la API).
    coverage: {
      provider: "v8",
      include: ["src/lib/**", "src/app/api/**"],
      exclude: ["**/__tests__/**", "src/test/**"],
      reporter: ["text-summary", "json-summary"],
      // Umbral de no retroceso (M-01). Medido el 28/12/2026: 96,6 % en total; el 27/12, 95,4 %, 94,9 % en
      // src/lib y 95,9 % en las rutas (en noviembre eran 75,9 %, 83,2 % y 70,0 %).
      // Estos números se suben cada vez que la cobertura suba, nunca se bajan.
      thresholds: {
        lines: 96,
        "src/lib/**": { lines: 95 },
        "src/app/api/**": { lines: 96 },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "server-only": path.resolve(__dirname, "./src/test/server-only.ts"),
    },
  },
});
