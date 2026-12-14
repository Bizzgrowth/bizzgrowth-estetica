# ops

| Carpeta | Para qué |
|---|---|
| `postgres/init/` | Crea las bases y los roles (crm, agente, evolution) la primera vez que arranca Postgres |
| `litellm/` | Configuración del gateway del modelo (un alias por proveedor) |
| `chatwoot/` | `configurar.sh`: cuenta, bot del agente, equipos, etiquetas, usuarios técnicos, webhook hacia el CRM y pestañas del panel dentro de Chatwoot |
| `evolution/` | WhatsApp por QR: `conectar-numero.sh` e imagen propia |
| `simulador/` | Bandeja de WhatsApp Cloud contra el simulador de Meta (pruebas sin Meta) |
| `sandbox/` | Página local para chatear con el agente y ver qué hace (requiere `AGENTE_SANDBOX=1`) |
| `produccion/` | Proxy con TLS, límites, copias de seguridad y restauración para un servidor |

Todo se levanta desde la raíz: `./instalar.sh` (perfil `crm`) o `./instalar.sh --completo`.
