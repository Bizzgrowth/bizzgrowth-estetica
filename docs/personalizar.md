# Personalizar para tu tipo de negocio

Bizzgrowth CRM no está atado a una industria. Los mismos módulos sirven a una inmobiliaria (propiedades en lugar de
servicios), una academia (cursos y matrículas), una tienda (productos y pedidos) o un negocio de servicios (citas con
profesionales). Esta guía separa lo que cambias **desde el panel, sin programar**, de lo que cambias **en el código**.

## 1. Lo que cambias desde el panel (sin tocar código)

Haz esto en orden la primera vez:

| Qué | Dónde | Ejemplos |
|---|---|---|
| Tu negocio | **Negocios** y **Mi cuenta** | Nombre, datos de contacto |
| Tus servicios o productos | **Servicios** y **Catálogo de precios** | Inmobiliaria: «Visita a apartamento», «Asesoría de compra». Academia: «Curso de inglés B1», «Clase de prueba». Tienda: tus categorías de producto |
| Inventario | **Inventario** | Productos, insumos, existencias |
| Etapas de venta | **Pipeline** (configuración) | Crea pipelines y etapas con tus nombres. Inmobiliaria: Nuevo › Visita agendada › Oferta › Cierre. Academia: Interesado › Clase de prueba › Matriculado |
| Automatizaciones del pipeline | **Pipeline › Automatizaciones** | Acciones al entrar en una etapa: etiquetar, avisar, llamar a un webhook |
| Puntaje de leads | **Leads › Reglas de temperatura** | Qué hace que un lead sea más o menos caliente |
| Equipo y permisos | **Equipo** | Roles: administrador, supervisor, asesor, profesional, recepción, auditoría... Cada rol ve y hace solo lo que le toca |
| Agenda | **Agenda › Horario de profesionales** | Quién atiende, cuándo y cuánto dura cada cita. Un «profesional» puede ser un médico, un docente, un agente inmobiliario o un estilista |
| Seguimiento | **Seguimiento** | Protocolos de mensajes posteriores al servicio (recordatorios, controles, postventa) |
| Promociones | **Promociones** | Ofertas que la IA conoce y comunica |
| Documentos | **Documentos** | Contratos, certificados, pólizas, con fechas de vencimiento y alarmas |
| Campañas | **Campañas** | Segmentos y plantillas de WhatsApp |
| Comportamiento de la IA | **Inteligencia artificial** | Tono, reglas, conocimiento y datos del negocio. Ver [inteligencia-artificial.md](inteligencia-artificial.md) |
| Etiquetas | **Etiquetas de Chatwoot** | El catálogo de etiquetas de tus chats |
| Respuestas rápidas | **IA › Respuestas rápidas de Chatwoot** | Los textos que el equipo inserta con «/» |

El negocio de ejemplo que se crea al instalar trae unos «Servicios de ejemplo» y criterios de puntaje iniciales; edítalos o
bórralos.

### Vocabulario: cómo se llaman las cosas

El CRM usa palabras genéricas: **lead** (posible cliente), **cliente**, **servicio**, **cita**, **profesional**,
**asesor**, **orden** (cotización o pedido), **pago**. Si en tu negocio se dicen distinto:

- Los nombres de tus servicios, etapas, etiquetas y reglas ya son tuyos: se crean en el panel con las palabras que quieras.
- Los textos que lee el cliente final (saludos, cómo pide un dato, cómo pasa a una persona) están en **IA › Comportamiento**
  y **IA › Mensajes fijos**, editables al instante.
- Los rótulos del panel (menú, botones, títulos) están en `frontend-crm/public/assets/i18n/es.json` y, los que no pasan por
  traducciones, en `frontend-crm/src/app/core/layout/main-layout/main-layout.component.ts` (el menú). Para renombrar
  «Leads» como «Interesados» o «Servicios» como «Cursos» basta con cambiar esos textos y reconstruir el panel.
- Los textos de las pestañas dentro de Chatwoot: `frontend-crm/public/chatwoot/textos-chatwoot.js`.
- **Perfil de negocio** (sin tocar código): `frontend-crm/public/assets/negocio.json` oculta entradas del menú
  (`ocultar`: rutas como `/panel/inventario`; la ruta y sus permisos siguen igual), cambia rótulos del menú por ruta
  (`menu`) y reemplaza claves de `es.json` al cargar (`traducciones`: `{ "PANEL.CLIENTES": "Clientas" }`, que cambia
  menú, miga y título de la pantalla). En el repositorio va vacío; cada despliegue copia el suyo encima, por ejemplo
  `cp frontend-crm/public/assets/negocio.estetica.json frontend-crm/public/assets/negocio.json`, y reconstruye el panel.

## 2. Lo que cambias en el código

Reconstruye después con `docker compose up -d --build` (o solo el servicio: `docker compose up -d --build web`).

### Dónde vive cada cosa

| Quiero... | Mira en |
|---|---|
| Cambiar una pantalla del panel | `frontend-crm/src/app/paginas/panel/<módulo>/` (un componente Angular por pantalla, con su `.html`, `.scss`, `.ts` y su `.spec.ts`) |
| Añadir un ítem al menú | `frontend-crm/src/app/core/layout/main-layout/main-layout.component.ts` (lista `grupos`) y la ruta en `frontend-crm/src/app/app.routes.ts` |
| Cambiar colores, tipografía, favicon | `frontend-crm/src/app/core/estilos/` (y `styles` en `frontend-crm/angular.json`), `frontend-crm/public/favicon.svg`, `frontend-crm/public/marca/isotipo.svg`, `frontend-crm/public/manifest.webmanifest` |
| Cambiar textos del panel | `frontend-crm/public/assets/i18n/es.json` |
| Añadir un endpoint o regla de negocio | `backend/src/modulos/<módulo>/`: `controlador-*.ts` (rutas HTTP), `casos-*.ts` (la lógica) y, si hace falta, tablas nuevas en `backend/sql/` |
| Cambiar permisos y roles | `contratos/src/permisos.ts` y `contratos/src/roles-de-cuenta.ts` |
| Cambiar los datos que comparten API, panel y agente | `contratos/src/` (tipos y validaciones; el backend, el panel y el agente lo importan como `@bizzgrowth-crm/contratos`) |
| Cambiar la semilla (datos de ejemplo) | `backend/src/nucleo/semilla.ts`; criterios de puntaje en `backend/src/modulos/scoring/criterios-iniciales.ts`; protocolos de seguimiento en `backend/src/modulos/protocolos/protocolos-semilla.ts`; respuestas rápidas en `backend/sql/respuestas_rapidas_iniciales.json` |
| Cambiar cómo razona el agente | `agente-ia/src/cerebro/` (contexto, herramientas, reglas) y `agente-ia/src/turnos/` (el ciclo de un turno). El tono y el conocimiento no van aquí: se editan en el panel |
| Añadir una herramienta al agente (por ejemplo «consultar disponibilidad de una propiedad») | `agente-ia/src/cerebro/herramientas.ts` y, si llama al CRM, el endpoint correspondiente en `backend/src/modulos/interno/` |
| Cambiar el proveedor o parámetros del modelo | `ops/litellm/config.yaml` y `agente-ia/src/llm/` |
| Cambiar las pestañas dentro de Chatwoot | `frontend-crm/public/chatwoot/*.js` |
| Cambiar la instalación (servicios, puertos) | `docker-compose.yml`, `.env.example`, `instalar.sh`, `ops/` |

### Convenciones del código

- Los módulos del backend se componen de un **controlador** (HTTP), **casos** (lógica, sin HTTP) y a veces un **repositorio**.
  Las pruebas de la lógica no necesitan servidor: usan una base PostgreSQL en memoria (PGlite).
- El esquema de la base está en `backend/sql/001_esquema_inicial.sql`, y las migraciones se registran en la lista
  `versiones` de `backend/src/nucleo/migrador.ts`. **Un archivo `.sql` nuevo no se ejecuta hasta que lo añades a esa lista.**
  El agente tiene su propia base y migraciones en `agente-ia/sql/`.
- Los datos personales (nombre, teléfono, documento) se cifran con `CIFRADO_CLAVE`; para buscar se usa su huella (`HMAC_CLAVE`).
- Todo lo que envía algo fuera de la plataforma nace apagado detrás de un interruptor (`CRM_*`, ver
  [configuracion.md](configuracion.md)). Haz lo mismo con lo que añadas.
- Código, interfaz y documentación en español neutro. Quita en vez de dejar funciones a medias.

### Una ruta de adaptación típica: inmobiliaria

1. Instala con `./instalar.sh --completo` y conecta tu WhatsApp ([whatsapp.md](whatsapp.md)).
2. En **Servicios**, crea «Visita a propiedad», «Asesoría de crédito», etc.; en **Inventario**, tus propiedades como productos.
3. En **Pipeline**, crea las etapas: Nuevo › Calificado › Visita › Oferta › Cierre.
4. En **IA › Conocimiento**, pega zonas, rangos de precio, requisitos y preguntas frecuentes; en **Comportamiento**, el tono y que
   la IA califique (presupuesto, zona, tipo de inmueble) y agende visitas.
5. Prueba en **IA › Probar**, publica y activa la bandeja.
6. Si necesitas algo que el CRM no hace (por ejemplo, consultar tu portal de propiedades), añade una herramienta al agente
   como se indica arriba.
