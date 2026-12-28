#!/usr/bin/env bash
# Guarda respaldos YA CIFRADOS en el repositorio privado de backups, cada uno en su propia rama
# (sin historia común: borrar la rama borra la copia y el repositorio no crece sin límite).
#
#   store-backup.sh guardar <carpeta> <rama>   sube los .gpg de la carpeta a esa rama
#   store-backup.sh depurar                    borra las copias diarias vencidas (ver backup-retention.mjs)
#
# Env: BACKUP_REPO_KEY  llave de despliegue que solo abre ese repositorio
#      BACKUP_REMOTE    (opcional) otro destino; lo usan las pruebas
set -euo pipefail

REMOTE="${BACKUP_REMOTE:-git@github.com:Camilo1408/Nomina-Xpress-Backups.git}"
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -z "${BACKUP_REMOTE:-}" ]; then
  : "${BACKUP_REPO_KEY:?Falta el secret BACKUP_REPO_KEY}"
  (umask 077; printf '%s\n' "$BACKUP_REPO_KEY" > "$TMP/key")
  # Huella publicada por GitHub (https://api.github.com/meta): sin ella no se envía nada.
  echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "$TMP/hosts"
  export GIT_SSH_COMMAND="ssh -i $TMP/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$TMP/hosts"
fi

case "${1:-}" in
  guardar)
    DIR="${2:?Falta la carpeta}"; BRANCH="${3:?Falta la rama}"
    [ -n "$(ls -A "$DIR")" ] || { echo "::error::No hay nada que guardar en $DIR"; exit 1; }
    # Nunca sale de aquí un archivo sin cifrar.
    for f in "$DIR"/*; do
      case "$f" in *.sql.gpg) ;; *) echo "::error::$(basename "$f") no está cifrado: no se guarda nada"; exit 1;; esac
    done
    git init -q "$TMP/repo"
    cp "$DIR"/*.sql.gpg "$TMP/repo/"
    cd "$TMP/repo"
    git checkout -q --orphan copia
    git add .
    git -c user.name="Backups" -c user.email="backups@users.noreply.github.com" commit -q -m "$BRANCH"
    # Con "+": repetir el backup del mismo día reemplaza su copia.
    git push -q "$REMOTE" "+HEAD:refs/heads/$BRANCH"
    # Se da por guardada solo si el remoto tiene exactamente este commit.
    [ "$(git ls-remote "$REMOTE" "refs/heads/$BRANCH" | cut -f1)" = "$(git rev-parse HEAD)" ] || { echo "::error::La copia no quedó en el destino"; exit 1; }
    echo "Guardado en $BRANCH: $(ls ./*.gpg | wc -l) archivo(s)"
    ;;
  depurar)
    git ls-remote --heads "$REMOTE" | cut -f2 | sed 's#^refs/heads/##' > "$TMP/ramas"
    node "$HERE/backup-retention.mjs" < "$TMP/ramas" > "$TMP/vencidas"
    git init -q "$TMP/repo"
    while read -r b; do
      git -C "$TMP/repo" push -q "$REMOTE" --delete "refs/heads/$b"
      echo "Borrada por antigüedad: $b"
    done < "$TMP/vencidas"
    ;;
  *) echo "Uso: store-backup.sh guardar <carpeta> <rama> | depurar"; exit 1 ;;
esac
