import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const RANGO = "from=2020-01-01&to=2020-12-31";

test("el reporte de horas se descarga en PDF y Excel con el empleado y las fechas del filtro", async ({ page }) => {
  await login(page, "admin");
  const filas = (await (await page.request.get("/api/admin/time-entries")).json()) as { date: string; employeeId: string }[];
  const { date, employeeId } = filas[0];
  await page.goto(`/admin/time-entries?from=${date}&to=${date}&employeeId=${employeeId}`);

  for (const [boton, extension] of [["Descargar PDF", "pdf"], ["Descargar Excel", "xlsx"]]) {
    const descarga = page.waitForEvent("download");
    await page.getByRole("button", { name: boton }).click();
    expect((await descarga).suggestedFilename()).toMatch(new RegExp(`^horas_[a-z0-9-]+_${date}_${date}\\.${extension}$`));
  }
});

test("sin registros en el período no hay nada que descargar", async ({ page }) => {
  await login(page, "admin");
  await page.goto(`/admin/time-entries?${RANGO}`);
  await expect(page.getByRole("button", { name: "Descargar PDF" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Descargar Excel" })).toBeDisabled();
});
