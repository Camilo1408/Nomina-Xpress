# Historial del empleado: periodos activos y valor de hora con vigencia

Fecha: 2026-12-14 · Rama: `feat/historial-empleado` · Reglas nuevas: RN-22, RN-23

## Problema

1. El pago no se guarda: `calculatePayroll` multiplica las horas por el valor de hora
   **actual** del empleado. Un aumento hoy reescribe todas las quincenas pasadas.
2. Los reportes (nómina, turnos, Excel, PDF), los horarios y el reparto de propinas filtran
   `active: true`. Al desactivar a alguien desaparece también de los periodos en que trabajó,
   y si se recalcula un día de propinas pasado pierde su parte.

## Decisiones del propietario (2026-12-14)

| Tema | Decisión |
|---|---|
| Cambio de valor de hora con fecha anterior | Se permite cualquier fecha; antes de guardar se avisa cuántos registros de horas y quincenas se recalculan. Lo anterior a esa fecha no cambia. |
| Fecha de desactivación | Elegible (pasada, hoy o futura); por defecto hoy. Es el **último día trabajado**. |
| Bonos y descuentos fijos en la quincena de salida | Completos, como hoy. Si hace falta, el admin corrige con un ajuste. |
| Horas registradas después del último día al desactivar | Se bloquea la desactivación y se listan los registros que sobran. |
| Usuario del portal al desactivar | No cambia: se gestiona aparte en Usuarios, como hoy. |
| Fecha de ingreso al crear | Campo nuevo, por defecto hoy; no se aceptan horas anteriores. |
| Historial de tarifas anterior a esta versión | No se reconstruye: todo el pasado queda con la tarifa actual. Ningún reporte cambia al desplegar. |

## Modelo

```prisma
model EmployeeRate {            // RN-22
  id                String   @id @default(cuid())
  tenantId          String
  employeeId        String
  effectiveFrom     String   // YYYY-MM-DD, rige desde este día inclusive
  hourlyRateNormal  Float
  hourlyRateSpecial Float
  createdAt         DateTime @default(now())
  createdBy         String?
  @@unique([employeeId, effectiveFrom])
}

model EmployeeActivePeriod {    // RN-23
  id         String  @id @default(cuid())
  tenantId   String
  employeeId String
  startDate  String  // YYYY-MM-DD inclusive
  endDate    String? // último día trabajado, inclusive; null = sigue activo
  @@index([tenantId, employeeId])
}
```

- **RN-22.** Las horas de un día se pagan con la tarifa cuyo `effectiveFrom` es el mayor
  ≤ fecha del registro. Si no hay ninguna anterior (registro previo a la primera tarifa) se usa
  la más antigua. Un cambio con vigencia X solo afecta registros con fecha en [X, siguiente
  cambio). Registrar dos veces la misma vigencia sustituye la tarifa de ese día.
- **RN-23.** Un empleado está activo el día D si algún periodo cumple
  `startDate ≤ D ≤ endDate` (o `endDate` nulo). Aparece en un reporte, horario o reparto de
  propinas si alguno de sus periodos se cruza con el rango. No se aceptan registros de horas ni
  turnos en días en que no estuvo activo.
- `Employee.active` y `Employee.hourlyRate*` se conservan como caché del estado de **hoy**
  (pantallas y listas). El cálculo nunca los usa cuando hay historial.

## Comportamiento

**Desactivar** (`PUT /api/admin/employees/[id]` con `active:false, deactivationDate?`): cierra el
periodo abierto con `endDate = deactivationDate` (por defecto hoy, en hora de Colombia). Rechaza
(409) si la fecha es anterior al inicio del periodo o si hay registros de horas posteriores
(hay que borrarlos o moverlos antes; quedarían fuera de todo reporte sin aviso).
`active` = activo hoy.

**Reactivar** (`active:true, reactivationDate?`): abre un periodo nuevo desde esa fecha (por
defecto hoy); debe ser posterior al `endDate` del último periodo. Las quincenas del intervalo
inactivo siguen sin mostrarlo.

**Cambiar tarifa** (`hourlyRateNormal/Special` + `rateEffectiveFrom?`, por defecto hoy): inserta
o sustituye la fila de `EmployeeRate`. `GET /api/admin/employees/[id]/rate-impact?from=X`
devuelve cuántos registros y qué quincenas cambiarían, para el aviso del formulario.

**Crear empleado**: periodo desde `startDate` (campo «Fecha de ingreso», por defecto hoy) y
tarifa inicial con la misma vigencia.

**Reporte de nómina/turnos** (pantalla, Excel, PDF): incluye a los empleados con periodo que se
cruce con [from, to]. Las horas se agrupan por tarifa (`rateSegments`); con una sola tarifa el
reporte se ve igual que hoy. Si alguien sale a mitad de quincena aparece con lo trabajado hasta
su último día. Los bonos y descuentos fijos van completos.

**Propinas**: `collectEmployeeHoursForDate` reparte entre quienes estaban activos ese día, no
entre los activos de hoy. El reporte de propinas ya lee las distribuciones guardadas.

**Horarios**: la grilla muestra a quienes estuvieron activos algún día de la semana y bloquea
los días inactivos; el servidor rechaza turnos en esos días.

## Migración

`prisma/turso-migrate-historial-empleado.mjs` (idempotente, `--rollback` borra las dos tablas):
1. Crea las tablas e índices si no existen.
2. Por cada empleado sin tarifas: una fila `effectiveFrom = '2000-01-01'` con su tarifa actual.
3. Por cada empleado sin periodos: `startDate = '2000-01-01'`; si está inactivo,
   `endDate` = su último registro de horas, o la fecha del último `DEACTIVATE` en
   `AuditLog`, o la de `updatedAt`, en ese orden. El registro va primero: en Fiori los
   inactivos se desactivaron en una limpieza meses después de su último día trabajado.

Hay que correrla en demo y en Fiori antes de desplegar.

## Pruebas (`*.db.test.ts` contra SQLite real)

- Desactivar a mitad de quincena: aparece en esa quincena con lo trabajado hasta su último día.
- Desactivado en reportes pasados (aparece) y futuros (no aparece); reactivación con hueco.
- Tarifa con vigencia pasada, hoy y futura: cada registro con su tarifa; lo anterior no cambia.
- Recalcular propinas de un día pasado tras desactivar conserva su parte.
- Rechazos: registro de horas o turno en día inactivo; desactivar con horas posteriores.
- Migración: idempotente sobre una base con datos existentes.

## Fuera de alcance

- Cambiar `tipPercent` sigue recalculando todo el histórico de propinas (mismo problema que
  el valor de hora, otra regla). Queda como seguimiento.
- Prorratear bonos y descuentos fijos (decidido: no).
