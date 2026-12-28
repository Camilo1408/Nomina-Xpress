import { expect, test } from "@playwright/test";

// G15: el monitor externo consulta sin sesión. Si el proxy la mandara al inicio de sesión,
// vería un 200 aunque la base estuviera caída.
test("la ruta de salud responde sin sesión y sin redirigir", async ({ request }) => {
  const res = await request.get("/api/health", { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});
