<div align="center">

# Bizzgrowth Estética

**CRM de código abierto para clínicas estéticas, con una asistente de IA que convierte cada consulta de WhatsApp en una cita con seña.**

Responde precios y horarios reales a cualquier hora, aparta la cita y cobra la seña en el mismo chat,
recuerda la cita 24 h y 2 h antes, pasa lo médico a la profesional y trae de vuelta a quien dejó el paquete a medias.

![Node 24](https://img.shields.io/badge/Node-24-339933?logo=node.js&logoColor=white)
![Angular 22](https://img.shields.io/badge/Angular-22-DD0031?logo=angular&logoColor=white)
![NestJS 10](https://img.shields.io/badge/NestJS-10-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16%20%2B%20pgvector-4169E1?logo=postgresql&logoColor=white)
![Chatwoot](https://img.shields.io/badge/Chatwoot-bandeja-1F93FF)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Licencia MIT](https://img.shields.io/badge/licencia-MIT-green)

[Instalación rápida](#instalación-rápida) · [Despliegue](#despliegue-en-tu-servidor) · [Guion de recorrido](docs/guion-demo.md) · [Documentación](docs/README.md)

</div>

---

## Qué es

Bizzgrowth Estética es [Bizzgrowth CRM](https://github.com/Bizzgrowth/bizzgrowth-crm) preparado para una clínica
estética: vocabulario de clínica (clientas, tratamientos, paquetes de sesiones, señas), su propia identidad visual y una
IA configurada con las reglas del sector. Reúne:

- un **panel** con inicio del día, leads, pipeline del recorrido de la clienta, agenda por profesional, señas,
  paquetes de sesiones, seguimiento de tratamientos y campañas de reactivación;
- una **asistente de IA** que atiende por WhatsApp (texto, audios y fotos de comprobantes) con el catálogo y la agenda
  reales de la clínica;
- una **bandeja de equipo en Chatwoot** para recepción, con las pestañas del CRM dentro de cada conversación.

## Qué dolores resuelve

| Dolor de la clínica | Cómo lo resuelve | Dónde se ve |
|---|---|---|
| Consultas de noche y fin de semana que nadie responde | La IA contesta en segundos con el precio por sesión y por paquete y tres horarios libres reales | WhatsApp · Inteligencia artificial › Probar |
| «¿Precio?» que no se convierte en cita | Precio del catálogo, horarios concretos y cupo apartado en la misma conversación | Agenda › Lo que agenda la IA |
| Inasistencias | Seña obligatoria para citas a más de un día (comprobante por foto, validado por recepción) y recordatorios 24 h y 2 h antes | Pagos y señas · detalle de la cita › Recordatorios |
| Preguntas médicas en el chat | Embarazo, lactancia, medicamentos, alergias o reacciones pasan a la profesional sin consejo de la IA | Bandeja de Chatwoot |
| Paquetes a medias y clientas que no vuelven | Próxima sesión según el protocolo de cada tratamiento y campañas de reactivación por segmento | Seguimiento de tratamientos · Campañas · Paquetes de sesiones |
| Recepción saturada | Bandeja única, tareas del día y lo más urgente en el inicio | Inicio · Chatwoot |

## Capturas

| Inicio del día | Agenda por profesional |
|---|---|
| ![Inicio](docs/capturas/inicio.png) | ![Agenda](docs/capturas/agenda.png) |
| **Agendar una cita** | **Pagos y señas** |
| ![Agendar cita](docs/capturas/agendar-cita.png) | ![Señas](docs/capturas/senas.png) |
| **Recorrido de la clienta** | **Entrada al panel** |
| ![Pipeline](docs/capturas/pipeline.png) | ![Entrar](docs/capturas/entrar.png) |

<sub>Datos ficticios de una clínica inventada («Aura Clínica Estética»), cargados con `scripts/datos-aura.mjs`.</sub>

## Qué incluye

- **Perfil de clínica** en `frontend-crm/public/assets/negocio.json`: nombre y logo en el menú, módulos que se ocultan
  (inventario, documentos, auditoría…) y palabras del sector (Clientas, Tratamientos, Pagos y señas, Paquetes de sesiones).
- **Identidad visual propia**: rosa malva, champaña y marfil, títulos en Fraunces y texto en Inter, servidas en local
  (`frontend-crm/src/styles/settings/_aura.scss`, `frontend-crm/public/assets/fuentes/`).
- **Recordatorios configurables** (`CRM_RECORDATORIO_HORAS=24,2`, `CRM_RECORDATORIO_TIPOS`) con su estado en el detalle de
  cada cita.
- **Catálogo de 15 tratamientos** con precio por sesión y por paquete, ficha para la IA y valoración obligatoria para
  los tratamientos médicos (`scripts/datos-aura.mjs`).
- **IA configurada para el sector** (`scripts/ia-aura.mjs`): tono cálido, precios reales, seña, cuidados previos del
  láser y derivación médica estricta.

## Arquitectura

```mermaid
flowchart LR
  cliente["Cliente<br/>WhatsApp · Instagram · Messenger"] --> canal["Canal<br/>Evolution API (QR) · Meta Cloud API"]
  canal --> chatwoot["Chatwoot<br/>bandeja del equipo"]
  equipo["Equipo"] --> chatwoot
  equipo --> panel["Panel del CRM<br/>Angular"]
  chatwoot -- "agent bot · webhooks" --> agente["Agente de IA<br/>NestJS"]
  agente --> llm["LiteLLM"] --> modelos["DeepSeek · Anthropic ·<br/>OpenAI · Gemini"]
  agente -- "API interna con token" --> api["API del CRM<br/>NestJS + trabajos"]
  panel --> api
  chatwoot -- "pestañas del CRM" --> panel
  api --> db[("PostgreSQL<br/>datos cifrados")]
  api --> redis[("Redis<br/>colas")]
```

El CRM es la fuente de verdad: negocios, usuarios, permisos, pipeline, agenda y la configuración de la IA. La IA no
toca la base de datos: consulta y escribe en el CRM por una API interna, que valida cada operación.

**Stack:** Angular 22 + Angular Material · Node 24 + NestJS 10 + BullMQ · PostgreSQL 16 + pgvector · Redis 7.2 ·
LiteLLM · Chatwoot · Evolution API · Caddy · Docker Compose.

## Instalación rápida

Requisitos: Docker con Compose v2, `openssl` y Node 24.

```bash
git clone https://github.com/Bizzgrowth/bizzgrowth-estetica.git
cd bizzgrowth-estetica
./instalar.sh --completo           # CRM + agente de IA + Chatwoot + Evolution (WhatsApp por QR)
node scripts/datos-aura.mjs        # opcional: una clínica ficticia con agenda, clientas y señas
node scripts/ia-aura.mjs           # la IA con las reglas de la clínica (tratamientos, seña, derivación médica)
```

`./instalar.sh --completo --simulador` agrega un simulador de la API de Meta para probar WhatsApp sin enviar mensajes
reales. `instalar.sh` crea el `.env` con claves al azar, busca puertos libres, construye las imágenes y deja Chatwoot
conectado al CRM y al agente. Al terminar muestra las direcciones y dónde están las contraseñas (`SEED_*_PASSWORD` en
`.env`); cámbialas al entrar.

| Servicio | Dirección por defecto |
|---|---|
| Panel del CRM | http://localhost:3000 |
| API (salud) | http://localhost:4000/api/salud |
| Chatwoot | http://localhost:3010 |
| Evolution API | http://localhost:8080 |
| Agente de IA | http://localhost:4100 |
| Simulador de Meta | http://localhost:4301 |

> **Ojo:** los datos de la clínica ficticia traen teléfonos inventados. No conectes una línea real de WhatsApp sobre esa
> base: los recordatorios saldrían a esos números. Usa una base limpia.

### Configurar DeepSeek

La IA usa DeepSeek a través de LiteLLM. En `.env`:

```bash
DEEPSEEK_API_KEY=tu-clave              # nunca la subas al repositorio
AGENTE_CEREBRO=herramientas            # la IA consulta precios, horarios y aparta con herramientas
LLM_PLAZO_MS=45000                     # margen de respuesta del modelo
```

Luego `docker compose --profile completo up -d --force-recreate llm agente` y abre **Inteligencia artificial › Qué ve
la IA** (o `node scripts/sincronizar-ia.mjs`) para que el agente lea la configuración publicada. Sin clave, el panel
funciona y el agente no responde.

## Despliegue en tu servidor

Necesitas un servidor Linux con Docker y Compose v2 (recomendado: 4 vCPU y 8 GB de RAM), un dominio apuntando a la
IP del servidor y los puertos 80 y 443 libres. La guía completa, con proxy HTTPS (Caddy), respaldos y actualización,
está en [docs/produccion.md](docs/produccion.md).

### Conectar WhatsApp

- **Por QR (Evolution API incluido):** crea la línea en Evolution, escanea el código desde WhatsApp ›
  Dispositivos vinculados y queda conectada a la bandeja de Chatwoot.
- **API oficial de Meta:** crea la app en Meta for Developers, registra el webhook y conecta la línea desde
  **Conexiones** en el panel.

Paso a paso en [docs/whatsapp.md](docs/whatsapp.md) y [docs/chatwoot.md](docs/chatwoot.md).

### Zona horaria y país

`ZONA_HORARIA` (por defecto `America/Bogota`) y `PAIS_FESTIVOS` (por defecto `CO`; `ninguno` los desactiva) se
definen en `.env`. Detalle de todas las variables en [docs/configuracion.md](docs/configuracion.md).

## Adáptalo a tu clínica

Desde el panel: tratamientos y precios, profesionales y horarios, etapas del recorrido, la regla de la seña
(Agenda › Lo que agenda la IA) y el conocimiento de la IA. Desde `negocio.json`: nombre, logo, módulos visibles y
palabras. Para cambiar el código, [docs/personalizar.md](docs/personalizar.md).

## Estructura del repositorio

```
backend/          API del CRM (NestJS), trabajos en segundo plano y esquema de la base (sql/)
frontend-crm/     Panel web (Angular), perfil de clínica (public/assets/negocio.json) y tema (src/styles/)
agente-ia/        Asistente de IA: turnos, herramientas contra el CRM, salvaguardas y voz
contratos/        Modelo de datos, permisos y validaciones compartidos
meta-simulador/   Simulador de la API de WhatsApp de Meta
ops/              Chatwoot, Evolution, LiteLLM, Postgres y producción
scripts/          Datos de la clínica ficticia, configuración de la IA y utilidades
docs/             Documentación y guion de recorrido (docs/guion-demo.md)
docker-compose.yml  Toda la pila, con perfiles crm, completo y simulador
instalar.sh       Instalador de un solo comando
```

## Proyectos que usa por dentro

Bizzgrowth CRM no reemplaza estos proyectos: los ejecuta con su imagen oficial, sin modificarla. Cada uno tiene su
propia licencia, distinta de la MIT de este repositorio. Las versiones fijadas y las licencias verificadas están en
[AVISOS-DE-TERCEROS.md](AVISOS-DE-TERCEROS.md).

| Proyecto | Para qué se usa | Licencia |
|---|---|---|
| [Chatwoot](https://github.com/chatwoot/chatwoot) | Bandeja de conversaciones del equipo | MIT (edición comunitaria) |
| [Evolution API](https://github.com/EvolutionAPI/evolution-api) | WhatsApp por QR | Apache-2.0 con condiciones adicionales |
| [LiteLLM](https://github.com/BerriAI/litellm) | Pasarela hacia los modelos de IA | MIT |
| [PostgreSQL](https://www.postgresql.org) y [pgvector](https://github.com/pgvector/pgvector) | Bases de datos | PostgreSQL License |
| [Redis](https://github.com/redis/redis) 7.2 | Colas y caché | BSD de 3 cláusulas |
| [Caddy](https://github.com/caddyserver/caddy) | Proxy con HTTPS (solo producción) | Apache-2.0 |

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md) (convenciones y cómo proponer cambios). Para reportar una vulnerabilidad,
usa los avisos de seguridad privados de GitHub: [SECURITY.md](SECURITY.md).

## Basado en Bizzgrowth CRM

Esta versión parte de [Bizzgrowth CRM](https://github.com/Bizzgrowth/bizzgrowth-crm), el CRM de código abierto de
Bizzgrowth, y conserva su arquitectura, su instalador y su licencia.

## Licencia

MIT, por Bizzgrowth. Ver [LICENSE](LICENSE) y [AVISOS-DE-TERCEROS.md](AVISOS-DE-TERCEROS.md).
