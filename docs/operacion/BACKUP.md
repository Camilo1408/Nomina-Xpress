# Backups de base de datos — Nómina Xpress (per-cliente)

Todos los despliegues salen de un solo código base (`main`); cada cliente tiene
su **propia base Turso**. Los backups son **por cliente**: un workflow de GitHub
Actions vuelca, cifra y archiva cada base de la lista `DB_TARGETS`.

## Cómo funciona

El workflow [`backup-db.yml`](../../.github/workflows/backup-db.yml) corre cada **día a las
08:00 UTC**, las 3:00 a. m. en Colombia (o manualmente desde **Actions → Backup diario de las
bases → Run workflow**). Por cada cliente en `DB_TARGETS`,
[`respaldar-cliente.sh`](../../scripts/respaldar-cliente.sh):

1. Vuelca la base con [`db-dump.mjs`](../../scripts/db-dump.mjs) (solo lectura) a
   `backup-<cliente>-<fecha>.sql`.
2. Lo restaura en una base temporal con [`verificar-backup.mjs`](../../scripts/verificar-backup.mjs)
   y compara filas, integridad y llaves foráneas. Si algo no cuadra, falla.
3. Lo cifra con GPG / AES-256 usando `BACKUP_GPG_PASSPHRASE` y borra el `.sql` en claro.

Después guarda los `.gpg` en el repositorio **privado**
[`Nomina-Xpress-Backups`](https://github.com/Camilo1408/Nomina-Xpress-Backups) con
[`store-backup.sh`](../../scripts/store-backup.sh), cada día en su propia rama
(`diario/AAAA-MM-DD`), y borra las copias vencidas. Si cualquier paso falla, abre un issue.

Este repositorio es público: una copia nunca se sube como artefacto, porque cualquier cuenta de
GitHub podría descargarla. `scripts/test-backup-storage.mjs` lo vigila en el CI.

## Secrets requeridos (GitHub → Settings → Secrets and variables → Actions)

| Secret | Valor |
|--------|-------|
| `DB_TARGETS` | **JSON array** con una entrada por cliente: `[{ "name": "...", "url": "libsql://...", "token": "..." }]` |
| `BACKUP_GPG_PASSPHRASE` | Passphrase para cifrar/descifrar los backups |
| `BACKUP_REPO_KEY` | Llave de despliegue con escritura **solo** en `Nomina-Xpress-Backups` |

Para cambiar `BACKUP_REPO_KEY`: generar otra con `ssh-keygen -t ed25519`, registrar la pública en
el repositorio privado (Settings → Deploy keys, con *Allow write access*), guardar la privada en
el secret y borrar la llave anterior.

Ejemplo de `DB_TARGETS` (una línea; incluye demo y cada cliente):

```json
[
  { "name": "demo",         "url": "libsql://nomina-xpress-db-camilo1408...turso.io",   "token": "eyJ..." },
  { "name": "cucina-fiori", "url": "libsql://nominaxpress-fiori-camilo1408...turso.io", "token": "eyJ..." }
]
```

> Los tokens quedan enmascarados en los logs (`::add-mask::`). `DB_TARGETS` es
> también lo que usa [`migrate-db.yml`](../../.github/workflows/migrate-db.yml).

## Cuánto duran y cuánto se puede perder

- **90 días** de copias diarias, más **la primera de cada mes por 12 meses**
  ([`backup-retention.mjs`](../../scripts/backup-retention.mjs)). Las de `antes-de-migrar/` y
  `historico/` no se borran solas. Si no hay ninguna copia de los últimos 7 días, no se borra nada.
- **Hasta 1 día de datos.** Al restaurar se pierde lo registrado desde la última madrugada. Turso
  guarda además su propio historial, cuyo alcance depende del plan; en un incidente, revisar
  primero ahí.

## Aviso si dejan de llegar copias

GitHub apaga los workflows programados de un repositorio público con 60 días sin actividad, y un
workflow apagado no falla: simplemente no corre. Por eso el repositorio privado tiene su propio
workflow diario, que falla (y GitHub envía un correo) si no hay copia de hoy ni de ayer.

## Genera la passphrase GPG

```bash
openssl rand -base64 32
```

Guárdala en un gestor de contraseñas; sin ella el backup cifrado es irrecuperable.

> **Incidente 2026-11-05:** la passphrase original se perdió (GitHub no permite leer
> un secret después de guardarlo) y se generó una nueva. Las copias anteriores a la
> ejecución `42074043553` (2026-11-05 17:24 UTC) **no se pueden descifrar**. Ese es el primer backup restaurable con la frase nueva.

> **Cambio del 2026-12-28:** la frase del 5 de noviembre no se encontró al hacer el simulacro y se
> generó otra. Las copias anteriores a la ejecución `52247634726` (2026-12-28 07:25 UTC) solo se
> abren con la frase vieja, si aparece. Al cambiarla, comprueba **antes** de tocar el secret que la
> nueva quedó guardada en el gestor.

### Rotar la passphrase

En PowerShell: genera 256 bits aleatorios, los guarda como secret y los copia al
portapapeles sin mostrarlos. Pégala de inmediato en el gestor de contraseñas y luego
vacía el portapapeles (`Set-Clipboard -Value $null`).

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $p = [Convert]::ToBase64String($b); gh secret set BACKUP_GPG_PASSPHRASE --repo Camilo1408/Nomina-Xpress --body $p; Set-Clipboard $p; Remove-Variable p, b
```

Después de rotarla, lanza el workflow a mano (**Actions → Backup diario de las bases → Run
workflow**) y comprueba que la copia nueva se descifra. Las anteriores siguen cifradas con la
frase vieja: consérvala en el gestor mientras existan.

## Agregar un cliente nuevo al backup

Edita el secret `DB_TARGETS` y añade una entrada `{ "name", "url", "token" }`. Nada
más — el próximo run lo respalda automáticamente.

---

## Restaurar un backup

### 1. Descargar la copia

En el [repositorio privado](https://github.com/Camilo1408/Nomina-Xpress-Backups), elige la rama
`diario/AAAA-MM-DD` y descarga el archivo del cliente: `backup-<cliente>-YYYY-MM-DD.sql.gpg`.

### 2. Descifrar

GPG pide la passphrase en la terminal, así no queda en el historial de comandos:

```bash
gpg --pinentry-mode loopback \
    --output backup-cucina-fiori-YYYY-MM-DD.sql \
    --decrypt backup-cucina-fiori-YYYY-MM-DD.sql.gpg
```

En Windows, el `gpg` de Git está en `C:\Program Files\Git\usr\bin\gpg.exe`.
Borra el `.sql` descifrado al terminar: contiene datos personales y hashes.

### 3. Restaurar

> ⚠️ El dump ejecuta `DROP TABLE IF EXISTS` + `CREATE`: **sobrescribe** la base
> destino. Restaura primero en una base **nueva/temporal**, verifica, y solo
> entonces apunta el cliente a ella (cambiando su `TURSO_*` en Vercel).

Con el script incluido (no requiere Turso CLI):

```bash
RESTORE_URL="libsql://<base-destino>...turso.io" \
RESTORE_TOKEN="<token-destino>" \
RESTORE_CONFIRM=si \
  node scripts/db-restore.mjs backup-cucina-fiori-YYYY-MM-DD.sql
```

Alternativa con Turso CLI: `turso db shell "<url-destino>" < backup-....sql`.

### 4. Verificar sin tocar producción

Con el archivo ya descifrado (paso 2):

```bash
node scripts/verificar-backup.mjs backup-cucina-fiori-YYYY-MM-DD.sql
```

Lo restaura en una base temporal de tu equipo, compara las filas de cada tabla con las que
tenía al hacer el backup, revisa integridad y llaves foráneas, dice cuánto tardó y borra la
copia. No se conecta a ninguna base remota. Requiere Node 24.

---

## Prueba de integridad (round-trip)

Verificado 2026-07-08: dump de cucina-fiori (solo lectura) → restauración en base
local → **19 tablas, 1383 filas, conteos idénticos**. El par
[`db-dump.mjs`](../../scripts/db-dump.mjs) / [`db-restore.mjs`](../../scripts/db-restore.mjs)
produce SQL estándar restaurable.

Verificado 2026-11-05: el backup **cifrado** de cucina-fiori (ejecución `42074043553`)
se descifró con la passphrase nueva y se restauró en una base SQLite temporal: 26 tablas,
`PRAGMA integrity_check` = `ok` y 0 violaciones de llave foránea.

## Simulacro trimestral (compuerta G15)

Cada 90 días. Un backup que nunca se restauró no está verificado.

1. Anota la hora y descarga la última copia (paso 1 de «Restaurar un backup»).
2. Descífralo tú (paso 2). La frase no se comparte con nadie, tampoco con un asistente.
3. Corre `scripts/verificar-backup.mjs` (paso 4).
4. Borra el `.sql` descifrado: contiene datos personales.
5. Agrega una fila. «Total» es desde la descarga hasta el resultado: lo que tardarías en
   tener los datos de vuelta. No anotes conteos de filas del cliente: el repositorio es público.

| Fecha | Ejecución del backup | Resultado | Duración del script | Total |
|---|---|---|---|---|
| 2026-11-05 | `42074043553` | Correcto (a mano, antes de existir el script) | no se midió | no se midió |
| 2026-12-28 | `52247634726` | Correcto | 0,3 s | 3 s, sin contar buscar la clave |
| **vence 2027-03-28** | | | | |
