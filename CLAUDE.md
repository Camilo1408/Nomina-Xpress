# Restaurant Nómina Xpress

Sistema web de gestión de nómina para restaurantes. **Cada cliente se despliega de forma independiente, con su propia base de datos** (un único restaurante por base — NO es un SaaS multi-tenant compartido). Admin registra horas de empleados, el sistema calcula salarios con tarifas diferenciadas para domingos/festivos colombianos, genera reportes PDF/Excel quincenales y mensuales.

## Comandos

- `npm run dev` — Servidor de desarrollo en localhost:3000
- `npm run build` — Build de producción
- `npm run lint` — ESLint
- `npm run test` — Vitest (unit tests)
- `npm run test:coverage` — Vitest con cobertura de `src/lib` y `src/app/api` (M-01, G4). Falla
  si las líneas cubiertas bajan del umbral de `vitest.config.ts`; el CI corre este comando.
  El umbral es de no retroceso: al subir la cobertura se sube el número, nunca se baja.
- Mutación: `MODULO=nomina npm run test:mutation` (`propinas`, `historial`, `permisos`); semanal en
  `mutacion.yml`. Al cambiar esos módulos, un mutante vivo que mueva un pago o un permiso necesita prueba.
- `propiedades*.test.ts` usan datos al azar (fast-check, CP-53). Si una falla, el caso mínimo que
  imprime se agrega como prueba fija antes de corregir.
- Las pruebas `*.db.test.ts` llaman a los handlers de las rutas contra una **SQLite real**:
  `vitest.global-setup.ts` aplica el schema a una base plantilla y `src/test/db.ts` la copia
  para cada archivo. **`@/test/db` debe ser el primer import** (fija `TURSO_DATABASE_URL` antes
  de que cargue `@/lib/db`). Solo se simula `@/lib/auth`; los permisos se resuelven contra los
  usuarios de `seedTenant()`. Usar horas con `-05:00` explícito: las reglas de turno se evalúan
  en hora de Colombia y el CI corre en UTC.
- `npm run test:e2e` — Playwright (`e2e/*.spec.ts`): navegador real contra el **build de producción**
  (`npm run build` antes) con una SQLite efímera `e2e.db` sembrada con `seed-local`. Lo arranca
  `e2e/start-server.mjs` en el puerto 3100; no toca `dev.db` ni Turso. Un solo worker: las pruebas
  comparten base y algunas bloquean o desactivan usuarios (deben dejar la semilla como estaba).
- CI (`.github/workflows/ci.yml`) en cada PR y push a `main`: `tsc`, ESLint con **0 errores**,
  Vitest, `npm run build` y `npm audit --omit=dev --audit-level=critical`. No usa secretos:
  corre contra una SQLite vacía.
  Un segundo job, **E2E (Playwright)**, corre `npm run test:e2e` (CP-40, G10).
  Un tercero, **Integración con Inventory**, levanta las dos apps en modo integrado con la
  rama `main` de Inventory y corre `npm run test:e2e:integracion` (ver `e2e-integracion/README.md`).
  Un cuarto, **Secretos (gitleaks)**, revisa los archivos y los commits nuevos (G6). Cómo exigir
  los cuatro para integrar: `docs/operacion/PROTECCION-RAMAS.md`.
- `npx prisma db push` — Aplicar el schema a la BD (crea/actualiza tablas)
- `npx prisma generate` — Regenerar cliente Prisma
- `npx prisma studio` — GUI de base de datos
- `npm run db:seed` (o `npx tsx prisma/seed.ts`) — Seed mínimo: tenant + admin + 2 empleados
- `npx tsx prisma/seed-local.ts` — Seed integral: 5 usuarios (4 roles base + 1 rol personalizado) + datos en todas las tablas

## Credenciales demo

El login es **por nombre de usuario** (no por email). Seed integral (`prisma/seed-local.ts`):

- `proprietario` / `proprietario123` → PROPRIETARY
- `superadmin` / `superadmin123` → SUPERADMIN
- `admin` / `admin123` → ADMIN
- `empleado` / `empleado123` → EMPLOYEE
- `SupervisorDemo` / `Supervisor123` → EMPLOYEE + rol personalizado

Seed mínimo (`prisma/seed.ts`): `admin`/`admin123` (SUPERADMIN) y `maria`/`emp123` (EMPLOYEE).

Son credenciales de **prueba y públicas** (el demo en la nube usa las del seed integral).
Las semillas se niegan a correr contra una base remota salvo `NX_ALLOW_REMOTE_SEED=1`.
**Nunca escribas contraseñas reales** en scripts, docs ni pruebas: los scripts operativos
usan `scripts/lib/credentials.mjs` (`NX_PASSWORD_<USUARIO>` o clave aleatoria mostrada
una sola vez) y los E2E contra un servidor remoto exigen sus `*_USER` / `*_PASS`.

## Tech Stack

Next.js 16 App Router + TypeScript + Tailwind CSS v4 + shadcn/ui + SQLite local / Turso (libSQL) en prod + Prisma 7 ORM + NextAuth v5 (Credentials) + @react-pdf/renderer + exceljs + date-holidays

## Architecture

### Prisma 7 — IMPORTANTE

Prisma 7 usa un nuevo motor "client" que requiere un adapter. Aquí usamos **`@prisma/adapter-libsql`** (`@libsql/client`) para local y producción por igual: en local `TURSO_DATABASE_URL` apunta a `file:./dev.db`; en producción a la URL `libsql://…` de Turso.
El cliente se inicializa en `src/lib/db.ts` pasando el adapter. El `schema.prisma` NO tiene `url` en el datasource — va en `prisma.config.ts` (lee `TURSO_DATABASE_URL`).

**Migraciones — no usar `prisma migrate deploy`.** El historial de `prisma/migrations/`
está desincronizado desde junio de 2026: `Bonus`, `Discount`, `Holiday`,
`InventoryCategory` y los modelos `Contest*` no están ahí, y la tabla
`_prisma_migrations` del `dev.db` local está vacía (se construyó con `db push`).
Los cambios de esquema se aplican con scripts idempotentes propios
(`prisma/turso-migrate-*.mjs`), cada uno con su rollback. Es el patrón a seguir para
cualquier cambio nuevo de base de datos.

El cliente generado está en `src/generated/prisma/` (custom output).

El cliente generado está en `src/generated/prisma/` (custom output).

### Content-Security-Policy (H10)

La política se arma en `src/lib/csp.ts`. **Las páginas** la reciben de `src/proxy.ts` con un
nonce nuevo por petición (`script-src 'self' 'nonce-…' 'strict-dynamic'`, sin `unsafe-inline`
ni `unsafe-eval`; `unsafe-eval` solo en desarrollo). **La API y los archivos** reciben la
política base de `next.config.ts`, sin scripts en línea. Las dos listas no se solapan: una
respuesta nunca lleva dos políticas.

- Un `<script>` en línea nuevo necesita `nonce={nonce}`; el layout raíz lo lee de la cabecera
  `x-nonce`. Sin nonce, el navegador lo bloquea. No uses manejadores en línea en HTML crudo.
- Leer el nonce hace que todas las páginas se rendericen por petición (no hay páginas estáticas).
- Una ruta nueva excluida del `matcher` del proxy debe agregarse a `BASE_CSP_SOURCES`.
- Los estilos en línea siguen permitidos (colores por cliente y librerías de interfaz).

### Rutas de archivo (Next.js 16)

- `middleware.ts` → ahora es `proxy.ts` (renombrado en Next.js 16)
- La función exported es default (compatible con NextAuth `auth()` wrapper)

### Roles

Cuatro roles base: `PROPRIETARY` (acceso total), `SUPERADMIN`, `ADMIN`, `EMPLOYEE`.
Además: **roles personalizados** (`CustomRole`, permisos en JSON) y **overrides por
usuario** (`UserPermission`). Los permisos efectivos se resuelven en
`src/lib/get-permissions.ts`. El acceso al área admin depende de los permisos
efectivos, no del rol base.

### Sesiones (RN-19)

Sesión JWT de **12 h**, renovada cada hora (`src/lib/session-guard.ts`). Cada `User` tiene
`sessionVersion`; el token guarda la versión al iniciar sesión (`sv`) y el callback
`jwt()` de `auth.ts` invalida la sesión (devuelve `null`) si el usuario fue eliminado,
desactivado o su versión cambió. `getEffectivePermissions` devuelve vacío para usuarios
inactivos. **Toda ruta que desactive un usuario o cambie su contraseña, usuario, rol o rol
personalizado debe incluir `...sessionRevocationData()` en el `update`.** La auditoría
nunca guarda hashes de contraseña. Los permisos individuales se resuelven en cada
request: no exigen volver a iniciar sesión.

**Inventory comparte la cookie pero no la base** (I-H1b): pregunta por la sesión en
`POST /api/inventory-permissions/session` con un token cifrado con `NEXTAUTH_SECRET` y la sal
`SESSION_CHECK_SALT` (distinta de la de la cookie, así que una cookie robada no sirve). La
respuesta sale de `resolveSessionState()` (`src/lib/session-state.ts`), **la misma función
del callback `jwt()`**: no dupliques esa lógica. Cambiar la sal rompe a Inventory.

### Inicio de sesión (CP-45, CP-46)

`authorize` vive en `src/lib/login.ts`. **bcrypt corre siempre**, también contra un hash de
relleno si el usuario no existe o está desactivado, para que el tiempo no revele qué
usuarios existen. El **límite de intentos** está en `src/lib/login-throttle.ts`, sobre la
tabla `LoginThrottle` (sin `tenantId`: el intento ocurre antes de conocer el tenant):
5 fallos por usuario+IP, 20 por usuario o 15 por IP (contra cualquier usuario) en 15 min
bloquean 15, 30 y luego 60 min. Un login correcto borra los contadores del usuario, **no el
de la IP**; desbloquear desde Usuarios sí libera las IP desde las que falló. Si esa
tabla falla, el login sigue sin límite (falla abierta, queda en el log). PROPRIETARY y
SUPERADMIN desbloquean y restablecen contraseñas desde Usuarios del portal
(`POST /api/admin/users/[id]/unlock`). **Toda ruta que cambie una contraseña debe llamar
`clearLoginLock(username)`**, y toda ruta que pida la contraseña actual la comprueba con
`rejectWrongPassword()` (`src/lib/current-password.ts`), que usa los mismos contadores.
Las contraseñas nuevas exigen 10 caracteres (`newPasswordSchema` de `src/lib/password-policy.ts`).

### Techo de delegación (RN-20)

`src/lib/delegation.ts`. Salvo el PROPRIETARY, **nadie otorga permisos que no tiene ni
gestiona a un usuario con permisos que él no tiene** (restablecer su clave incluido), y
**nadie se cambia a sí mismo** el rol, el rol personalizado, el estado ni los permisos
individuales. Toda ruta que asigne un rol, un rol personalizado o permisos, o que cree o
edite un rol personalizado, pasa por `checkTargetChange` / `ungrantable`. Un ADMIN o
SUPERADMIN con su rol base puede delegar las categorías del inventario diario (las opera
por su rol). PROPRIETARY y SUPERADMIN abren Usuarios del portal aunque no tengan
`users:view`, solo para desbloquear y restablecer claves. Si el PROPRIETARY olvida su clave:
`scripts/reset-password.mjs <usuario> --si` (nunca `prod-reset-users.mjs`, que borra a todos).

### Directory Structure

- `src/app/(auth)/` — Rutas de autenticación (login) — único route group
- `src/app/admin/` — Portal de administración (dashboard, personal, horas, horarios, propinas, reportes, roles, usuarios, auditoría, festivos, configuración). Acceso por permisos efectivos.
- `src/app/portal/` — Portal de empleado (mi quincena, mi horario, perfil). Rol EMPLOYEE.
- `src/app/api/` — API routes (`admin/*`, `employee/*`, `auth/*`, `cron/*`, `inventory-permissions/*`)
- `src/components/ui/` — shadcn/ui primitives
- `src/components/admin/` — Componentes específicos del admin
- `src/components/portal/` — Componentes del portal empleado
- `src/components/shared/` — Componentes compartidos (AdminSidebar, PortalNav)
- `src/lib/` — Utilidades core: auth.ts, db.ts, holidays.ts, special-days.ts, shift-times.ts, payroll.ts, payroll-report.ts, feature-flags.ts, color-contrast.ts, utils.ts
- `src/lib/pdf/` — Plantilla PDF de nómina
- `src/lib/excel/` — Plantilla Excel de nómina
- `src/types/` — Tipos TypeScript compartidos
- `docs/manual/` — Manual de usuario (`.md` fuente y `.pdf` generado); `docs/manual/img/` son sus capturas (**generadas** con `node scripts/capture-docs-screenshots.mjs`, no editar a mano)

### Data Flow

- Server Components leen de base de datos directamente vía `prisma` client
- Mutaciones van por API routes (POST/PUT/DELETE) llamadas desde componentes cliente
- NUNCA hacer fetch desde Server Component a una API route propia — usar Prisma directamente
- Todas las queries incluyen `where: { tenantId: session.user.tenantId }` — aislamiento de datos por `tenantId` (aunque cada BD tenga un solo cliente)

### Key Patterns

- Aislamiento por `tenantId`: TODOS los modelos lo tienen y TODA query filtra por él desde session. **No es un SaaS multi-tenant compartido** — cada cliente se despliega aparte con su **propia base de datos** (un único tenant por BD); el `tenantId` es aislamiento de datos heredado del diseño.
- `isSpecial` en TimeEntry se calcula en el servidor al crear/editar (nunca en cliente) con `isSpecialDayForTenant()` de `@/lib/special-days` — domingo ∪ festivo nacional ∪ festivo personalizado del tenant (`Holiday`). NO usar `isSpecialDay` de `holidays.ts` en rutas nuevas: ignora los festivos del cliente.
- Crear/editar/eliminar un `Holiday` dispara **recálculo retroactivo** de `isSpecial` y de las propinas de las fechas afectadas (`recalculateSpecialForDates`).
- Reglas de turno en `@/lib/shift-times` (isomorfo cliente+servidor): cruce de medianoche hasta las **02:00**, tope de **15 h/día**, aviso (no bloqueo) a partir de **8 h/día**, máx. **2 turnos/día** sin solaparse. El servidor es la autoridad: revalidar también en el `PUT`.
- Quincenas: usar los helpers de `utils.ts` (`getBiweeklyPeriodForDate`, `getCurrentBiweeklyPeriod`, `lastDayOfMonth`); no duplicar el cálculo ni usar `toISOString` para fechas.
- **Cadena del pago (invariante).** `grossPay` = horas × tarifa. `netPay` = `grossPay + totalAdjustments` (los ajustes YA están dentro del neto). `finalPay` = `clampFinalPay(netPay, bonos, descuentos)`. **Las propinas nunca entran en el total a pagar** — se informan aparte. Las cuatro superficies (pantalla, PDF, Excel, portal del empleado) deben pasar `netPay` a `clampFinalPay`, nunca `netPayWithTips`; hay pruebas que fallan si divergen.
- **Historial del empleado (RN-22, RN-23).** El valor de hora tiene vigencia (`EmployeeRate`):
  cada registro de horas se paga con la tarifa de mayor `effectiveFrom` <= su fecha, así un
  cambio con fecha X no toca lo devengado antes de X. Los periodos activos
  (`EmployeeActivePeriod`, `endDate` = último día trabajado, inclusive) deciden quién sale en
  un reporte, un horario o un reparto de propinas: quien estuvo activo algún día del rango,
  aunque hoy esté inactivo. En el reporte de pago figura además quien tiene un ajuste en el
  rango (`inPayrollReportWhere`), sin los bonos ni descuentos fijos, que solo aplican a quien
  estuvo activo (`fixedItemRefs`). Usar `activeInRangeWhere` / `isActiveOn` / `rateForDate` de
  `@/lib/employee-history`, **nunca `active: true`** para filtrar por periodo, ni
  `employee.hourlyRate*` para calcular: son la caché del estado de hoy. Las rutas de horas y
  horarios rechazan días inactivos con `inactiveDaysError` (`@/lib/employee-activity`).
- **Porcentaje de propinas con vigencia (RN-25).** El reparto del día D usa la fila de
  `EmployeeTipPercent` de mayor `effectiveFrom` <= D (`tipPercentForDate`), nunca
  `employee.tipPercent`, que es la caché de hoy. Cambiarlo recalcula solo los días desde su
  fecha hasta el siguiente cambio, en la misma transacción: todo o nada.
- **Ajustes de pago por período.** Un `PayAdjustment` pertenece a un reporte si su `periodStart` cae dentro de `[from, to]` (anclaje en el inicio, no contención). Así un ajuste con el rango desalineado no desaparece y un reporte de varios meses los trae todos sin duplicar. Corregir sus fechas exige `pay_adjustments:edit_period` (PROPRIETARY y SUPERADMIN).
- **Bonos y descuentos con vigencia (RN-26).** Cada quincena usa la fila de `BonusVersion` /
  `DiscountVersion` de mayor `effectiveFrom` <= su primer día (`configForQuincena`), nunca los
  valores de `Bonus`/`Discount`, que son el último cambio. Solo cuentan las quincenas en que el
  empleado estuvo activo algún día. Las dos familias comparten `@/lib/fixed-item-service`:
  escribir siempre con `saveFixedItemVersion`, dentro de la transacción que cambia la fila.
- **Suma de horas en milisegundos enteros** (`calculatePayroll`): sumar horas con decimales hacía
  que el orden de los registros moviera el pago 1 peso.
- **Bonos y descuentos recurrentes en rangos largos.** `biweeklyPeriodsInRange(from, to)` descompone el rango en quincenas y el bono se aplica una vez por quincena. Un rango que no contenga ningún inicio de quincena cae al comportamiento histórico (una sola aplicación).
- **Concursos e incentivos** (`/admin/contests`): premios financiados con un % adicional
  de las propinas. La invariante que sostiene el módulo, por día, es
  `TipEntry.totalAmount = menaje + contestReserved + netAmount`; el neto se obtiene
  **por resta**, nunca por porcentaje, para que la suma cuadre al peso, y se reparte
  completo: los pesos que sobran al redondear van a las fracciones mayores. Solo un concurso
  `ACTIVO` reserva; al `FINALIZAR` su reserva se congela (`fixedAmount`) y ya no la mueve
  un recálculo posterior. Cancelar un concurso o declarar un ítem desierto **no tienen
  código propio**: cambian el estado y recalculan, la reserva queda `DEVUELTA` y el dinero
  vuelve al reparto. El único punto que decide qué descuenta un día es
  `resolveContestDeductionsForDate()` en `contest-service.ts`.
- El bono de concurso es **informativo**: aparece en reportes y portal junto a las
  propinas, pero NUNCA entra en `finalPay`.
- **Rutas de la API (CP-49, CP-50).** Leer el cuerpo con `readJsonBody(req)` de
  `@/lib/api-response` (un JSON roto responde 400, no 500) y separar las guardias:
  `if (!session) return unauthorized();` (401) y luego `if (!permiso) return forbidden();`
  (403). `src/app/api/__tests__/api-contract.test.ts` falla si una ruta vuelve a
  `await req.json()` sin guarda o mezcla los dos casos en un 401.
- **Horas sin solapes (RN-24).** Dos turnos del mismo empleado no pueden compartir minutos:
  se pagarían dos veces. `findTimeEntryConflict` (`src/lib/time-entry-rules.ts`) lo revisa al
  crear y al editar, incluidos el segundo tramo y la madrugada del día vecino, dentro de
  `serialTransaction` (`src/lib/serial-transaction.ts`), que toma el candado de la base antes de
  leer. Usar `serialTransaction` en todo «comprobar y luego escribir»; adentro, solo `tx`.
  `TimeEntryForm` avisa antes con `findShiftOverlap`, sin opción de continuar; el servidor decide.
- **Altas con acceso (RN-21).** Validar el usuario ANTES de crear nada y crear empleado +
  `User` en una sola `$transaction`; un `P2002` dentro responde 409 sin dejar huérfanos.
- **Logo (H9, CP-51).** El formato se decide por los bytes del archivo (`detectLogoType` de
  `@/lib/logo-validation`), no por su nombre: solo PNG, JPG y WEBP. No se acepta SVG.
- **Horarios.** Cambiar la fecha de inicio en la parrilla **mueve** los turnos capturados con la
  semana (`moveShiftsToWeek` de `@/lib/schedule-week`): nunca los descarta. El aviso push sale
  de `notifyScheduleEmployees` (`@/lib/schedule-notify`) al **publicar** y al **editar un horario
  ya publicado**: lo reciben todos los que figuran en el horario, con turno o con descanso, les
  haya cambiado algo o no. A quien una edición deja sin ninguna celda se le avisa una vez, con su
  propio mensaje; quien nunca tuvo ninguna no recibe nada. Un borrador no avisa.
- **Sin diálogos nativos.** No usar `window.confirm` / `alert`: las confirmaciones van en
  `AlertDialog` y los avisos en `toast` (sonner), con el diseño del sistema.
- Auto-contraste: usar `getContrastText(hex)` de `@/lib/color-contrast` para texto sobre fondos custom.

## Design System

### Colores (Light Mode)
- `--background`: #FAF7F2
- `--primary`: #C1643F (override por tenant)
- `--secondary`: #8B6355 (override por tenant)
- `--border`: #E0D5CA
- `--muted`: #F2EDE6
- Text primario: #2C1F15 / Text muted: #7A6358

### Typography
- Headings: Plus Jakarta Sans, 600-700
- Body/UI: Inter, 400-500
- Números/tablas: JetBrains Mono, 400

## Environment Variables

Plantilla completa en `.env.example`. Matriz por cliente en [DESPLIEGUES.md](docs/operacion/DESPLIEGUES.md).

**Se validan al arrancar** (H11, CP-52): `src/instrumentation.ts` llama a `assertEnv()` de
`src/lib/env.ts`. Sin `TURSO_DATABASE_URL`, sin secreto de sesión o con una base `libsql://`
sin token, el servidor **no arranca** y el mensaje nombra la variable (nunca su valor). Lo
opcional a medias (Cloudinary, Web Push, formatos) solo deja un aviso `[env]` en el log.
Una variable nueva se agrega al esquema, a `ENV_KEYS` y a `.env.example` (una prueba lo exige).

### Local — `.env.local`
| Variable | Descripción |
|----------|-------------|
| `TURSO_DATABASE_URL` | En local apunta a `file:./dev.db` |
| `NEXTAUTH_SECRET` | Secreto JWT (32+ chars) |
| `NEXTAUTH_URL` | `http://localhost:3000` |

### Operación
- `/api/health` es pública y la consulta el monitor externo (`docs/operacion/MONITOREO.md`). Busca las
  tablas de las últimas migraciones: al agregar una que el código necesite para arrancar, súmala ahí.
- Migrar un cliente: workflow manual `migrate-db.yml` (`docs/operacion/DESPLIEGUES.md`). Un script
  nuevo se agrega a la lista `MIGRACIONES` de `scripts/migrar-cliente.mjs` y a las opciones del workflow.
- Backups: diarios y cifrados, en el repositorio **privado** `Nomina-Xpress-Backups`
  (`scripts/store-backup.sh`). Este repositorio es público: nunca subir una copia como artefacto.
- Simulacro de restauración: `scripts/verificar-backup.mjs` (`docs/operacion/BACKUP.md`).

### Producción (Vercel env vars)
| Variable | Descripción |
|----------|-------------|
| `TURSO_DATABASE_URL` | `libsql://nomina-xpress-xxxx.turso.io` (BD propia por cliente) |
| `TURSO_AUTH_TOKEN` | Token de Turso |
| `NEXTAUTH_SECRET` / `NEXTAUTH_URL` | Secreto JWT (32 chars) / URL del despliegue |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | Almacenamiento de logos |
| `CRON_SECRET` | Protege `/api/cron/audit-purge` (Vercel Cron) |
| `AUDIT_RETENTION_MONTHS` | Meses de retención de auditoría (opcional, def. 6) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Web Push |
| `NEXT_PUBLIC_INVENTARIO_APP_URL` | Feature flag del módulo inventario (si vacío/ausente = OFF) |
| `AUTH_COOKIE_DOMAIN` | Dominio de la cookie de sesión compartida con inventario (p. ej. `.cucinadeifiori.com`). Sin definir = cookie host-only por defecto |
| `BACKUP_GPG_PASSPHRASE` | (Secret de GitHub Actions, no de Vercel) cifra los backups |
| `BACKUP_REPO_KEY` | (Secret de GitHub Actions) llave que solo escribe en `Nomina-Xpress-Backups` |
| `DB_TARGETS` | (Secret de GitHub Actions) JSON `[{name,url,token}]` por cliente; usado por backup-db.yml y migrate-db.yml |

## Reglas No Negociables

Aplican a **todo cambio futuro**: seguridad, robustez y escalabilidad no son opcionales.

1. **Aislar por `tenantId` siempre.** Toda query incluye `where: { tenantId: session.user.tenantId }` (cada cliente tiene su propia BD con un único tenant; no se comparte BD entre clientes).
2. **TypeScript strict, cero `any`.** Los cálculos de nómina con tipos incorrectos = salarios erróneos.
3. **`isSpecial` siempre en servidor.** El servidor tiene `date-holidays` y timezone correcto.
4. **Zod en todas las entradas.** Todo input de usuario pasa por schema Zod antes de tocar Prisma.
5. **Server Components por defecto.** Solo `"use client"` cuando hay hooks o event handlers.
6. **Formato de moneda consistente.** Siempre usar `formatCurrency()` de `@/lib/utils`.
7. **Cero secretos en el repositorio.** Ni contraseñas, ni tokens, ni URLs de producción con credenciales. El repositorio es público y tiene secret scanning y push protection activos.
8. **Migración antes que código.** Un cambio de esquema se aplica con su script en el demo antes del merge y en cada cliente antes de promoverlo (ver `docs/operacion/DESPLIEGUES.md`).
9. **Toda ruta de la API se declara en `src/test/route-manifest.ts`** con su permiso y un cuerpo válido. Con eso se prueba sola: sin sesión, sin permiso, datos de otro restaurante y JSON roto (CP-21 a CP-24, CP-49). Una ruta sin declarar hace fallar el CI.
10. **Toda pantalla de `/admin` llama a `requirePagePermission`** y cabe en un celular de 375 px (CP-20, CP-39). Las dos pruebas leen las carpetas de `src/app`: una pantalla nueva entra sola.
11. **Ninguna consulta dentro de un ciclo.** El número de consultas no depende de cuántos empleados haya; `escalabilidad.db.test.ts` lo mide con 10 y con 100 (CP-37, CP-38). Los listados que crecen con el tiempo se paginan (`src/lib/pagination.ts`).
12. **Lo que guarda varias cosas va en una transacción**, y se prueba que un fallo a la mitad no deja nada a medias.
13. **Los PDF no cortan contenido:** un bloque `wrap={false}` debe caber en una hoja; si puede crecer, se parte entre filas.
14. **Los mínimos solo suben.** Cobertura (`vitest.config.ts`) y mutación (`stryker.config.mjs`) no se bajan para que pase el CI, y no se saltan pruebas (`skip`).
15. **Cada caso del Plan de Calidad lleva su etiqueta** `[CP-nn]` o `[RN-nn]` en el título de la prueba.
