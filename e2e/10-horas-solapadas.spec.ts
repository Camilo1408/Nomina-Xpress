import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

// RN-24 en el formulario: dos turnos que se cruzan no se pueden confirmar, y no queda
// guardado el primero cuando el que falla es el segundo.

const DIA = "2026-11-04";

async function empleado(page: Page) {
  const name = `Horas ${Date.now()}`;
  const res = await page.request.post("/api/admin/employees", {
    data: { name, hourlyRateNormal: 8_000, hourlyRateSpecial: 12_000, payType: "SHIFT", tipPercent: 100, startDate: "2025-01-01" },
  });
  expect(res.ok()).toBeTruthy();
  return { id: (await res.json()).id as string, name };
}

const guardados = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/admin/time-entries?from=${DIA}&to=${DIA}&employeeId=${id}`)).json()) as { id: string }[];

async function abrir(page: Page, name: string) {
  await page.goto("/admin/time-entries/new");
  await page.locator("form button").first().click();
  await page.getByPlaceholder("Buscar personal…").fill(name);
  await page.getByRole("button", { name, exact: true }).click();
  await page.locator('input[type="date"]').fill(DIA);
}

async function horas(page: Page, ...valores: string[]) {
  for (const [i, v] of valores.entries()) await page.locator('input[type="time"]').nth(i).fill(v);
}

const registrar = (page: Page) => page.getByRole("button", { name: /^Registrar (horas|ambos turnos)$/ }).click();

async function esperaBloqueo(page: Page) {
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByText("Los turnos se superponen")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sí, registrar/ })).toHaveCount(0);
  await dialogo.getByRole("button", { name: "Revisar turnos" }).click();
  await expect(dialogo).toBeHidden();
}

test("turno partido cruzado: pide revisar, no guarda ninguno y al corregir guarda los dos", async ({ page }) => {
  await login(page, "superadmin");
  const e = await empleado(page);
  await abrir(page, e.name);
  await page.getByRole("button", { name: /Agregar turno partido/ }).click();
  await horas(page, "10:22", "20:50", "11:20", "15:00");
  await registrar(page);
  await esperaBloqueo(page);
  expect(await guardados(page, e.id)).toHaveLength(0);

  // Lo escrito sigue ahí para corregirlo.
  await expect(page.locator('input[type="time"]').nth(2)).toHaveValue("11:20");
  await horas(page, "08:00", "11:00", "12:00", "15:00");
  await registrar(page);
  await expect(page.getByText("Turno partido registrado (2 registros)")).toBeVisible();
  expect(await guardados(page, e.id)).toHaveLength(2);
});

test("un turno que se cruza con otro ya guardado: pide revisar, al crear y al editar", async ({ page }) => {
  await login(page, "superadmin");
  const e = await empleado(page);
  const guardar = async (desde: string, hasta: string) => {
    const res = await page.request.post("/api/admin/time-entries", {
      data: { employeeId: e.id, date: DIA, checkIn: `${DIA}T${desde}:00-05:00`, checkOut: `${DIA}T${hasta}:00-05:00` },
    });
    expect(res.ok()).toBeTruthy();
    return ((await res.json()) as { id: string }).id;
  };
  await guardar("10:22", "15:00");
  await abrir(page, e.name);
  await horas(page, "11:20", "20:50");
  await registrar(page);
  await esperaBloqueo(page);
  expect(await guardados(page, e.id)).toHaveLength(1);

  const segundo = await guardar("16:00", "18:00");
  await page.goto(`/admin/time-entries/${segundo}`);
  await horas(page, "14:00");
  await page.getByRole("button", { name: "Actualizar registro" }).click();
  await esperaBloqueo(page);
});
