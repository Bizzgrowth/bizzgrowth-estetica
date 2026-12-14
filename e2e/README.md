# Pruebas de punta a punta

Scripts reproducibles de pruebas e2e y de capturas del panel. Usan Playwright instalado fuera del repo (el global de
`npm root -g`, o la carpeta que indique `PLAYWRIGHT_DIR`), sin instalar nada en este repo.

## Qué hay aquí

Cada carpeta agrupa las capturas y comprobaciones de una pantalla o flujo del panel. Corren contra una compilación del
panel con datos inventados (marcados «[EJEMPLO]»), sin tocar ningún servidor real:

- `panel-ia/`: la categoría de inteligencia artificial del panel con la compilación `demo-ia`
  (`cd frontend-crm && npx ng build --configuration demo-ia`) y la franja «DATOS DE EJEMPLO».
  - `auditar-celular.cjs <dist/demo-ia/browser> [salida.json]`: cada sección a 360x740, 390x844, 768x1024 y 1280x800;
    comprueba que nada desplaza de lado y que los botones se ven enteros (44 px en el celular).
    `SIN_FRANJA=1` para medir sin la franja; `CAPTURAS=<carpeta> SOLO_ANCHO=390` deja una captura por sección.
- `capas-overlays/` y `chatwoot-audio/`: lo mismo para esos flujos.

## Suites del repo

`npm test` en `backend/` y `agente-ia/`, y `npx ng test --watch=false` en `frontend-crm/`.
