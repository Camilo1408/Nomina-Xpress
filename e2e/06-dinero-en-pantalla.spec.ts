// Pantallas que deciden dinero: porcentaje de propinas con fecha, empate de un concurso,
// solape de horas y eliminar a alguien con historial. Datos propios, lejos de los de la semilla.

import { expect, test, type Page } from "@playwright/test";
import { login, watchPage } from "./helpers";

const haceDias = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const DIA = haceDias(200);

async function api<T>(page: Page, method: "GET" | "POST" | "PUT", url: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url, { method, data });
  expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}
const horas = (page: Page, employeeId: string, entra = "08:00", sale = "14:00") =>
  page.request.post("/api/admin/time-entries", {
    data: { employeeId, date: DIA, checkIn: `${DIA}T${entra}:00-05:00`, checkOut: `${DIA}T${sale}:00-05:00` },
  });

test("porcentaje con fecha, empate y borrado: la pantalla avisa y el dinero queda como dice", async ({ page }, info) => {
  const watch = watchPage(page);
  await login(page, "proprietario");

  const alta = (name: string) => api<{ id: string }>(page, "POST", "/api/admin/employees", { name, startDate: haceDias(220) });
  const uno = await alta("Prueba Uno");
  const dos = await alta("Prueba Dos");
  for (const e of [uno, dos]) expect((await horas(page, e.id)).status()).toBe(201);
  await api(page, "POST", "/api/admin/tips", { date: DIA, totalAmount: 100_000 });

  await test.step("no se registran dos veces las mismas horas", async () => {
    expect((await horas(page, uno.id, "10:00", "12:00")).status()).toBe(409);
  });

  await test.step("cambiar el porcentaje pide la fecha y avisa de los días que recalcula", async () => {
    await page.goto(`/admin/employees/${dos.id}`);
    const fecha = page.getByLabel("El nuevo porcentaje de propinas rige desde");
    await expect(fecha).toHaveCount(0);
    await page.locator('input[type="number"][max="100"]').fill("50");
    await fecha.fill(DIA);
    await page.getByRole("button", { name: "Actualizar empleado" }).click();
    await expect(page.getByText("las propinas de 1 día(s) se repartirán de nuevo")).toBeVisible();
    await page.screenshot({ path: info.outputPath("porcentaje.png") });
    await page.getByRole("button", { name: "Guardar cambio" }).click();
    await page.waitForURL(/\/admin\/employees$/);

    type Tips = { entries: Array<{ distributions: Array<{ employeeId: string; amount: number }> }> };
    const { entries } = await api<Tips>(page, "GET", `/api/admin/tips?from=${DIA}&to=${DIA}`);
    const monto = (id: string) => entries[0].distributions.find((d) => d.employeeId === id)?.amount;
    expect([monto(uno.id), monto(dos.id)]).toEqual([60_000, 30_000]);
  });

  await test.step("un empate pide elegir entre los empatados antes de adjudicar", async () => {
    const { contest } = await api<{ contest: { id: string } }>(page, "POST", "/api/admin/contests", {
      name: "Concurso E2E", startDate: DIA, endDate: haceDias(199), payoutMode: "UNICO",
      items: [{ name: "Vinos", goalValue: 5, goalUnit: "botellas", criteria: "MAYOR_VALOR", percent: 2, winnerMode: "GANADOR_UNICO" }],
    });
    await api(page, "POST", `/api/admin/contests/${contest.id}/activate`, { confirmImpact: true });
    await api(page, "POST", `/api/admin/contests/${contest.id}/finalize`, {});

    await page.goto("/admin/contests");
    await page.getByText("Concurso E2E").first().click();
    await page.getByRole("button", { name: "Resultados" }).click();
    for (const nombre of ["Prueba Uno", "Prueba Dos"]) {
      await page.getByRole("row", { name: nombre }).locator('input[type="number"]').fill("10");
    }
    await page.getByRole("button", { name: "Guardar resultados" }).click();
    await expect(page.getByText("2 resultado(s) guardados")).toBeVisible();
    const adjudicar = page.getByRole("button", { name: "Adjudicar premio" });
    await adjudicar.click();
    await expect(page.getByRole("group", { name: "Empate en el primer puesto" })).toBeVisible();
    await expect(adjudicar).toBeDisabled();
    await page.getByRole("radio", { name: "Prueba Dos" }).check();
    await page.screenshot({ path: info.outputPath("empate.png") });
    await adjudicar.click();
    await expect(page.getByText("Bono generado para Prueba Dos")).toBeVisible();
  });

  await test.step("no se elimina a quien tiene horas o pagos: propone desactivarlo", async () => {
    await page.goto("/admin/employees");
    await page.getByRole("row", { name: "Prueba Uno" }).getByTitle("Eliminar permanentemente").click();
    await page.getByRole("button", { name: "Eliminar", exact: true }).click();
    await expect(page.getByText(/No se puede eliminar a "Prueba Uno"/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("borrado.png") });
    await expect(page.getByRole("row", { name: "Prueba Uno" })).toBeVisible();
  });

  watch.expectClean();
});
