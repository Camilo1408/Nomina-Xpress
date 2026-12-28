import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { login } from "./helpers";

// Adjudicar un premio desde la pantalla de concursos: gana quien dicen los resultados que se
// ven, y registrar resultados no borra los de alguien que ya se retiró.

async function ok(res: Awaited<ReturnType<APIRequestContext["get"]>>) {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
}

/** Concurso FINALIZADO con reserva y dos participantes (Ana gana con los resultados guardados). */
async function concursoFinalizado(page: Page, nombre: string, dia: string) {
  const api = page.request;
  const sufijo = `${nombre} ${Date.now()}`;
  const crear = async (name: string) =>
    (await ok(
      await api.post("/api/admin/employees", {
        data: { name, hourlyRateNormal: 8_000, hourlyRateSpecial: 12_000, payType: "SHIFT", tipPercent: 100, startDate: "2025-01-01" },
      })
    )) as { id: string };
  const ana = await crear(`Ana ${sufijo}`);
  const luis = await crear(`Luis ${sufijo}`);
  const { id } = await ok(
    await api.post("/api/admin/contests", {
      data: {
        name: `Concurso ${sufijo}`, startDate: dia, endDate: dia, payoutMode: "UNICO",
        items: [{ name: "Vinos", goalValue: 10, goalUnit: "botellas", criteria: "MAYOR_VALOR", percent: 5, winnerMode: "GANADOR_UNICO" }],
      },
    })
  ).then((c) => c.contest ?? c);
  await ok(await api.post(`/api/admin/contests/${id}/activate`, { data: { confirmImpact: true } }));
  await ok(
    await api.post("/api/admin/time-entries", {
      data: { employeeId: ana.id, date: dia, checkIn: `${dia}T15:00:00.000Z`, checkOut: `${dia}T20:00:00.000Z` },
    })
  );
  await ok(await api.post("/api/admin/tips", { data: { date: dia, totalAmount: 1_000_000 } }));
  await ok(await api.post(`/api/admin/contests/${id}/finalize`, { data: { confirmEarly: true } }));
  const item = (await ok(await api.get(`/api/admin/contests/${id}`))).contest.items[0] as { id: string };
  await ok(
    await api.put(`/api/admin/contests/${id}/items/${item.id}/results`, {
      data: { results: [{ employeeId: ana.id, value: 20 }, { employeeId: luis.id, value: 12 }] },
    })
  );
  const resultados = async () =>
    Object.fromEntries(
      (await ok(await api.get(`/api/admin/contests/${id}`))).contest.items[0].results.map((r: { employeeId: string; value: number }) => [r.employeeId, r.value])
    );
  return { ana: { ...ana, name: `Ana ${sufijo}` }, luis: { ...luis, name: `Luis ${sufijo}` }, nombre: `Concurso ${sufijo}`, resultados };
}

const botonAdjudicar = (page: Page) => page.getByRole("button", { name: /adjudicar/i });

async function abrirResultados(page: Page, nombre: string) {
  await page.goto("/admin/contests");
  await page.getByText(nombre, { exact: true }).click();
  await page.getByRole("button", { name: "Resultados" }).click();
  await expect(botonAdjudicar(page)).toBeEnabled();
}

test("adjudicar usa los resultados que se ven, aunque no se hayan guardado", async ({ page }) => {
  await login(page, "proprietario");
  const c = await concursoFinalizado(page, "sin guardar", "2026-03-03");
  await abrirResultados(page, c.nombre);

  // Se corrige el resultado de Luis y se adjudica sin pulsar «Guardar resultados».
  await page.getByRole("row", { name: new RegExp(c.luis.name) }).getByRole("spinbutton").fill("30");
  await botonAdjudicar(page).click();

  await expect(page.getByText(`Bono generado para ${c.luis.name}`)).toBeVisible();
  expect(await c.resultados()).toEqual({ [c.ana.id]: 20, [c.luis.id]: 30 });
});

test("guardar resultados conserva el de un participante que ya se retiró", async ({ page }) => {
  await login(page, "proprietario");
  const c = await concursoFinalizado(page, "retirada", "2026-03-04");
  await ok(await page.request.put(`/api/admin/employees/${c.ana.id}`, { data: { active: false, deactivationDate: "2026-03-04" } }));
  await abrirResultados(page, c.nombre);

  await expect(page.getByRole("row", { name: new RegExp(c.ana.name) })).toBeVisible();
  await page.getByRole("row", { name: new RegExp(c.luis.name) }).getByRole("spinbutton").fill("15");
  await page.getByRole("button", { name: "Guardar resultados" }).click();
  await expect(page.getByText(/resultado\(s\) guardados/)).toBeVisible();
  expect(await c.resultados()).toEqual({ [c.ana.id]: 20, [c.luis.id]: 15 });
});
