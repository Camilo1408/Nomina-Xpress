import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

// Los ajustes de cada persona salen como lista: un renglón por ajuste, valores en columna.

type Ajuste = readonly [amount: number, description: string, periodStart: string, periodEnd: string];
const UNA_QUINCENA: Ajuste[] = [
  [43425, "COMIDA", "2026-11-01", "2026-11-15"],
  [2000, "ZUMO LIMON", "2026-11-01", "2026-11-15"],
  [146550, "ADELANTO DE LA QUINCENA PARA EL ARRIENDO", "2026-11-02", "2026-11-15"],
];

async function reporteCon(page: Page, nombre: string, ajustes = UNA_QUINCENA, desde = "2026-11-01", hasta = "2026-11-16") {
  await login(page, "proprietario");
  const emp = await (await page.request.post("/api/admin/employees", { data: { name: nombre, startDate: "2026-01-01" } })).json();
  for (const [amount, description, periodStart, periodEnd] of ajustes) {
    const res = await page.request.post("/api/admin/pay-adjustments", {
      data: { employeeId: emp.id, type: "DISCOUNT", amount, description, periodStart, periodEnd },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  await page.goto("/admin/reports/payroll");
  await page.locator('input[type="date"]').first().fill(desde);
  await page.locator('input[type="date"]').last().fill(hasta);
  await page.getByRole("button", { name: "Calcular nómina" }).click();
  const lista = page.getByRole("list", { name: `Ajustes, bonos y descuentos de ${nombre}` });
  await expect(lista).toBeVisible({ timeout: 15_000 });
  return lista;
}

async function comprobarOrden(page: Page, nombre: string, info: { outputPath: (f: string) => string }) {
  const lista = await reporteCon(page, nombre);
  const filas = lista.getByRole("listitem");
  const comida = filas.filter({ hasText: "COMIDA" });
  await expect(comida).toContainText("01 al 15/11/2026");
  // El valor y el período caben en una línea, y los valores terminan en la misma vertical.
  const valores = lista.getByText(/^−\$/);
  const n = await valores.count();
  expect(n).toBeGreaterThanOrEqual(3);
  const bordes = await valores.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)));
  expect(new Set(bordes).size).toBe(1);
  expect((await comida.getByText("01 al 15/11/2026").boundingBox())!.height).toBeLessThan(22);
  await lista.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("reporte.png") });
  return comida;
}

test("en escritorio, los ajustes salen alineados y eliminar uno pide confirmación", async ({ page }, info) => {
  const comida = await comprobarOrden(page, `Ajustes ${Date.now()}`, info);
  await comida.getByRole("button", { name: "Eliminar COMIDA" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(comida).toBeVisible();
  await comida.getByRole("button", { name: "Eliminar COMIDA" }).click();
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(comida).toHaveCount(0);
});

test("con un período largo la lista se resume y los totales quedan a la altura del nombre", async ({ page }, info) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const nombre = `Largo ${Date.now()}`;
  const ajustes = ["06", "07", "08", "09", "10", "11"].flatMap((m): Ajuste[] => [
    [40000, `COMIDA ${m}-A`, `2026-${m}-01`, `2026-${m}-15`],
    [1902500, `COMIDA ${m}-B`, `2026-${m}-16`, `2026-${m}-30`],
  ]);
  const lista = await reporteCon(page, nombre, ajustes, "2026-06-01", "2026-12-31");
  const fila = page.getByRole("row").filter({ has: lista });
  await expect(lista.getByRole("listitem")).toHaveCount(3);
  await page.screenshot({ path: info.outputPath("resumida.png"), fullPage: true });

  // Todas las celdas en una línea y arriba, aunque la lista se abra.
  await fila.getByRole("button", { name: /^Ver los \d+ restantes$/ }).click();
  expect(await lista.getByRole("listitem").count()).toBeGreaterThanOrEqual(12);
  for (const a of ajustes) await expect(lista).toContainText(a[1]);
  const arriba = await fila.evaluate((tr) => [...tr.children].map((td) => {
    const r = document.createRange(); r.selectNodeContents(td);
    return r.getBoundingClientRect().top - tr.getBoundingClientRect().top;
  }));
  expect(Math.max(...arriba)).toBeLessThan(24);
  const alto = await fila.getByRole("cell").nth(1).evaluate((td) => {
    const r = document.createRange(); r.selectNodeContents(td); return r.getBoundingClientRect().height;
  });
  expect(alto).toBeLessThan(26);
  // En un escritorio ancho la tabla entra completa, con holgura: el ancho del texto cambia con cada equipo.
  const holgura = await page.getByRole("table").evaluate((t) => {
    t.style.width = "min-content";
    const libre = t.parentElement!.clientWidth - t.getBoundingClientRect().width;
    t.style.width = "";
    return libre;
  });
  expect(holgura).toBeGreaterThanOrEqual(24);
  await page.screenshot({ path: info.outputPath("abierta.png"), fullPage: true });
  await fila.getByRole("button", { name: "Ver menos" }).click();
  await expect(lista.getByRole("listitem")).toHaveCount(3);
});

test.describe("celular", () => {
  test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
  test("[CP-39] los ajustes caben a lo ancho con sus botones a la vista", async ({ page }, info) => {
    const comida = await comprobarOrden(page, `Celular ${Date.now()}`, info);
    const caja = (await comida.boundingBox())!;
    expect(caja.x + caja.width).toBeLessThanOrEqual(375);
    await expect(comida.getByRole("button", { name: "Editar COMIDA" })).toHaveCSS("opacity", "1");
  });
});
