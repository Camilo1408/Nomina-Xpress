import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("exportar con un empleado elegido descarga solo el suyo", async ({ page, context }) => {
  await login(page, "proprietario");
  const empleados = (await (await page.request.get("/api/admin/employees")).json()) as { id: string; name: string; payType: string; active: boolean }[];
  const { id, name } = empleados.find((e) => e.payType === "PAYROLL" && e.active)!;
  await page.goto("/admin/reports/payroll");
  await page.getByRole("button", { name: "Todos" }).click();
  await page.getByPlaceholder("Buscar personal…").fill(name);
  await page.getByRole("listitem").getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Calcular nómina" }).click();

  for (const formato of ["Excel", "PDF"]) {
    const pedido = context.waitForEvent("request", (r) => r.url().includes(`/export/${formato.toLowerCase()}`));
    await page.getByRole("button", { name: new RegExp(`Exportar ${formato}`) }).click();
    expect(new URL((await pedido).url()).searchParams.get("employeeId")).toBe(id);
  }
});
