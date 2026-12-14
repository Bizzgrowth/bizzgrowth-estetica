#!/usr/bin/env bash
# Construye EN el servidor la imagen propia de Evolution API 2.3.7 con el arreglo del
# emparejamiento por QR: PR #2759 de evolution-foundation/evolution-api, commit
# EXACTO d0198733da3cb133bd0c64d24fc4d1e7720696b1 (Baileys 7.0.0-rc14 + parche
# de Baileys #2765/#2602). Auditado: imagen/LEEME.md.
#
#   bash construir.sh            # construye (o, si la etiqueta ya existe, solo la verifica)
#   bash construir.sh --forzar   # vuelve a construir aunque exista
#
# No toca contenedores en marcha, ni volúmenes, ni .env: solo crea la imagen
# local `evolution-crm:2.3.7-emparejamiento-d019873`. Activarla es aparte
# (EVOLUTION_IMAGEN en .env + `up -d`), con puerta humana. Sin secretos.
#
# Puertas que detienen en duro (salida ≠ 0):
#   1. el commit traído no es d019873… (sha completo);
#   2. el parche, package.json, package-lock.json o Dockerfile no tienen el
#      sha256 auditado;
#   3. la imagen construida no lleva los 4 archivos de Baileys parcheados con el
#      sha256 esperado o Baileys no es 7.0.0-rc14. Motivo: patch-package NO falla
#      fuera de CI si el parche no aplica (patch-package 8.0.1, dist/index.js
#      L91-L94) y el Dockerfile corre `npm ci --silent`: sin esta puerta saldría
#      una imagen SIN el arreglo y sin aviso. Si falla, se quita la etiqueta.
# Trazas: todo lo que imprime queda en $DIR/registro-<fecha UTC>.log.
set -euo pipefail

REPO=https://github.com/evolution-foundation/evolution-api.git
# Repo de origen de la PR (head.repo de la API de GitHub).
FORK=https://github.com/ErgoCodes/evolution-api.git
PR=2759
COMMIT=d0198733da3cb133bd0c64d24fc4d1e7720696b1
ETIQUETA=evolution-crm:2.3.7-emparejamiento-d019873
NODE_BASE=node:24-alpine # el FROM del Dockerfile (etiqueta flotante: se anota su digest)

# sha256 medidos sobre el contenido de ese commit (API de GitHub;
# el blob sha de git de cada uno coincide con el de la PR).
# Formato: «sha256 ruta», uno por línea (bash 3.2+ sin arrays asociativos).
SHA_FUENTE='
1808b91945f8cf91c00b035fc16f0fdcf1ff8b2eaec3506ae702f4226eb22a0d patches/baileys+7.0.0-rc14.patch
c36510e67eb7ec5fdabfb47cf7ff6f17fd2ff9c6616952443cecfdf724ca4430 package.json
9fe35177b4ea18581f32c91a59bee93deb6acb0b99eb5c79b2739ac5ca794fba package-lock.json
c3123e202c0d0ee53a781c485e06404bcc2632ee0456d99fd4e54f581c15cb3b Dockerfile
'
# sha256 de los 4 archivos de Baileys 7.0.0-rc14 (tarball de npm con el sha512
# del package-lock) DESPUÉS de aplicar el parche, medidos.
SHA_IMAGEN='
e69559bf5890ea7610f9f930c51db4a578ff878b0739b350a16d4eda5be36528 /evolution/node_modules/baileys/lib/Socket/messages-recv.js
1c7f7469c2b1186e709efd5ed8013e11bb440d1759a7cd224d54f865980c2ddb /evolution/node_modules/baileys/lib/Socket/socket.js
2be90d54c88f18d8d6cb7b302b55454a883285b81ac4f4cfb4cdc2907c4b12f0 /evolution/node_modules/baileys/lib/Utils/companion-reg-client-utils.js
3d9fe87a8393488eb0fff15cefd068c400f9945d5db2fa735cf100a72c2d929e /evolution/node_modules/baileys/lib/Utils/companion-reg-client-utils.d.ts
'
VERSION_BAILEYS=7.0.0-rc14

DIR=${EVOLUTION_IMAGEN_DIR:-./evolution-imagen}
FUENTE="$DIR/fuente-${COMMIT:0:7}"
FORZAR=0
case "${1:-}" in
  "") ;;
  --forzar) FORZAR=1 ;;
  *) echo "uso: $0 [--forzar]" >&2; exit 2 ;;
esac

morir() { echo "ERROR: $*" >&2; exit 1; }

for c in git docker sha256sum df awk; do
  command -v "$c" >/dev/null || morir "falta el comando «$c»"
done
mkdir -p "$DIR"
REGISTRO="$DIR/registro-$(date -u +%Y%m%dT%H%M%SZ).log"
exec > >(tee -a "$REGISTRO") 2>&1
echo "== construir.sh $(date -u +%FT%TZ) en $(hostname)"
echo "commit=$COMMIT etiqueta=$ETIQUETA registro=$REGISTRO"
docker version --format 'docker cliente={{.Client.Version}} servidor={{.Server.Version}}'

# ── Puerta 3 (también sirve para no reconstruir si ya está bien) ─────────────
verificar_imagen() {
  local f esperado medido version
  echo "== verificando la imagen $ETIQUETA (sin red)"
  while read -r esperado f; do
    [[ -n "$esperado" ]] || continue
    medido=$(docker run --rm --network none --entrypoint sha256sum "$ETIQUETA" "$f" </dev/null | awk '{print $1}') || return 1
    if [[ "$medido" != "$esperado" ]]; then
      echo "NO COINCIDE $f: medido=$medido esperado=$esperado"
      return 1
    fi
    echo "ok $f $medido"
  done <<<"$SHA_IMAGEN"
  version=$(docker run --rm --network none --entrypoint node "$ETIQUETA" \
    -p "require('/evolution/node_modules/baileys/package.json').version" </dev/null) || return 1
  [[ "$version" == "$VERSION_BAILEYS" ]] || { echo "Baileys=$version, se esperaba $VERSION_BAILEYS"; return 1; }
  echo "ok baileys $version"
}

if docker image inspect "$ETIQUETA" >/dev/null 2>&1 && [[ $FORZAR -eq 0 ]]; then
  echo "La etiqueta ya existe: se verifica y no se reconstruye (--forzar para reconstruir)."
  verificar_imagen || morir "la imagen existente NO pasa la verificación; reconstruir con --forzar"
  echo "IMAGEN_ID=$(docker image inspect --format '{{.Id}}' "$ETIQUETA")"
  exit 0
fi

# ── Espacio: npm ci + build de Evolution ocupa varios GB en capas ───────────
RAIZ_DOCKER=$(docker info --format '{{.DockerRootDir}}')
LIBRE_KB=$(df -Pk "$RAIZ_DOCKER" | awk 'NR==2 {print $4}')
echo "libre en $RAIZ_DOCKER: $((LIBRE_KB / 1024 / 1024)) GB"
[[ $LIBRE_KB -ge $((6 * 1024 * 1024)) ]] || morir "menos de 6 GB libres en $RAIZ_DOCKER"
if [[ -r /proc/meminfo ]]; then
  MEM_KB=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
  echo "memoria disponible: $((MEM_KB / 1024)) MB"
  [[ $MEM_KB -ge $((2 * 1024 * 1024)) ]] || echo "AVISO: menos de 2 GB de memoria disponible; la compilación puede ir lenta o fallar"
fi

# ── Puerta 1: el commit exacto ──────────────────────────────────────────────
rm -rf -- "$FUENTE"
git init -q "$FUENTE"
git -C "$FUENTE" remote add origin "$REPO"
if git -C "$FUENTE" fetch -q --depth 1 origin "$COMMIT"; then
  echo "traído por sha desde $REPO"
elif git -C "$FUENTE" fetch -q --depth 50 origin "refs/pull/$PR/head"; then
  echo "traído desde refs/pull/$PR/head de $REPO"
elif git -C "$FUENTE" fetch -q --depth 50 "$FORK" "$COMMIT"; then
  echo "traído por sha desde $FORK"
else
  morir "no se pudo traer $COMMIT (ni por sha, ni refs/pull/$PR/head, ni del fork)"
fi
git -C "$FUENTE" -c advice.detachedHead=false checkout -q --detach "$COMMIT" \
  || morir "el commit $COMMIT no está en lo traído (¿la PR cambió?)"
HEAD_SHA=$(git -C "$FUENTE" rev-parse HEAD)
[[ "$HEAD_SHA" == "$COMMIT" ]] || morir "HEAD=$HEAD_SHA no es $COMMIT"
echo "ok commit $HEAD_SHA"

# ── Puerta 2: los archivos auditados ────────────────────────────────────────
while read -r esperado f; do
  [[ -n "$esperado" ]] || continue
  [[ -f "$FUENTE/$f" ]] || morir "falta $f en el commit"
  medido=$(sha256sum "$FUENTE/$f" | awk '{print $1}')
  [[ "$medido" == "$esperado" ]] || morir "sha256 de $f: medido=$medido esperado=$esperado"
  echo "ok $f $medido"
done <<<"$SHA_FUENTE"

# ── Construcción ────────────────────────────────────────────────────────────
docker pull "$NODE_BASE"
DIGEST_NODE=$(docker image inspect --format '{{index .RepoDigests 0}}' "$NODE_BASE")
echo "base: $DIGEST_NODE"
docker build --progress=plain \
  --label "org.crm.evolution.commit=$COMMIT" \
  --label "org.crm.evolution.pr=$PR" \
  --label "org.crm.evolution.base=$DIGEST_NODE" \
  -t "$ETIQUETA" "$FUENTE"

if ! verificar_imagen; then
  docker image rm "$ETIQUETA" >/dev/null || true
  morir "la imagen construida NO lleva el parche esperado; etiqueta quitada"
fi

echo "IMAGEN_ID=$(docker image inspect --format '{{.Id}}' "$ETIQUETA")"
echo "Siguiente paso (puerta humana, imagen/LEEME.md): EVOLUTION_IMAGEN=$ETIQUETA en .env y up -d."
