# Mercado Pago: cómo conectarlo

Nace **apagado**. Apagado (o sin datos), el CRM sigue con la pasarela simulada: los enlaces de pago son de prueba y no
cobran nada. Encendido, crea el enlace de pago real y recibe los avisos de pago firmados. Un pago aprobado por Mercado
Pago **no confirma la cita**: queda con su comprobante en la cola de validación y lo confirma una persona.

## Qué pedir al negocio

Con la cuenta de Mercado Pago del negocio, en «Tus integraciones» de Mercado Pago Developers
(<https://www.mercadopago.com.co/developers/panel/app>), en la aplicación del negocio:

1. **Access Token de producción**: Credenciales › Producción. Si no está activo, «Activar ambiente de producción».
2. **Clave secreta de los avisos**: Webhooks › Configurar notificación. Ahí mismo se pega la **dirección de avisos**
   que muestra la fila de Mercado Pago en el CRM y se marca el evento «Pagos». Al guardar, Mercado Pago genera la
   clave; se revela y se copia.

Nada se manda por chat ni por correo: lo pega en el CRM la persona del negocio (o quien tenga el permiso de
«Conexiones»), con su código de seguridad.

## Dónde se ponen

En el CRM, **Conexiones › Cobros › Mercado Pago** (permiso `conexiones:administrar`):

1. «Conectar», pegar el Access Token y la clave de los avisos, escribir el código de seguridad y «Guardar y probar».
   La prueba solo consulta (una búsqueda de pagos): no crea ningún cobro.
2. Con la prueba bien, encender el interruptor de la fila.

Los dos datos se guardan cifrados con la llave del CRM en `conectores_servicio` (migración 164) y nunca vuelven al
panel: solo sus 4 últimos caracteres. No hay variables de entorno nuevas. La dirección de avisos sale de
`CRM_PANEL_URL` (la misma que usa el aviso de Meta) más `/api/webhooks/mercadopago`; sin ella, o si no es https, la
fila dice que falta.

## Qué hace

| Momento | Qué hace el CRM |
|---|---|
| Se registra un cobro (`POST /api/pagos`) | Crea la preferencia (`POST /checkout/preferences`): un ítem en COP, `external_reference` = id del pago en el CRM, vence en 24 h. Guarda el enlace (`init_point`). Si falla, el cobro queda sin enlace (se cobra por transferencia, como hoy). |
| Llega un aviso (`POST /api/webhooks/mercadopago`) | Verifica `x-signature` (±5 min). Sin firma válida, 401. Lee el pago en Mercado Pago (`GET /v1/payments/{id}`): el cuerpo del aviso no decide nada. Si Mercado Pago no responde, 503 (Mercado Pago reintenta). |
| Pago aprobado y por el mismo valor | Un comprobante «Mercado Pago, pago N» (uno por pago: es la llave de idempotencia) y el pago pasa a «pendiente de validación». Nunca a validado. |
| Otro valor, cobro doble, rechazado, devuelto | No cambia el estado del pago; queda en la auditoría (`pago_mp_*`). |
| Semáforo de Dirección | «Pendiente» sin conectar, «Apagada», «Sin configurar» si está encendida sin prueba buena; conectada, una búsqueda que solo lee. |

## Fuentes (consultadas)

- Avisos (webhooks), cabecera `x-signature` (`ts=…,v1=…`), respuesta 200/201 en 22 s y reintento cada 15 min:
  <https://www.mercadopago.com.co/developers/es/docs/your-integrations/notifications/webhooks>.
  La página no muestra el texto que se firma (la pestaña «Sin SDKs» no viene en el HTML); la regla se tomó del
  validador del SDK oficial de Node: `src/utils/webhook/index.ts` de <https://github.com/mercadopago/sdk-nodejs>
  (último cambio del archivo: commit `99857f3`): manifiesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
  omitiendo el par que falte, HMAC-SHA256 en hexadecimal, `ts` en segundos y tolerancia opcional (el SDK sugiere 300 s).
- Crear preferencia, `init_point`, `external_reference`, `expires`/`expiration_date_to`, error `invalid_access_token`:
  <https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro-preferences/create-preference/post>.
- Leer un pago (`GET /v1/payments/{id}`):
  <https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro-preferences/get-payment/get>.
- Buscar pagos (`sort`, `criteria`, `external_reference`, `range`; intervalo menor de 365 días, error 9062):
  <https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro-preferences/search-payments/get>.
- Estados `approved`, `authorized`, `in_process`, `pending`, `rejected`:
  <https://www.mercadopago.com.co/developers/es/docs/checkout-api-payments/response-handling/collection-results>.
- Credenciales (Access Token de producción, «Activar ambiente de producción», no exponer el token):
  <https://www.mercadopago.com.co/developers/es/docs/your-integrations/credentials>.

## Lo que falta verificar

- `[VERIFICAR]` La forma exacta del Access Token y de la clave de los avisos (no está documentada): se aceptan
  20–300 y 16–200 caracteres sin espacios.
- `[VERIFICAR]` `cancelled`, `refunded`, `charged_back` e `in_mediation`: no están en la página de estados citada; se
  tratan como rechazado, devuelto, devuelto y en curso. Un estado desconocido no mueve nada.
- `[VERIFICAR]` La sintaxis `begin_date=NOW-<n>DAYS` sale del ejemplo de la referencia de búsqueda.
- `[VERIFICAR]` Con la primera venta real: que el aviso llegue con `data.id` y `type=payment` en la dirección, y que
  la firma cuadre. Se ve en el panel de notificaciones de la aplicación en Mercado Pago y en la fila del CRM («Último
  problema»).
