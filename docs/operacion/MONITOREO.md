# Monitoreo de disponibilidad (G15)

Cada despliegue responde en `/api/health`, sin iniciar sesión:

| Respuesta | Significa |
|---|---|
| `200 {"ok":true}` | La aplicación y su base funcionan, y las últimas migraciones están aplicadas |
| `503 {"ok":false}` | La base no contesta en 5 segundos o falta una migración. El motivo está en el log de Vercel (`[health]`) |

La ruta no muestra versiones, nombres ni errores.

## Configurar el monitor (una sola vez)

[UptimeRobot](https://uptimerobot.com), plan gratuito: hasta 50 monitores, una consulta cada
5 minutos y aviso por correo. Sus [términos](https://uptimerobot.com/terms) admiten el uso
comercial (consultado el 27/12/2026).

1. Crea la cuenta y confirma el correo que recibirá los avisos.
2. **New monitor**, uno por despliegue (el demo y cada cliente):
   - Tipo: **HTTP(s)**.
   - URL: `https://<dominio-del-despliegue>/api/health`.
   - Intervalo: 5 minutos.
   - Avisos: tu correo.
3. No publiques la página de estado: mostraría qué clientes hay.

## Aviso de prueba

Crea un monitor temporal a una dirección que no exista, por ejemplo
`https://prueba-de-aviso.invalid`. Cuando llegue el correo, bórralo y anota la fecha aquí:

| Fecha | Aviso recibido | Observaciones |
|---|---|---|
| | | |

## Si llega un aviso

1. Abre `/api/health` del cliente. Si ya da `200`, fue un corte breve.
2. Vercel → proyecto → **Logs**, busca `[health]`.
   - `no such table` o `no such column`: falta una migración. Ver [DESPLIEGUES.md](DESPLIEGUES.md).
     Si la tabla es `LoginThrottle`, la aplicación sigue funcionando pero sin límite de intentos
     de contraseña: corre la migración `login-throttle`; no hace falta volver al despliegue anterior.
   - `la base no respondió`: revisa el estado de Turso.
3. Si empezó justo después de un despliegue, vuelve al anterior desde Vercel (**Instant Rollback**).
