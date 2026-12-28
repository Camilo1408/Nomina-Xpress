// RN-26 en pantalla: elegir desde qué quincena rige un bono o un descuento, y no poder
// borrar lo que ya se aplicó.

import { expect, test, type Page } from "@playwright/test";
import { quincenaStart, shiftQuincena } from "../src/lib/fixed-items";
import { login, watchPage } from "./helpers";

const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
const ACTUAL = quincenaStart(hoy);
const ANTERIOR = shiftQuincena(ACTUAL, -1);
const PROXIMA = shiftQuincena(ACTUAL, 1);

for (const { ruta, abrir, nuevo, crear, guardar, clase } of [
  { ruta: "bonuses", abrir: "Gestionar bonos", nuevo: "Nuevo bono", crear: "Crear bono", guardar: "Actualizar bono", clase: "bono" },
  { ruta: "discounts", abrir: "Gestionar descuentos", nuevo: "Nuevo descuento", crear: "Crear descuento", guardar: "Actualizar descuento", clase: "descuento" },
]) {
  test(`un ${clase} cambia desde la quincena elegida`, async ({ page }, info) => {
    const watch = watchPage(page);
    const nombre = `Vigencia ${clase} ${Date.now()}`;
    const versiones = async (p: Page) => {
      const lista = (await (await p.request.get(`/api/admin/${ruta}`)).json()) as Array<{ name: string; versions: Array<{ effectiveFrom: string; config: string }> }>;
      return lista.find((x) => x.name === nombre)!.versions.map((v) => {
        const c = JSON.parse(v.config) as { amount: number; active: boolean };
        return [v.effectiveFrom, c.amount, c.active];
      });
    };
    const tarjeta = () => page.locator("div.rounded-lg.border.p-3", { hasText: nombre });

    await login(page, "proprietario");
    await page.goto("/admin/employees");
    await page.getByRole("button", { name: abrir }).click();

    await page.getByRole("button", { name: nuevo }).click();
    await page.getByPlaceholder(/^Ej:/).first().fill(nombre);
    await page.locator('input[inputmode="numeric"]').first().fill("50000");
    const quincena = page.getByLabel("Rige desde la quincena");
    await expect(quincena).toHaveValue(ACTUAL);
    await quincena.selectOption(ANTERIOR);
    await expect(page.getByText("Es una quincena pasada")).toBeVisible();
    await page.getByRole("button", { name: crear }).click();
    await expect(tarjeta()).toBeVisible();

    await tarjeta().getByTitle("Editar").click();
    await expect(quincena).toHaveValue(ACTUAL);
    await page.locator('input[inputmode="numeric"]').first().fill("80000");
    await quincena.selectOption(PROXIMA);
    await page.screenshot({ path: info.outputPath("formulario.png") });
    await page.getByRole("button", { name: guardar }).click();
    await expect(tarjeta()).toContainText(/programado; hoy: \$\s*50\.000/);
    expect(await versiones(page)).toEqual([[ANTERIOR, 50_000, true], [PROXIMA, 80_000, true]]);
    await page.screenshot({ path: info.outputPath("lista.png") });

    // Ya se aplicó en la quincena anterior: borrar se rechaza con el motivo.
    await tarjeta().getByTitle("Eliminar").click();
    await page.getByRole("button", { name: "Eliminar", exact: true }).last().click();
    await expect(page.getByText(/eliminarlo cambiaría esos reportes/)).toBeVisible();

    // Desactivar desde la actual avisa de que reemplaza el cambio programado.
    await tarjeta().getByTitle("Desactivar").click();
    const dialogo = page.getByRole("dialog");
    await dialogo.getByLabel("Rige desde la quincena").selectOption(ACTUAL);
    await expect(dialogo.getByText("Reemplaza el cambio que había")).toBeVisible();
    await page.screenshot({ path: info.outputPath("desactivar.png") });
    await dialogo.getByRole("button", { name: "Desactivar" }).click();
    await expect(tarjeta()).toContainText("Inactivo");
    expect(await versiones(page)).toEqual([[ANTERIOR, 50_000, true], [ACTUAL, 80_000, false]]);
    expect(watch.problems ?? []).toEqual([]);
  });
}
