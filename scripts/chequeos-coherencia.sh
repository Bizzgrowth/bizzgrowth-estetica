#!/usr/bin/env bash
# chequeos-coherencia.sh — invariantes deterministas del repositorio. Exit 1 si algún chequeo duro falla.
# Uso: chequeos-coherencia.sh [raiz]   (escribe un informe en stdout)
# Los chequeos que necesitan interno/, openspec/ o contexto-negocio/ se omiten (con una línea INFO) cuando esas
# carpetas no están, como en el paquete de entrega; los de docs/ corren siempre.
set -uo pipefail
cd "${1:-.}" || exit 2
fallos=0; avisos=0
ok(){ printf 'OK    %s\n' "$1"; }
fail(){ printf 'FAIL  %s\n' "$1"; fallos=$((fallos+1)); }
warn(){ printf 'AVISO %s\n' "$1"; avisos=$((avisos+1)); }
# Imprime, de los argumentos, solo las rutas que existen (para no pasarle a grep o find una carpeta ausente).
existen(){ for d in "$@"; do [ -e "$d" ] && printf '%s\n' "$d"; done; }
hay_interno=0; [ -d interno ] && hay_interno=1
[ "$hay_interno" = 1 ] || echo "INFO  sin interno/: se omiten los chequeos de backlog, hitos, informes y tablero"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

if [ -d interno/backlog ]; then
# 1) HUs: sin duplicados ni huecos
dup=$(grep -rhoE '^### [0-9]-[0-9]{3}' interno/backlog/backlog-P*.md | sort | uniq -d | wc -l | tr -d ' ')
[ "$dup" = 0 ] && ok "HU sin duplicados" || fail "HU duplicadas: $dup"
huecos=$(grep -rhoE '^### [0-9]-[0-9]{3}' interno/backlog/backlog-P*.md | sed -E 's/### HU-//' | awk -F- '{p=$1; n=$2+0; c[p]++; if(n>m[p]) m[p]=n} END{for(p in c) if(c[p]!=m[p]) print p}' | wc -l | tr -d ' ')
[ "$huecos" = 0 ] && ok "HU sin huecos de numeración" || fail "proyectos con huecos: $huecos"

# 2) Puntos: tablas de épicas == README backlog == tasks.md de openspec (bash 3.2: sin arrays asociativos)
tot=0; totm=0; tots=0; totc=0
for p in P0 P1 P2 P3 P4 P5 P6 P7 P8 P9; do
  f="interno/backlog/backlog-$p.md"
  read -r s m sh c <<<"$(awk -F'|' '$2 ~ /[0-9]-[0-9]{3}/ && $6 ~ /^[ ]*[0-9]+[ ]*$/ {s+=$6; mo=$5; gsub(/[ *]/,"",mo); t[mo]+=$6} END{printf "%d %d %d %d\n", s, t["Must"], t["Should"], t["Could"]}' "$f")"
  tot=$((tot+s)); totm=$((totm+m)); tots=$((tots+sh)); totc=$((totc+c))
  fila=$(grep -E "^\| $p — " interno/backlog/README.md | head -1)
  rm=$(echo "$fila" | awk -F'|' '{gsub(/[ *]/,"",$5); print $5}'); rs=$(echo "$fila" | awk -F'|' '{gsub(/[ *]/,"",$6); print $6}'); rc=$(echo "$fila" | awk -F'|' '{gsub(/[ *]/,"",$7); print $7}'); rt=$(echo "$fila" | awk -F'|' '{gsub(/[ *]/,"",$8); print $8}')
  if [ "$rm" = "$m" ] && [ "$rs" = "$sh" ] && [ "$rc" = "$c" ] && [ "$rt" = "$s" ]; then ok "README backlog $p = tabla ($m/$sh/$c/$s)"; else fail "README backlog $p: README=$rm/$rs/$rc/$rt vs tabla=$m/$sh/$c/$s"; fi
  d=$(ls -d openspec/changes/$(echo "$p" | tr 'P' 'p')-*/ 2>/dev/null | head -1)
  if [ -n "$d" ]; then
    tp=$(grep -E '^\s*- \[' "$d/tasks.md" | grep -oE '\([0-9]+ ?pts?' | grep -oE '[0-9]+' | awk '{x+=$1} END{print x+0}')   # solo líneas de tarea, no marcadores ni notas
    [ "$tp" = "$s" ] && ok "tasks.md $p = $s pts" || fail "tasks.md $p suma $tp vs tabla $s"
  fi
done
# 3) HUs citadas inexistentes
grep -rhoE '^### [0-9]-[0-9]{3}' interno/backlog/backlog-P*.md | sed -E 's/### //' | sort -u > "$tmp/hu_def.txt"
grep -rhoE '[0-9]-[0-9]{3}' $(existen docs interno openspec) --exclude-dir=v3-prompt --exclude-dir=v3-externa | sort -u > "$tmp/hu_cit.txt"
inex=$(comm -13 "$tmp/hu_def.txt" "$tmp/hu_cit.txt" | wc -l | tr -d ' '); [ "$inex" = 0 ] && ok "0 HUs citadas inexistentes" || fail "HUs citadas inexistentes: $(comm -13 "$tmp/hu_def.txt" "$tmp/hu_cit.txt" | tr '\n' ' ')"
fi

# 4) Enlaces relativos rotos (se quitan antes los tramos de código `…`: una regex citada como `[:.](\d{2})` no es un enlace)
rotos=$(find $(existen docs interno openspec) -name '*.md' -not -path '*/v3-prompt/*' -not -path '*/v3-externa/*' | while read f; do d=$(dirname "$f"); sed -E 's/`[^`]*`//g' "$f" | grep -oE '\]\([^)#: ]+(\.md/)?(#[^)]*)?\)' | sed -E 's/^\]\(//; s/\)$//; s/#.*//' | grep -v '^$' | while read l; do [ -e "$d/$l" ] || echo "$f -> $l"; done; done | wc -l | tr -d ' ')
[ "$rotos" = 0 ] && ok "0 enlaces rotos" || fail "enlaces rotos: $rotos"

# 4b) docs/ es la documentación que se entrega: ninguna página enlaza a interno/ (que no va en la entrega)
raiz=$(pwd -P)
ainterno=$(find docs -name '*.md' | while read f; do d=$(dirname "$f"); sed -E 's/`[^`]*`//g' "$f" | grep -oE '\]\([^)#: ]+(\.md/)?(#[^)]*)?\)' | sed -E 's/^\]\(//; s/\)$//; s/#.*//' | grep -v '^$' | while read l; do case "$(realpath -m "$d/$l")" in "$raiz"/interno|"$raiz"/interno/*) echo "$f -> $l";; esac; done; done)
[ -z "$ainterno" ] && ok "docs/ sin enlaces a interno/" || fail "docs/ enlaza a interno/: $(echo "$ainterno" | head -5 | tr '\n' ' ')"

# 5) Hitos M1–M7: una sola fecha por hito en el material de gestión, contrato, hitos y en la documentación de producto
if [ "$hay_interno" = 1 ]; then
for m in 1 2 3 4 5 6 7; do
  fechas=$(grep -rhoE "M$m[^|]{0,50}[0-9]{1,2}-(sep|oct|nov|dic|ene)-20[0-9]{2}" $ | grep -oE '[0-9]{1,2}-(sep|oct|nov|dic|ene)-20[0-9]{2}$' | sed -E 's/^0//' | sort -u | tr '\n' ' ')
  n=$(echo "$fechas" | wc -w | tr -d ' ')
  [ "$n" -le 1 ] && ok "M$m fecha única: $fechas" || warn "M$m con varias fechas: $fechas (puede incluir ventanas)"
done
fi

# 6) Kill switch: sin "≤ 10 s" ni "10 segundos" fuera de auditoría
ks=$(grep -rnoiE 'kill[ -]?switch[^.|]{0,90}(≤ ?10 ?s\b|10 segundos)' $(existen docs interno openspec) --exclude-dir=auditoria | wc -l | tr -d ' ')
[ "$ks" = 0 ] && ok "kill switch sin residuos de '≤ 10 s'" || fail "kill switch residuos ≤10 s: $ks"

# 7) P9 fecha de activación única
p9=$(grep -rhoiE 'activa[a-z]* (de )?P9[^|]{0,60}([0-9]{1,2}-dic-2026)|P9[^|]{0,40}\b(04|4|18|21)-dic-2026' $(existen docs interno openspec) --exclude-dir=auditoria | grep -oE '(04|4|18|21)-dic-2026' | sed 's/^0//' | sort -u | tr '\n' ' ')
[ "$(echo "$p9" | wc -w | tr -d ' ')" -le 1 ] && ok "P9 fecha de activación única: $p9" || warn "P9 fechas de activación: $p9"

# 8) openspec
if [ -d openspec ] && command -v openspec >/dev/null 2>&1; then
  v=$(openspec validate --changes --strict 2>&1 | tail -1); echo "$v" | grep -q '0 failed' && ok "openspec validate: $v" || fail "openspec validate: $v"
  ia=$(openspec instructions apply --change p1-agente-omnicanal 2>&1 | grep -ciE 'must be an array|Unknown artifact'); [ "$ia" = 0 ] && ok "openspec config sin advertencias de guidance/rules" || fail "openspec config: $ia advertencias"
fi

# 9) Residuos concretos
if [ -f interno/gestion/calendario-financiero.md ]; then
  r=$(grep -rn '20-ene-2027' interno/gestion/calendario-financiero.md | wc -l | tr -d ' '); [ "$r" = 0 ] && ok "calendario-financiero sin '20-ene-2027'" || warn "calendario-financiero aún cita 20-ene-2027 ($r)"
fi
r=$(grep -rn 'Registro de Abstención' $(existen docs interno openspec) --exclude-dir=auditoria | wc -l | tr -d ' '); [ "$r" = 0 ] && ok "sin 'Registro de Abstención'" || warn "'Registro de Abstención' aún presente ($r)"
r=$(grep -rn 'Ley 2015 de 1938' $(existen docs interno) --exclude-dir=auditoria | wc -l | tr -d ' '); [ "$r" = 0 ] && ok "sin 'Ley 2015 de 1938'" || warn "'Ley 2015 de 1938' aún presente ($r)"
r=$(grep -rn '16 semanas vinculantes' $(existen docs interno) --exclude-dir=auditoria | wc -l | tr -d ' '); [ "$r" = 0 ] && ok "sin '16 semanas vinculantes'" || warn "'16 semanas vinculantes' aún presente ($r)"
r=$(grep -c 'DECISIÓN TECH LEAD' -r $(existen docs interno openspec) --exclude-dir=auditoria | awk -F: '{s+=$2} END{print s+0}'); echo "INFO  marcadores [DECISIÓN TECH LEAD] insertados: $r"

# 10) Informes semanales: cada AAAA-Www.md pasa scripts/informe-semanal/verificar.sh (carpeta vacía = nada que verificar)
if [ -d interno/gestion/informes-semanales ] && [ -f scripts/informe-semanal/verificar.sh ]; then
inf=0
for f in interno/gestion/informes-semanales/20[0-9][0-9]-W[0-9][0-9].md; do
  [ -f "$f" ] || continue; inf=$((inf+1))
  if v=$(bash scripts/informe-semanal/verificar.sh "$f" 2>&1); then ok "informe semanal $(basename "$f" .md): $(echo "$v" | tail -1 | sed -E 's/^RESUMEN [^ ]+ //')"; else fail "informe semanal $(basename "$f" .md): $(echo "$v" | grep -E '^FAIL' | head -3 | tr '\n' ' ')"; fi
done
[ "$inf" = 0 ] && echo "INFO  informes semanales: ninguno todavía (interno/gestion/informes-semanales/)"
fi

# 11) Verificar que no se tocó contexto-negocio ni el prompt
if [ -d contexto-negocio ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  t=$(git status --porcelain $ | wc -l | tr -d ' '); [ "$t" = 0 ] && ok "contexto-negocio/ y v3-prompt/ intactos" || fail "cambios en contexto-negocio/ o v3-prompt/: $t"
fi
# 12) Ningún node_modules versionado (ni enlace simbólico de un worktree de frente)
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  n=$(git ls-files | grep -cE '(^/)node_modules(/|$)'); [ "$n" = 0 ] && ok "sin node_modules versionados" || fail "node_modules versionados: $n ($(git ls-files | grep -E '(^/)node_modules(/|$)' | head -3 | tr '\n' ' '))"
fi
# 13) Tablero de la: cada T-nn y E-n de reunion-entrega-.md está en
#     exactamente un frente de ; solo se repiten las que  explica en negrita (**T-nn**)
tab=interno/gestion/tablero-entrega-2026-10-15.md; ent=interno/gestion/reunion-entrega-2026-10-15.md
if [ -f "$tab" ] && [ -f "$ent" ]; then
  v=$(python3 - "$tab" "$ent" <<'PY'
import collections, re, sys
tab, ent = (open(f, encoding='utf-8').read() for f in sys.argv[1:3])
ids = sorted(set(re.findall(r'^\| ([TE]-\d+) ', ent, re.M)))
s1 = tab.split('## 1. Frentes')[1].split('## 2.')[0]; s2 = tab.split('## 2.')[1].split('## 3.')[0]
c = collections.Counter(m for l in s1.splitlines() if l.startswith('| F') for m in re.findall(r'\b([TE]-\d+)\b', l.split('|')[2]))
partidas = set(re.findall(r'\*\*([TE]-\d+)\*\*', s2))
mal = [f'{i}×{c[i]}' for i in ids if c[i] == 0 or (c[i] > 1 and i not in partidas)] + [f'{i} no existe' for i in c if i not in ids]
print(f'{len(ids)} ids; ' + ('ok' if not mal else 'mal: ' + ' '.join(mal)))
PY
)
  case "$v" in *"; ok") ok "tablero de entrega: cobertura ($v)";; *) fail "tablero de entrega: $v";; esac
fi
echo "RESUMEN fallos=$fallos avisos=$avisos"
[ "$fallos" -eq 0 ]
