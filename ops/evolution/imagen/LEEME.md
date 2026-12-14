# Imagen propia de Evolution 2.3.7 con el arreglo del emparejamiento por QR

Estado: **auditada , sin construir ni probar en el servidor.** `[VERIFICAR]` que un número real se vincula con esta imagen; hasta hoy solo lo dicen terceros (fuentes al final).

## Por qué

Con la imagen oficial `evoapicloud/evolution-api:v2.3.7` el QR sale, pero al escanearlo WhatsApp dice «No se pudo vincular el dispositivo» (medido en el servidor). La causa:

- Desde fines de julio de 2026, tras el escaneo WhatsApp manda la notificación `companion_reg_refresh`.
- Baileys 7.0.0-rc.9, que trae 2.3.7, la descarta. El QR sigue anunciando una clave que el servidor ya retiró y nunca llega `pair-success` (Baileys issue #2737).
- No hay versión publicada de Baileys ni de Evolution con el arreglo. El arreglo está en la PR #2765 de Baileys (abierta). Para Evolution 2.3.x está en la PR #2759 (abierta), que es lo que se construye aquí.

: «Imagen propia con el arreglo», revisando antes el parche y con vuelta atrás a 2.3.7. Falta registrarla con su D-nn.

## Qué cambia frente a la 2.3.7 oficial

Se construye el commit exacto `d0198733da3cb133bd0c64d24fc4d1e7720696b1` de la PR #2759 con el `Dockerfile` del propio repositorio.

- **Base:** `main` `fa09d37`, que es el tag 2.3.7 más 6 commits que solo tocan documentación, licencia, un submódulo que el Dockerfile no copia y una imagen de `public/` (comparación medida con la API de GitHub). El código de Evolution (`src/`), Prisma y los scripts de Docker son los de 2.3.7. Las migraciones de la base no cambian.
- **La PR, 3 commits y 4 archivos:**
  - `package.json`: Baileys pasa de `7.0.0-rc.9` a `7.0.0-rc14`, entra `patch-package` y un `postinstall`.
  - `package-lock.json`: el árbol que resulta.
  - `Dockerfile`: `COPY ./patches ./patches` antes de `npm ci`.
  - `patches/baileys+7.0.0-rc14.patch`, de 220 líneas.
- **El parche** toca 4 archivos de Baileys:
  - Rota `advSecretKey` al llegar `companion_reg_refresh` y vuelve a pintar el mismo QR con la clave nueva. Es Baileys #2765 en su commit `0a86c2b`.
  - Ignora un `link_code_companion_reg` sin datos de cifrado. Es Baileys #2602 y solo afecta al código de emparejamiento.
- **Efecto visible:** tras escanear, Evolution emite **otro QR al instante** y cada uno cuenta para `QRCODE_LIMIT` (subido a 30 en `env.ejemplo`). El panel «Números por QR» pide el código cada 5 s para enseñarlo enseguida. Un informe del issue #2737 dice «Paired on the second QR attempt» (se vinculó en el segundo intento).

## Auditoría

**Veredicto: APTO, con observaciones.** Material descargado con `gh api`: la PR, el diff de `fa09d37...d019873` y los archivos en ese commit. El blob de git de los 4 archivos coincide con el de la PR.

**sha256 del parche:** `1808b91945f8cf91c00b035fc16f0fdcf1ff8b2eaec3506ae702f4226eb22a0d`.

**Parche.** Leído entero (220 líneas). Lo que hace:
- Solo importa `randomBytes` de `crypto` (L142) y `getBinaryNodeChild` de Baileys (L143).
- No hace llamadas de red, no usa `eval` ni `Function` y no escribe archivos.
- Nada sale del proceso salvo el `ev.emit('creds.update', …)` de siempre, que Evolution guarda en su base.
- La clave nueva se genera como en `initAuthCreds`: `creds.advSecretKey = randomBytes(32).toString('base64');` (L213).
- Solo rota si el número aún no está vinculado: `if (creds.me) {` (L207). Una sesión ya vinculada no se toca.
- Los logs no llevan la clave (L208 y L215).

Comprobaciones:
- Se aplicó con `patch -p1` sobre el tarball de npm de `baileys@7.0.0-rc14`, verificado con el sha512 del lock.
- El blob de git de los 4 archivos coincide antes y después con las líneas `index` del parche: `f2003ac→1f72102`, `ae34a8f→944188d`, `a79a52c→3bc161c` y `f5edebd→5021c8f`.
- `node --check` da OK.
- `Utils/index.js` reexporta el módulo nuevo (`export * from './companion-reg-client-utils.js'`).
- Los 42 nombres que Evolution 2.3.7 importa de `baileys` existen en rc14.

**`package-lock.json`.**
- Cambios: 22 paquetes añadidos, 17 quitados y 90 cambiados, de los cuales 43 solo cambian la marca `dev`.
- Todos se resuelven desde `https://registry.npmjs.org/` con `integrity` sha512.
- **Ninguno viene de git ni de una URL fuera de npm.**
- Por origen:
  - Del árbol de Baileys rc14 (más el `jimp` que pide como par): `libsignal`, `whatsapp-rust-bridge`, `protobufjs` y `@protobufjs/*`, `music-metadata`, `file-type`, `strtok3`, `token-types`, `media-typer`, `win-guid`, `uint8array-extras`, `simple-xml-to-json`, `@borewit/text-codec`, `content-type` (anidado) y `jimp` con `@jimp/*` 1.6.0→1.6.1.
  - De `patch-package@8.0.1`: `@yarnpkg/lockfile`, `ci-info`, `find-yarn-workspace-root`, `is-docker`, `is-wsl`, `json-stable-stringify`, `jsonify`, `klaw-sync`, `open`, `slash`, y `chalk`, `fs-extra`, `tmp`, etc. anidados en `patch-package`.
  - **Ni de Baileys ni de patch-package:** solo `tinyglobby/node_modules/picomatch` 4.0.3→4.0.7 (`package-lock.json:14890`). Junto con `picomatch` 2.3.1→2.3.2 (`:12775`) es el commit `d019873`, «bump picomatch … CVE-2026-33671».

Hallazgos:

| # | Gravedad | Dónde | Qué |
|---|---|---|---|
| H1 | media (construcción) | `Dockerfile:17` `RUN npm ci --silent` + `package.json:24` `"postinstall": "patch-package"` | Fuera de CI, patch-package **no falla** si el parche no aplica (`patch-package` 8.0.1 `dist/index.js:91-94`, `shouldExitWithError` solo con `isCI` o `--error-on-fail`). Podría salir una imagen sin el arreglo y sin aviso. **Mitigado:** `construir.sh` comprueba dentro de la imagen el sha256 de los 4 archivos parcheados y la versión de Baileys. Si no coinciden, quita la etiqueta y falla. |
| H2 | media (funcional) | parche completo frente a Baileys #2765 en `042fe1f` | El parche es #2765 hasta `0a86c2b` (10-ago). No trae `073842b`/`042fe1f`, que arreglan el *ack* de la notificación antes de vincular. En rc14, `lib/Socket/messages-recv.js:362` `buildAckStanza(node, errorCode, authState.creds.me.id)` lanza un error, que queda en el log como `'failed to ack notification'` (`:1264`). La rotación y el QR nuevo van por otro camino y sí ocurren. Dos informes dicen que vincula sin esos commits: `cloviscoli` en #2737 y el autor de la PR #2759. Si en el servidor no vincula, es lo primero que hay que mirar. |
| H3 | baja (reproducibilidad) | `Dockerfile:1` y `:34` `FROM node:24-alpine` | La etiqueta es flotante: dos construcciones pueden diferir. `construir.sh` descarga la base antes, anota su digest en el registro y lo pone como etiqueta `org.negocio.evolution.base` de la imagen. |
| H4 | info (procedencia) | `package-lock.json:10654` | `libsignal` deja de venir de `git+ssh://git@github.com/whiskeysockets/libsignal-node.git#1c30d7d…` (2.3.7) y pasa a `libsignal@6.0.0` de npm. Esta versión se publicó con *trusted publishing* de GitHub Actions y procedencia, igual que `baileys@7.0.0-rc14`. En npm la mantienen los mismos tres de `baileys` más `mayfield`. Su `src/` e `index.js` son **idénticos byte a byte** al commit `1c30d7d`; solo cambia `protobufjs` 6.8.8→^7.5.5. Es una mejora: ya no depende de git. |
| H5 | info (procedencia) | `package-lock.json:15941` | Entra `whatsapp-rust-bridge@0.5.4`: WASM de cripto con `md5`, `hkdf`, claves de *app-state* y LT-hash. Es dependencia **fijada por la propia Baileys rc14**, no por la PR. La publicó a mano `jlucaso`, tercer autor de Baileys por número de commits (`jlucaso1`, 58, API de GitHub), y **no tiene procedencia**. En su JS no hay `fetch`, `eval`, `new Function`, `require`, `child_process` ni URLs. Lee una sola variable de entorno: `WHATSAPP_RUST_BRIDGE_FORCE_NOSIMD`. El binario WASM no se auditó por dentro. |
| H6 | info | `package.json:113` | `patch-package` va en `dependencies`, así que llega a la imagen final. Ya llegaba igual: el Dockerfile copia `node_modules` entero. No se ejecuta en tiempo de ejecución. |

## Construir (en el servidor, puerta humana)

```bash
mkdir -p ./evolution-imagen && cd ./evolution-imagen
# copiar aquí ops/evolution/imagen/construir.sh (scp desde el repo)
bash construir.sh            # si la etiqueta ya existe y pasa la verificación, no reconstruye
```

- Necesita `git`, `docker` y salida a GitHub, Docker Hub y npm. Comprueba que haya al menos 6 GB libres en la raíz de Docker y avisa si hay menos de 2 GB de memoria.
- No toca contenedores, volúmenes ni el `.env`.
- Tiene 3 puertas que detienen en duro:
  1. el commit traído tiene que ser exactamente `d019873…`;
  2. el sha256 del parche, `package.json`, `package-lock.json` y `Dockerfile`;
  3. el sha256 de los 4 archivos parcheados dentro de la imagen, y Baileys `7.0.0-rc14`.
- Imprime `IMAGEN_ID=sha256:…`. Ese id va al registro de la ronda.
- La fuente queda en `fuente-d019873/` y la traza completa en `registro-<fecha UTC>.log`.
- `--forzar` reconstruye. La imagen anterior queda sin etiqueta y no se borra sola.

## Activar

1. En `.env`, quitar el `#` de `EVOLUTION_IMAGEN=evolution-crm:2.3.7-emparejamiento-d019873` (plantilla: `../../../.env.example`). Subir también `QRCODE_LIMIT` a 30.
2. `docker compose -p evolution-crm -f evolution.yml --env-file .env config | grep image:` tiene que mostrar la imagen propia.
3. `docker compose -p evolution-crm -f evolution.yml --env-file .env up -d evolution-api`. Solo se recrea la API; la base y los volúmenes siguen.
4. `docker inspect evolution-api --format '{{.Image}}'` tiene que dar el `IMAGEN_ID` de la construcción.
5. Probar con el número de prueba desde «Números por QR». Si el primer escaneo falla, esperar a que cambie el código (≤ 5 s) y escanear el nuevo. En el log se ve `rotated the adv secret` solo con `LOG_BAILEYS=info`.

No usar `docker compose pull` con la imagen propia: es local y el *pull* falla.

## Vuelta atrás

1. Volver a poner el `#` delante de `EVOLUTION_IMAGEN` en `.env` (o dejarla vacía). Así vuelve la oficial `v2.3.7@sha256:1bd8afc4…4d339`.
2. `up -d evolution-api` y `docker inspect evolution-api --format '{{.Config.Image}}'`.

**Las sesiones no se pierden.** Con esta configuración (`DATABASE_SAVE_DATA_INSTANCE=true`, sin Redis ni *provider*), Evolution 2.3.7 guarda la sesión en dos sitios (`src/utils/use-multi-file-auth-state-prisma.ts`, tag 2.3.7):
- las *creds*, en la tabla `Session` de su Postgres, volumen `evolution_pg`;
- las llaves de Signal, en `/evolution/instances/<id>/*.json`, volumen `evolution_instances`.

Los dos volúmenes sobreviven al cambio de imagen. ¿Puede rc.9 leer lo que escribió rc14? Comparado en los tarballs de npm:
- `AuthenticationCreds` e `initAuthCreds` son iguales en rc.9 y rc14.
- Las sesiones se guardan con `SessionRecord.serialize()` de libsignal, con el mismo código en los dos (H4).
- `lid-mapping` usa las mismas claves (`<pn>` y `<lid>_reverse`).
- rc14 solo **añade**:
  - un tipo de llave nuevo, `identity-key` (archivos `identity-key-*.json`), que rc.9 no lee;
  - un campo opcional, `senderTimestamp`, en `tctoken`, que rc.9 ignora.
- Prisma no cambia.

Conclusión: **no hay incompatibilidad de formato conocida**. Quedan dos riesgos:
- (a) Con la oficial vuelve el fallo: un número ya vinculado sigue funcionando, pero **ninguno nuevo o desvinculado se puede volver a vincular**.
- (b) Si se vuelve otra vez a rc14, los `identity-key-*.json` de antes siguen ahí. Si un contacto cambió de llave entretanto, rc14 borra esa sesión y la rehace al siguiente mensaje (`saveIdentity`, `lib/Signal/libsignal.js`). Es el comportamiento normal de rc14.

**Antes de activar, copiar los dos volúmenes** (puerta humana; hoy no entran en `backup/respaldar.sh`, README «Datos y respaldo»).

## Cuándo quitarla

Cuando Baileys publique una versión con #2765 y Evolution una imagen oficial que la use, se vuelve a la oficial por digest y se borra esta carpeta. `[PENDIENTE PROVEEDOR]`

## Fuentes (consultadas)

- PR #2759 de Evolution: https://github.com/evolution-foundation/evolution-api/pull/2759 (head `d0198733…`, repo de origen `ErgoCodes/evolution-api`, base `main` `fa09d37`).
- PR #2765 de Baileys: https://github.com/WhiskeySockets/Baileys/pull/2765 (head `042fe1f3…`). PR #2602 (cerrada sin unir).
- Issue #2737 de Baileys: https://github.com/WhiskeySockets/Baileys/issues/2737, con el informe «Paired on the second QR attempt» con rc14 + #2765.
- Tarballs de npm: `baileys@7.0.0-rc.9`, `baileys@7.0.0-rc14`, `libsignal@6.0.0`, `whatsapp-rust-bridge@0.5.4`, `patch-package@8.0.1` y `win-guid@0.2.1`; su sha512 coincide con el `integrity` del lock. También `libsignal-node` en `1c30d7d` (GitHub).
- Evolution 2.3.7: `src/utils/use-multi-file-auth-state-prisma.ts`, `whatsapp.baileys.service.ts` (`qrTimeout: 45_000`; `QRCODE.LIMIT`), `instance.controller.ts` (`connectToWhatsapp`) y `monitor.service.ts` (`no.connection`).
