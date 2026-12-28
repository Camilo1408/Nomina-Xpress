# Protección de ramas

Lo aplica el propietario con su cuenta de GitHub. Requiere `gh` con sesión iniciada.

## Estado comprobado el 28/12/2026

- `main` y `client/cucina-fiori` exigen los cuatro jobs: «Tipos, lint, pruebas y build», «E2E (Playwright)»,
  «Integración con Inventory» y «Secretos (gitleaks)». La regla alcanza también a los administradores.
- Ninguna de las dos admite `push --force` ni borrado.

Los comandos siguientes son los que dejan ese estado. Sirven para restablecerlo o para proteger la
rama de un cliente nuevo (sección 2, cambiando el nombre de la rama).

## 1. Exigir los cuatro jobs en `main`

Hacerlo **después** de integrar el PR que agrega «Secretos (gitleaks)». Si se exige antes, los PRs
abiertos que no tienen ese job quedan esperando un resultado que nunca llega.

```powershell
gh api -X PATCH repos/Camilo1408/Nomina-Xpress/branches/main/protection/required_status_checks -F strict=false -f "contexts[]=Tipos, lint, pruebas y build" -f "contexts[]=E2E (Playwright)" -f "contexts[]=Integración con Inventory" -f "contexts[]=Secretos (gitleaks)"
```

## 2. Proteger `client/cucina-fiori`

Impide forzar y borrar la rama, y exige que el commit ya haya pasado los cuatro jobs en `main`. El
avance normal por fast-forward sigue funcionando, siempre que se espere a que el CI de `main` termine.

```powershell
gh api -X PUT "repos/Camilo1408/Nomina-Xpress/branches/client%2Fcucina-fiori/protection" -F "required_status_checks[strict]=false" -f "required_status_checks[contexts][]=Tipos, lint, pruebas y build" -f "required_status_checks[contexts][]=E2E (Playwright)" -f "required_status_checks[contexts][]=Integración con Inventory" -f "required_status_checks[contexts][]=Secretos (gitleaks)" -F enforce_admins=true -F required_pull_request_reviews=null -F restrictions=null -F allow_force_pushes=false -F allow_deletions=false
```

## 3. Comprobar

```powershell
gh api repos/Camilo1408/Nomina-Xpress/branches/main/protection/required_status_checks --jq ".contexts"
```

El job de integración prueba contra el `main` de Inventory. Si un cambio incompatible entra allá,
los PRs de Nómina quedarán bloqueados hasta corregirlo.
