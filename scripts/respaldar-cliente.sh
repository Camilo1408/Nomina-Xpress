#!/usr/bin/env bash
# Vuelca la base de UN cliente, comprueba que el volcado se restaura y lo deja cifrado.
#
#   respaldar-cliente.sh <cliente> <archivo.sql>   deja <archivo.sql>.gpg y borra el .sql
#
# Env: DB_TARGETS  JSON [{ name, url, token }]
#      PASSPHRASE  frase de cifrado
#
# El registro del workflow es público: la salida de los scripts, que trae conteos de filas del
# cliente, solo se muestra si algo falla.
set -euo pipefail

CLIENTE="${1:?Falta el cliente}"; SQL="${2:?Falta el archivo}"
: "${DB_TARGETS:?Falta el secret DB_TARGETS}" "${PASSPHRASE:?Falta el secret BACKUP_GPG_PASSPHRASE}"
HERE="$(cd "$(dirname "$0")" && pwd)"
LOG="$(mktemp)"
trap 'rm -f "$LOG" "$SQL"' EXIT

campo() { node -e 'const c = JSON.parse(process.env.DB_TARGETS).find((x) => x.name === process.argv[1]); process.stdout.write(String(c?.[process.argv[2]] ?? ""))' "$CLIENTE" "$1"; }
URL="$(campo url)"; TOKEN="$(campo token)"
[ -n "$URL" ] || { echo "::error::No hay un cliente «$CLIENTE» en DB_TARGETS"; exit 1; }
echo "::add-mask::$URL"
if [ -n "$TOKEN" ]; then echo "::add-mask::$TOKEN"; fi

mkdir -p "$(dirname "$SQL")"
DUMP_URL="$URL" DUMP_TOKEN="$TOKEN" node "$HERE/db-dump.mjs" "$SQL" > "$LOG" 2>&1 || { cat "$LOG"; echo "::error::Falló el volcado de $CLIENTE"; exit 1; }
node "$HERE/verificar-backup.mjs" "$SQL" > "$LOG" 2>&1 || { cat "$LOG"; echo "::error::El volcado de $CLIENTE no pasó la prueba de restauración"; exit 1; }
gpg --batch --yes --passphrase "$PASSPHRASE" --symmetric --cipher-algo AES256 --output "$SQL.gpg" "$SQL"
echo "$CLIENTE: volcado, probado y cifrado"
