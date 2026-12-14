# frontend-crm

Panel web del CRM (Angular, Angular Material). Habla con la API por `/api`; en la imagen de Docker lo sirve nginx
(`nginx.conf`), que reenvía `/api` a la API.

## Carpetas

| Carpeta | Qué hay |
|---|---|
| `src/app/paginas/` | Pantallas: `entrar`, `panel/<módulo>` (leads, clientes, agenda, pagos, campañas, servicios, inventario, documentos, IA, conexiones...), `pipeline-asesoras` y las páginas que se muestran dentro de Chatwoot |
| `src/app/core/` | Menú y estructura (`layout/`), guardas de rutas y permisos, interceptores, componentes compartidos y estilos |
| `src/app/app.routes.ts` | Rutas |
| `public/assets/i18n/es.json` | Textos del panel |
| `public/chatwoot/` | Scripts que añaden las pestañas y botones del CRM dentro de Chatwoot (los carga `cargador.js`) |
| `public/marca/`, `favicon.*`, `manifest.webmanifest` | Marca |

## Comandos

```bash
npm ci
npm start                       # servidor de desarrollo (http://localhost:4200)
npm run build:prod              # compilación de producción
npx ng test --watch=false --browsers=ChromeHeadless   # pruebas (necesita Chrome o Chromium)
npm run lint
```

El servidor de desarrollo espera la API en el mismo origen; lo más simple es levantar el CRM con Docker
(`../instalar.sh`) y usar el panel en el puerto 3000. Los permisos, roles y modelos vienen de
[`../contratos`](../contratos). Más: [../docs/personalizar.md](../docs/personalizar.md).
