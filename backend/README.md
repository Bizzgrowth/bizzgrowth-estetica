# backend

API y trabajos en segundo plano del CRM (NestJS + TypeScript, PostgreSQL, Redis con BullMQ). Se ejecuta como dos procesos de
la misma imagen: la **API** y el **worker** (`MODO_PROCESO`).

## Carpetas

| Carpeta | Qué hay |
|---|---|
| `src/modulos/` | Un módulo por área: leads, clientes, agenda, pipeline, campañas, pagos, órdenes, inventario, documentos, ia, conexiones, chatwoot... Cada uno suele tener `controlador-*.ts` (HTTP), `casos-*.ts` (lógica) y repositorio |
| `src/nucleo/` | Configuración, base de datos, migrador y semilla, cifrado, autenticación y guardias, auditoría, colas, límites |
| `src/integraciones/` | Chatwoot, Mercado Pago, plantillas de Meta |
| `src/agenda/`, `src/chatbot/` | Lógica de agenda (huecos, máquina de citas) y reglas del agente |
| `sql/` | Esquema (`001_esquema_inicial.sql`) y datos iniciales |
| `test/` | Pruebas |

El esquema y las migraciones se aplican al arrancar. **Un `.sql` nuevo debe añadirse a la lista `versiones` de
`src/nucleo/migrador.ts`**; si no, no se ejecuta. Al arrancar por primera vez, `src/nucleo/semilla.ts` crea el negocio de ejemplo y
sus usuarios (variables `SEED_*`).

Los tipos, permisos y validaciones compartidos con el panel y el agente están en [`../contratos`](../contratos).

## Comandos

```bash
npm ci
npm run build    # compila a dist/
npm start        # arranca la API (necesita PostgreSQL, Redis y las variables del .env)
npm test         # pruebas (PostgreSQL en memoria, sin Docker)
```

Variables: [../docs/configuracion.md](../docs/configuracion.md). Documentación de uso: [../docs/](../docs/README.md).
