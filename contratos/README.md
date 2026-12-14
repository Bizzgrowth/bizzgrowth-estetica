# contratos

Paquete de TypeScript sin dependencias con lo que comparten la API (`backend/`), el panel (`frontend-crm/`) y el agente
(`agente-ia/`): tipos del modelo de datos, **permisos y roles** (`src/permisos.ts`, `src/roles-de-cuenta.ts`), validaciones,
textos y valores por defecto de la IA, y los contratos de cada módulo (agenda, pipeline, campañas, conexiones...).

Se importa como `@bizzgrowth-crm/contratos`. No tiene compilación propia: cada paquete lo compila con el suyo (`types` apunta a
`src/index.ts`). Un cambio aquí afecta a los tres: corre las pruebas de cada uno.

Para añadir un permiso: defínelo en `src/permisos.ts`, asígnalo a los roles que corresponda y úsalo en el controlador del
backend y en el menú o la guarda del panel.
