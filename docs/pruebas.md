# Pruebas

Cada paquete tiene su propia suite. Necesitas Node 24 y haber corrido `npm ci` en la carpeta. Ninguna prueba necesita
Docker, PostgreSQL ni Redis: las bases de datos de las pruebas son PostgreSQL en memoria (PGlite), y no se llama a ningún
modelo ni a Meta.

| Paquete | Comando | Qué prueba |
|---|---|---|
| `backend/` | `npm test` | API: módulos, permisos, migraciones, cifrado, trabajos |
| `agente-ia/` | `npm test` | Comprueba tipos y corre las pruebas del agente: turnos, herramientas, salvaguardas, abuso |
| `frontend-crm/` | `npx ng test --watch=false --browsers=ChromeHeadless` | Componentes y servicios del panel (necesita Chrome o Chromium) |
| `meta-simulador/` | `npm test` | El simulador de la API de Meta |

```bash
cd backend && npm ci && npm test
cd agente-ia && npm ci && npm test
cd frontend-crm && npm ci && npx ng test --watch=false --browsers=ChromeHeadless
cd meta-simulador && npm ci && npm test
```

Para compilar: `npm run build` en `backend/`, `agente-ia/` y `meta-simulador/`; `npm run build:prod` en `frontend-crm/`.

## Probar solo una parte

- Backend: `PRUEBAS_SOLO='<expresión regular de la ruta>' npm test` corre solo los archivos que la cumplan, por ejemplo
  `PRUEBAS_SOLO=pipeline npm test`. También: `node --import tsx --test test/<archivo>.test.ts`.
- Agente: igual con `test/<archivo>.test.ts`.
- Panel: `npx ng test --watch=false --include='**/ruta/*.spec.ts'`.

Las suites son pesadas (compilan TypeScript y arrancan bases en memoria). En un equipo con poca memoria, corre un paquete a
la vez.

## Integración continua

`.github/workflows/ci.yml` hace en cada *push* y *pull request*: valida `docker-compose.yml` con todos los perfiles y la
capa de producción, revisa la sintaxis de los scripts, compila y prueba backend, agente, panel y simulador, y construye
las imágenes de Docker. No despliega nada.

## Probar la plataforma completa

- **Sin enviar mensajes reales**: `./instalar.sh --completo --simulador` crea una bandeja de WhatsApp simulada; escribe desde
  http://localhost:4301 ([whatsapp.md](whatsapp.md)).
- **Chatear con el agente**: en el panel, **Inteligencia artificial › Probar**; o el sandbox local (`AGENTE_SANDBOX=1` y
  `node ops/sandbox/servidor.mjs`, http://localhost:4180).
- **Evaluar el agente con un modelo real**: `npm run eval:modelo` en `agente-ia/` (gasta tokens de tu proveedor) y
  `npm run eval:recuperacion` (búsqueda de conocimiento, sin modelo).
- **De punta a punta del panel**: [e2e/README.md](../e2e/README.md) (Playwright, instalado fuera del repositorio).
