import { devices, expect, test, type Page } from "@playwright/test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { login, watchPage } from "./helpers";

test.describe("[CP-36] cabeceras de seguridad", () => {
  for (const ruta of ["/login", "/api/health", "/sw.js"]) {
    test(`${ruta} las envía todas`, async ({ request }) => {
      const h = (await request.get(ruta, { maxRedirects: 0 })).headers();
      expect(h["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains; preload");
      expect(h["x-frame-options"]).toBe("DENY");
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
      expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    });
  }
});

// NORMA: toda pantalla cabe en un celular de 375 px. La lista sale de src/app, así que una
// pantalla nueva entra sola; si lleva un identificador, hay que decir aquí de dónde sale.
const APP = path.resolve(__dirname, "../src/app");
const pantallas = (area: "admin" | "portal") =>
  (readdirSync(path.join(APP, area), { recursive: true }) as string[])
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f.endsWith("/page.tsx"))
    .map((f) => `/${area}/${f.slice(0, -"/page.tsx".length)}`)
    .sort();

const ID_DE: Record<string, string> = {
  "/admin/employees/[id]": "/api/admin/employees",
  "/admin/roles/[id]": "/api/admin/roles",
  "/admin/schedules/[id]": "/api/admin/schedules",
  "/admin/schedules/[id]/view": "/api/admin/schedules",
  "/admin/time-entries/[id]": "/api/admin/time-entries",
  "/admin/usuarios/[id]": "/api/admin/users",
};

async function conId(page: Page, ruta: string) {
  if (!ruta.includes("[")) return ruta;
  expect(ID_DE[ruta], `falta ${ruta} en ID_DE`).toBeTruthy();
  const filas = (await (await page.request.get(ID_DE[ruta])).json()) as { id: string; role?: string }[];
  const fila = filas.find((f) => f.role !== "PROPRIETARY");
  expect(fila, `la semilla no tiene datos para ${ruta}`).toBeTruthy();
  return ruta.replace("[id]", fila!.id);
}

/** Cuántos píxeles se sale la página hacia los lados (las tablas pueden deslizarse por dentro). */
const desborde = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      // `main` se mide aparte: si se desliza por dentro, la página no se entera.
      ...[document.documentElement, ...document.querySelectorAll("main")].map((el) => el.scrollWidth - el.clientWidth),
    ),
  );

async function recorrer(page: Page, rutas: string[]) {
  const anchas: string[] = [];
  expect(rutas.length).toBeGreaterThan(2);
  for (const ruta of rutas) {
    const res = await page.goto(await conId(page, ruta));
    expect(res!.status(), ruta).toBe(200);
    await expect(page.locator("main"), ruta).toBeVisible();
    await page.waitForLoadState("networkidle");
    const px = await desborde(page);
    if (px > 0) anchas.push(`${ruta}: ${px} px`);
  }
  expect(anchas, "pantallas que se desbordan en el celular").toEqual([]);
}

test.describe("[CP-39] celular de 375 px", () => {
  const iphone = devices["iPhone SE (3rd gen)"] ?? devices["iPhone SE"];
  test.use({ viewport: { width: 375, height: 667 }, userAgent: iphone.userAgent, isMobile: true, hasTouch: true });

  test("el panel cabe en pantalla", async ({ page }) => {
    test.setTimeout(240_000);
    const watch = watchPage(page);
    await page.goto("/login");
    expect(await desborde(page)).toBe(0);
    await login(page, "proprietario");
    await recorrer(page, pantallas("admin"));
    watch.expectClean();
  });

  test("el portal del empleado cabe en pantalla y muestra su quincena", async ({ page }) => {
    const watch = watchPage(page);
    await login(page, "empleado");
    await recorrer(page, pantallas("portal"));
    await page.goto("/portal/report");
    await expect(page.locator("main")).toContainText(/\$\s?\d/);
    watch.expectClean();
  });

  test("se pueden registrar horas con el dedo", async ({ page }) => {
    await login(page, "superadmin");
    const name = `Celular ${Date.now()}`;
    const res = await page.request.post("/api/admin/employees", { data: { name, startDate: "2025-01-01" } });
    expect(res.ok()).toBeTruthy();
    const { id } = (await res.json()) as { id: string };

    await page.goto("/admin/time-entries/new");
    await page.locator("form button").first().tap();
    await page.getByPlaceholder("Buscar personal…").fill(name);
    await page.getByRole("button", { name, exact: true }).tap();
    await page.locator('input[type="date"]').fill("2026-11-04");
    await page.locator('input[type="time"]').nth(0).fill("08:00");
    await page.locator('input[type="time"]').nth(1).fill("16:00");
    await page.getByRole("button", { name: "Registrar horas" }).tap();
    await expect
      .poll(async () => (await (await page.request.get(`/api/admin/time-entries?from=2026-11-04&to=2026-11-04&employeeId=${id}`)).json()).length)
      .toBe(1);
  });
});
