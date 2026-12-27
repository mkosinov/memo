#!/usr/bin/env bash
# =============================================================================
# Hermetic dry-run test for deploy/provision-vps.sh (GH #574, staged cert).
# =============================================================================
# provision-vps.sh targets a REAL Ubuntu VM as root (useradd, sshd, ufw, swap,
# apt, snap, certbot); here EVERY system command the script invokes is a PATH
# shim that journals its mutations and keeps state in a per-scenario state
# dir, and every filesystem write lands under per-scenario seam roots:
#     PROVISION_ETC_ROOT / PROVISION_OPT_ROOT / PROVISION_SWAPFILE
# so the suite runs as ANY user, needs no network / docker / sudo, and writes
# nothing outside its own mktemp dir (removed by a trap).
#
# Covered:
#   ARGS bad --cert-mode / malformed --server-ip → usage error (non-zero, NOT 10)
#   T1  first run (rehearsal, default mode): exit 0; block + command order
#       (useradd → sshd drop-in → sshd -t → reload; mkswap → swapon;
#       http.server start → certbot certonly → server stop; docker-ce;
#       snap install --classic certbot); certbot = webroot +
#       --cert-name colourmountains.ru + SINGLE -d stage.colourmountains.ru,
#       NO --expand
#   T2  second run on the same state: exit 0, NO mutating command re-executed
#       (and NO DNS gate re-run behind the lineage guard)
#   T3  ≥ 8 "NEXT MANUAL STEP" lines on the first run
#   T4  lock-out guard: no key source → non-zero exit, sshd untouched
#   G1  DNS gate: stage.colourmountains.ru unresolved via BOTH public
#       resolvers → exit EXACTLY 10, no certbot certonly, the output names
#       the gate domain and a public resolver
#   G2  gate: stage. resolves to ANOTHER server's IP → exit 10, the output
#       shows the observed and the expected IP, no certbot
#   G3  gate: --server-ip missing AND PROVISION_SERVER_IP unset → exit 10
#       with the --server-ip hint (G3b: env fallback alone → proceeds)
#   G4  gate: first public resolver DOWN → the second decides (both queries
#       journaled); BOTH down → exit 10
#   G5  gate ignores the three MAIN names: fake dig answers the OLD server
#       for them and this server for stage. → gate passes; the journal has
#       NO query for a main name
#   T6  port 80 occupied in rehearsal → exit EXACTLY 11, no certbot
#   GOLIVE-1 port 80 busy (running edge serves the ACME webroot) + a
#       pre-existing single-name lineage + an old pair in /opt/memo/certs:
#       NO temp server; certbot --expand with the exact 4-name -d list; the
#       pair is REPLACED; edge looked up by its compose label and reloaded
#       BY ID (docker exec <id> nginx -t + reload; never a bare name)
#   GOLIVE-2 port 80 free: temp server starts before certbot, stops after
#   GOLIVE-3 edge not running (zero label matches): no docker exec,
#       "not running" note, exit 0
#   GOLIVE-4 the gate applies in golive mode too (wrong IP → exit 10)
#   GOLIVE-5 TWO edge containers on the label → exit EXACTLY 1, loud ERROR
#       ("refusing to guess"), NO docker exec; pair already replaced
#   T7  usage: missing --user / unknown option / --help / new flags documented
#   T8  deploy hook: mode 0755, re-copies BOTH files from live/, resolves
#       edge by its compose label and reloads the resolved id, not rewritten
#       on run 2; the resolution tail is EXECUTED against the shims (one id
#       → reload; zero/two ids → rc 1 + loud ERROR, no exec)
#   T9  cert copies: REGULAR files (live/ symlinks dereferenced), key 0600
#   T10 host paths: 8 dirs; chown 1001:1001 data; deploy-user chown env+deploy
#
# Shims journal MUTATIONS only: read-only probes (id, dig, ss, `swapon
# --show`, `snap list`, docker inspect/--version, `certbot --version`,
# is-enabled/is-active) read the state dir and stay out of the journal
# (docker exec IS journaled — reloading edge is a mutation — and docker ps
# IS journaled: the label-lookup shape is asserted), so T2's
# "nothing re-executed" is precise. Positive controls (ufw/ln lines ARE
# re-journaled on run 2) guard against a false pass from a crashed script.
#
# Run: bash deploy/provision-vps.sh.test.sh
# =============================================================================

set -euo pipefail

SRC_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
UNDER_TEST=$SRC_DIR/provision-vps.sh
WORK=$(mktemp -d /tmp/memo-provision-dryrun.XXXXXX)

# Documentation IPs (RFC 5737): GATE_IP = THIS VM's public IPv4 (the A-record
# target of stage.colourmountains.ru); OLD_IP = the old server the three main
# names still point at until the go-live flip.
GATE_IP='203.0.113.10'
OLD_IP='132.243.191.28'

pass=0 fail=0
ok()  { printf '  ok  %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf 'FAIL  %s\n' "$1" >&2; fail=$((fail + 1)); }

cleanup() {
  # PROVISION_TEST_KEEP=1 keeps the workdir for debugging (must be removed
  # manually; it contains only stub state).
  if [ "${PROVISION_TEST_KEEP:-0}" = 1 ]; then
    printf 'kept workdir for debugging: %s\n' "$WORK" >&2
    return 0
  fi
  local pidf
  for pidf in "$WORK"/scen-*/state/http_server_pid; do
    [ -f "$pidf" ] || continue
    kill "$(cat "$pidf")" 2>/dev/null || true
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── PATH shims (installed once; state per scenario via STUB_STATE) ───────────
BIN=$WORK/bin
mkdir -p "$BIN"

# id: `id -u` → root; `id -u NAME` / `id -nG NAME` → state-driven
cat > "$BIN/id" <<'EOF'
S=${STUB_STATE:?}
case "${1:-}" in
  -u) if [ $# -eq 1 ]; then printf '0\n'; exit 0; fi
      if [ -f "$S/users/${2:-}" ]; then printf '1000\n'; exit 0; fi
      exit 1 ;;
  -nG) n=${2:-}
       [ -f "$S/users/$n" ] || exit 1
       g="$n"
       [ -f "$S/user_groups_$n" ] && g="$g $(tr '\n' ' ' < "$S/user_groups_$n")"
       printf '%s\n' "$g"
       exit 0 ;;
  *) if [ -f "$S/users/${2:-$1}" ]; then exit 0; fi
     exit 2 ;;
esac
EOF

# getent: passwd only (home under STUB_HOME_ROOT → inside seams); the DNS
# half moved to the fake dig below (GH #574 gate rewrite)
cat > "$BIN/getent" <<'EOF'
S=${STUB_STATE:?}
case "${1:-}" in
  passwd)   if [ -f "$S/users/$2" ]; then
              printf '%s:x:1000:1000::%s/%s:/bin/bash\n' "$2" "${STUB_HOME_ROOT:?}" "$2"
              exit 0
            fi
            exit 2 ;;
esac
exit 2
EOF

# dig: the DNS gate's resolver probe (GH #574). Journals EVERY query (G4
# asserts both resolvers were tried). Answers come from state:
#   $S/dig_answer           IPv4 lines printed for any domain (absent → empty)
#   $S/dig_answer_<domain>  per-domain override (G5: main names → old IP)
#   $S/dig_down             resolver IPs that are unreachable (exit 1, no out)
cat > "$BIN/dig" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
printf '%s\n' "dig $*" >> "$J"
domain=''; resolver=''
for a in "$@"; do
  case $a in
    @*)   resolver=${a#@} ;;
    +*|A) : ;;
    *)    domain=$a ;;
  esac
done
if [ -f "$S/dig_down" ] && command -p grep -qxF -- "$resolver" "$S/dig_down"; then
  exit 1
fi
if [ -f "$S/dig_answer_$domain" ]; then
  command -p cat "$S/dig_answer_$domain"
elif [ -f "$S/dig_answer" ]; then
  command -p cat "$S/dig_answer"
fi
exit 0
EOF

# useradd / usermod: journal + state
cat > "$BIN/useradd" <<'EOF'
J=${JOURNAL:?}; S=${STUB_STATE:?}
printf '%s\n' "useradd $*" >> "$J"
mkdir -p "$S/users"
n=${@: -1}
: > "$S/users/$n"
exit 0
EOF
cat > "$BIN/usermod" <<'EOF'
J=${JOURNAL:?}; S=${STUB_STATE:?}
printf '%s\n' "usermod $*" >> "$J"
u=${@: -1}
printf '%s\n' "$2" >> "$S/user_groups_$u"
exit 0
EOF

# visudo / sshd / ufw / sysctl / chown / ln: journal-only
for shim in visudo sshd ufw sysctl chown ln; do
cat > "$BIN/$shim" <<EOF
J=\${JOURNAL:?}
printf '%s\n' "$shim \$*" >> "\$J"
exit 0
EOF
done

# systemctl: journal mutations; is-enabled/is-active answer like a healthy host
cat > "$BIN/systemctl" <<'EOF'
J=${JOURNAL:?}
case "${1:-}" in
  is-enabled) printf 'enabled\n' ;;
  is-active)  printf 'active\n' ;;
  *)          printf '%s\n' "systemctl $*" >> "$J" ;;
esac
exit 0
EOF

# apt-get: journal; installing docker-ce flips the "docker present" state
cat > "$BIN/apt-get" <<'EOF'
J=${JOURNAL:?}; S=${STUB_STATE:?}
printf '%s\n' "apt-get $*" >> "$J"
case " $* " in
  *" install "*docker-ce*) : > "$S/docker_installed" ;;
esac
exit 0
EOF

cat > "$BIN/dpkg" <<'EOF'
[ "${1:-}" = --print-architecture ] && { printf 'amd64\n'; exit 0; }
exit 0
EOF

# curl: journal + write the requested -o target (keyring fetch simulation)
cat > "$BIN/curl" <<'EOF'
J=${JOURNAL:?}
printf '%s\n' "curl $*" >> "$J"
out=
while [ $# -gt 0 ]; do
  if [ "$1" = -o ] && [ $# -ge 2 ]; then out=$2; break; fi
  shift
done
if [ -n "$out" ]; then
  mkdir -p "$(dirname "$out")"
  printf 'STUB-DOCKER-REPO-KEY\n' > "$out"
fi
exit 0
EOF

# docker: --version / compose version fail until apt-get installed docker-ce;
# inspect answers from the edge_running state; ps prints ids from the
# edge_ids state (the compose-label lookup, one id per line, absent = zero
# matches) and IS journaled — its exact shape is asserted; exec IS journaled
# — reloading edge nginx is a mutation
cat > "$BIN/docker" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
if [ "${1:-}" = inspect ]; then
  if [ -f "$S/edge_running" ]; then printf 'true\n'; exit 0; fi
  printf 'Error: No such object: edge\n' >&2
  exit 1
fi
if [ "${1:-}" = ps ]; then
  printf '%s\n' "docker $*" >> "$J"
  [ -f "$S/edge_ids" ] && command -p cat "$S/edge_ids"
  exit 0
fi
if [ "${1:-}" = exec ]; then
  printf '%s\n' "docker $*" >> "$J"
  exit 0
fi
if [ "${1:-}" = --version ]; then
  if [ -f "$S/docker_installed" ]; then printf 'Docker version 27.3.1, build stub\n'; exit 0; fi
  exit 1
fi
if [ "${1:-}" = compose ] && [ "${2:-}" = version ]; then
  if [ -f "$S/docker_installed" ]; then printf 'Docker Compose version v2.29.1\n'; exit 0; fi
  exit 1
fi
exit 0
EOF

# snap: list is state-driven; install/refresh journal (+ certbot marker)
cat > "$BIN/snap" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
case "${1:-}" in
  list) if [ "${2:-}" = certbot ] && [ -f "$S/snap_certbot" ]; then
          printf 'certbot  2.11.0-1  latest/stable  canonical  classic\n'
          exit 0
        fi
        exit 1 ;;
  wait) exit 0 ;;
  install|refresh)
        printf '%s\n' "snap $*" >> "$J"
        case " $* " in *" certbot "*) : > "$S/snap_certbot" ;; esac
        exit 0 ;;
esac
exit 0
EOF

# certbot: --version; certonly creates archive files + live/ symlinks (like LE)
cat > "$BIN/certbot" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
case "${1:-}" in
  --version) printf 'certbot 2.11.0\n'; exit 0 ;;
  certonly)
    printf '%s\n' "certbot $*" >> "$J"
    E=${PROVISION_ETC_ROOT:?}
    mkdir -p "$E/letsencrypt/archive/colourmountains.ru" "$E/letsencrypt/live/colourmountains.ru"
    printf 'ARCHIVE-FULLCHAIN-1\n' > "$E/letsencrypt/archive/colourmountains.ru/fullchain1.pem"
    printf 'ARCHIVE-CHAIN-1\n'    > "$E/letsencrypt/archive/colourmountains.ru/chain1.pem"
    printf 'ARCHIVE-PRIVKEY-1\n'  > "$E/letsencrypt/archive/colourmountains.ru/privkey1.pem"
    # real certbot symlinks live/<name>/X.pem -> ../../archive/<name>/X<N>.pem
    command -p ln -sfn ../../archive/colourmountains.ru/fullchain1.pem "$E/letsencrypt/live/colourmountains.ru/fullchain.pem"
    command -p ln -sfn ../../archive/colourmountains.ru/chain1.pem    "$E/letsencrypt/live/colourmountains.ru/chain.pem"
    command -p ln -sfn ../../archive/colourmountains.ru/privkey1.pem  "$E/letsencrypt/live/colourmountains.ru/privkey.pem"
    : > "$S/certbot_issued"
    exit 0 ;;
esac
exit 0
EOF

# python3: --version; http.server journals the start, flips ss state to
# "listening on :80", stays alive until killed — then journals the stop
cat > "$BIN/python3" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
if [ "${1:-}" = --version ]; then printf 'Python 3.12.3\n'; exit 0; fi
if [ "${1:-}" = -m ] && [ "${2:-}" = http.server ]; then
  printf '%s\n' "python3 $*" >> "$J"
  printf 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*\n' >> "$S/ss_ltn"
  printf '%s\n' "$$" > "$S/http_server_pid"
  trap 'rm -f "$S/ss_ltn"; printf "%s\n" "python3 http.server stopped" >> "$J"; exit 0' TERM INT
  # sleep in background + wait: a TERM during a FOREGROUND sleep would only
  # run the trap after sleep finishes (hours); `wait` is interruptible.
  while :; do command -p sleep 3600 & wait $!; done
fi
exit 0
EOF

# ss: read-only, state-driven listener table
cat > "$BIN/ss" <<'EOF'
S=${STUB_STATE:?}
[ -f "$S/ss_ltn" ] && command -p cat "$S/ss_ltn"
exit 0
EOF

# swapon: --show is a state-driven read (not journaled); activation journals
cat > "$BIN/swapon" <<'EOF'
S=${STUB_STATE:?}; J=${JOURNAL:?}
case "${1:-}" in
  --show*) [ -f "$S/swapon" ] && command -p cat "$S/swapon"; exit 0 ;;
esac
printf '%s\n' "swapon $*" >> "$J"
printf '%s\n' "${@: -1}" > "$S/swapon"
exit 0
EOF

cat > "$BIN/mkswap" <<'EOF'
J=${JOURNAL:?}
printf '%s\n' "mkswap $*" >> "$J"
exit 0
EOF

cat > "$BIN/fallocate" <<'EOF'
J=${JOURNAL:?}
printf '%s\n' "fallocate $*" >> "$J"
: > "${@: -1}"
exit 0
EOF

cat > "$BIN/dd" <<'EOF'
J=${JOURNAL:?}
printf '%s\n' "dd $*" >> "$J"
for a in "$@"; do
  case $a in of=*) : > "${a#of=}" ;; esac
done
exit 0
EOF

# tee: journal + hand through to the REAL tee (writes stay under seam roots)
cat > "$BIN/tee" <<'EOF'
J=${JOURNAL:?}
printf '%s\n' "tee $*" >> "$J"
command -p tee "$@"
EOF

chmod +x "$BIN"/*

# ── scenario runner ──────────────────────────────────────────────────────────
SCEN=
SCEN_DIR=
JOURNAL=
OUT=
RC=0
PRESET_ENV=''

new_scenario() {
  SCEN=$1
  SCEN_DIR=$WORK/scen-$SCEN
  mkdir -p "$SCEN_DIR/state" "$SCEN_DIR/etc" "$SCEN_DIR/opt" "$SCEN_DIR/home" "$SCEN_DIR/home_root"
  printf 'ID=ubuntu\nVERSION_ID=24.04\nVERSION_CODENAME=noble\nNAME="Ubuntu"\n' > "$SCEN_DIR/etc/os-release"
  JOURNAL=$SCEN_DIR/state/journal.log
  : > "$JOURNAL"
  OUT=$SCEN_DIR/out.log
  : > "$OUT"
  RC=0
}

run_provision() {
  set +e
  # shellcheck disable=SC2086  # PRESET_ENV is controlled: VAR=VALUE words
  env PATH="$BIN:$PATH" \
      HOME="$SCEN_DIR/home" \
      JOURNAL="$JOURNAL" \
      STUB_STATE="$SCEN_DIR/state" \
      STUB_HOME_ROOT="$SCEN_DIR/home_root" \
      PROVISION_ETC_ROOT="$SCEN_DIR/etc" \
      PROVISION_OPT_ROOT="$SCEN_DIR/opt" \
      PROVISION_SWAPFILE="$SCEN_DIR/swapfile" \
      PROVISION_SERVER_IP='' \
      ${PRESET_ENV:-} \
      bash "$UNDER_TEST" "$@" >"$OUT" 2>&1
  RC=$?
  PRESET_ENV=''
  set -e
}

# ── assertion helpers ────────────────────────────────────────────────────────
check()     { local d=$1; shift; if "$@"; then ok "$d"; else bad "$d"; fi; }
check_not() { local d=$1; shift; if "$@"; then bad "$d"; else ok "$d"; fi; }
jhas()      { grep -Eq "$1" "$JOURNAL"; }
jhasnt()    { ! grep -Eq "$1" "$JOURNAL"; }
jline()     { grep -nE "$1" "$JOURNAL" | head -1 | cut -d: -f1; }
outline()   { grep -nE "$1" "$OUT" | head -1 | cut -d: -f1; }
obefore()   { local a b; a=$(outline "$1"); b=$(outline "$2"); [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; }
jbefore()   { local a b; a=$(jline "$1"); b=$(jline "$2"); [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; }
mode_is()   { [ "$(stat -c %a "$1")" = "$2" ]; }
file_has()  { grep -qF -- "$2" "$1"; }
steps_ge()  { local n; n=$(grep -c 'NEXT MANUAL STEP' "$OUT" || true); [ "${n:-0}" -ge "$1" ]; }

# seed_lineage <scen-dir>: a pre-existing single-name (rehearsal) lineage —
# archive + live/ symlinks exactly like the fake certbot creates, but with
# REHEARSAL-* content so GOLIVE-1 can prove the pair got REPLACED (the fake
# certbot stamps ARCHIVE-* over the same files when golive re-runs it).
seed_lineage() {
  local root="$1/etc/letsencrypt"
  mkdir -p "$root/archive/colourmountains.ru" "$root/live/colourmountains.ru"
  printf 'REHEARSAL-FULLCHAIN-1\n' > "$root/archive/colourmountains.ru/fullchain1.pem"
  printf 'REHEARSAL-CHAIN-1\n'    > "$root/archive/colourmountains.ru/chain1.pem"
  printf 'REHEARSAL-PRIVKEY-1\n'  > "$root/archive/colourmountains.ru/privkey1.pem"
  command -p ln -sfn ../../archive/colourmountains.ru/fullchain1.pem "$root/live/colourmountains.ru/fullchain.pem"
  command -p ln -sfn ../../archive/colourmountains.ru/chain1.pem    "$root/live/colourmountains.ru/chain.pem"
  command -p ln -sfn ../../archive/colourmountains.ru/privkey1.pem  "$root/live/colourmountains.ru/privkey.pem"
}

KEY='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStubKeyMaterialForDryRunOnly owner@host'

# =============================================================================
# Scenario A — happy path, rehearsal (default mode): run 1 (T1, T3, T8
# content, T9, T10), then run 2 on the SAME state with a truncated journal
# (T2 + T8 no-rewrite).
# =============================================================================
new_scenario A
printf '# a comment line the resolver must skip\n%s\n' "$KEY" > "$SCEN_DIR/pubkey.txt"
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"

run_provision --user deploy --pubkey "$SCEN_DIR/pubkey.txt" --server-ip "$GATE_IP"

check 'T1: first run exits 0'                    test "$RC" -eq 0
check 'T1: blocks [1/8] before [2/8]'            obefore '\[1/8\]' '\[2/8\]'
check 'T1: [2/8] before [3/8]'                   obefore '\[2/8\]' '\[3/8\]'
check 'T1: [3/8] before [4/8]'                   obefore '\[3/8\]' '\[4/8\]'
check 'T1: [4/8] before [5/8]'                   obefore '\[4/8\]' '\[5/8\]'
check 'T1: [5/8] before [6/8]'                   obefore '\[5/8\]' '\[6/8\]'
check 'T1: [6/8] before [7/8]'                   obefore '\[6/8\]' '\[7/8\]'
check 'T1: [7/8] before [8/8]'                   obefore '\[7/8\]' '\[8/8\]'
check 'T1: useradd ran'                          jhas '^useradd -m -s /bin/bash deploy'
check 'T1: useradd before sshd drop-in write'    jbefore '^useradd ' 'tee .*00-memo-hardening'
check 'T1: drop-in write before sshd -t'         jbefore 'tee .*00-memo-hardening' '^sshd -t'
check 'T1: sshd -t before ssh reload'            jbefore '^sshd -t' '^systemctl reload ssh'
check 'T1: ufw limit 22/tcp'                     jhas '^ufw limit 22/tcp'
check 'T1: ufw allow 80/tcp'                     jhas '^ufw allow 80/tcp'
check 'T1: ufw allow 443/tcp'                    jhas '^ufw allow 443/tcp'
check 'T1: ufw enabled'                          jhas '^ufw --force enable'
check 'T1: mkswap before swapon'                 jbefore '^mkswap ' '^swapon /'
check 'T1: fallocate created the swapfile'       jhas '^fallocate -l 2G'
check 'T1: fstab got the swap line'              file_has "$SCEN_DIR/etc/fstab" "$SCEN_DIR/swapfile"
check 'T1: swappiness conf written'              file_has "$SCEN_DIR/etc/sysctl.d/90-memo-swap.conf" 'vm.swappiness=10'
check 'T1: docker sources carry signed-by'       file_has "$SCEN_DIR/etc/apt/sources.list.d/docker.list" 'signed-by='
check 'T1: sources pinned to noble'              file_has "$SCEN_DIR/etc/apt/sources.list.d/docker.list" 'download.docker.com/linux/ubuntu noble'
check 'T1: docker keyring fetched'               test -f "$SCEN_DIR/etc/apt/keyrings/docker.asc"
check 'T1: apt-get install docker-ce + compose plugin' \
  jhas '^apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
check 'T1: usermod -aG docker deploy'            jhas '^usermod -aG docker deploy'
check 'T1: sudo group membership added'          jhas '^usermod -aG sudo deploy'
check 'T1: snap install --classic certbot'       jhas '^snap install --classic certbot'
check 'T1: http.server start before certbot'     jbefore 'python3 -m http.server 80' '^certbot certonly'
check 'T1: certonly = webroot + --cert-name + SINGLE -d stage (rehearsal)' \
  jhas '^certbot certonly .*--webroot -w .* --cert-name colourmountains\.ru -d stage\.colourmountains\.ru( |$)'
CB_LINE=$(grep -E '^certbot certonly' "$JOURNAL" | head -1 || true)
check 'T1: certonly carries EXACTLY ONE -d'      test "$(printf '%s\n' "$CB_LINE" | grep -o -- ' -d ' | wc -l)" -eq 1
check 'T1: certonly carries NO --expand'         test "$(printf '%s\n' "$CB_LINE" | grep -c -- '--expand' || true)" -eq 0
check 'T1: temp server stopped after certbot'    jbefore '^certbot certonly' 'python3 http.server stopped'
check 'T1: gate queried stage. via 8.8.8.8'       jhas '@8\.8\.8\.8 stage\.colourmountains\.ru A$'

check 'T3: at least 8 NEXT MANUAL STEP lines on run 1' steps_ge 8
check 'T3b: output names the rehearsal HTTPS entry'    grep -Fq 'https://stage.colourmountains.ru' "$OUT"
check 'T3b: output names the owner GO-LIVE re-run'     grep -q -- '--cert-mode golive' "$OUT"
check 'T3b: GO-LIVE step ends with the release-tag deploy' grep -Fq 'deploy the release tag' "$OUT"

check 'T10: /opt/memo exists'                    test -d "$SCEN_DIR/opt/memo"
check 'T10: env dir'                             test -d "$SCEN_DIR/opt/memo/env"
check 'T10: deploy dir'                          test -d "$SCEN_DIR/opt/memo/deploy"
check 'T10: data dir'                            test -d "$SCEN_DIR/opt/memo/data"
check 'T10: media dir'                           test -d "$SCEN_DIR/opt/memo/media"
check 'T10: media/public dir'                    test -d "$SCEN_DIR/opt/memo/media/public"
check 'T10: certs dir'                           test -d "$SCEN_DIR/opt/memo/certs"
check 'T10: acme dir'                            test -d "$SCEN_DIR/opt/memo/acme"
check 'T10: chown 1001:1001 journaled for data'  jhas 'chown 1001:1001 .*memo/data'
check 'T10: deploy-user chown journaled for env' jhas 'chown deploy:deploy .*memo/env'
check 'T10: deploy-user chown for deploy dir'    jhas 'chown deploy:deploy .*memo/deploy'

check 'T9: certs/fullchain.pem regular, not a symlink' test -f "$SCEN_DIR/opt/memo/certs/fullchain.pem" -a ! -L "$SCEN_DIR/opt/memo/certs/fullchain.pem"
check 'T9: certs/privkey.pem regular, not a symlink'   test -f "$SCEN_DIR/opt/memo/certs/privkey.pem" -a ! -L "$SCEN_DIR/opt/memo/certs/privkey.pem"
check 'T9: fullchain holds the ARCHIVE content'        file_has "$SCEN_DIR/opt/memo/certs/fullchain.pem" 'ARCHIVE-FULLCHAIN-1'
check 'T9: privkey holds the ARCHIVE content'          file_has "$SCEN_DIR/opt/memo/certs/privkey.pem" 'ARCHIVE-PRIVKEY-1'
check 'T9: privkey.pem mode 0600'                      mode_is "$SCEN_DIR/opt/memo/certs/privkey.pem" 600

HOOK=$SCEN_DIR/etc/letsencrypt/renewal-hooks/deploy/memo-edge-reload.sh
check 'T8: hook exists'                          test -f "$HOOK"
check 'T8: hook mode 0755'                       mode_is "$HOOK" 755
check 'T8: hook copies live fullchain.pem'       file_has "$HOOK" '/etc/letsencrypt/live/colourmountains.ru/fullchain.pem'
check 'T8: hook copies live privkey.pem'         file_has "$HOOK" '/etc/letsencrypt/live/colourmountains.ru/privkey.pem'
check 'T8: hook passes bash -n'                  bash -n "$HOOK"
check 'T8: hook resolves edge by compose label'  file_has "$HOOK" 'label=com.docker.compose.service=edge'
check 'T8: hook reloads the resolved id'         file_has "$HOOK" 'docker exec "$cid" nginx -t && docker exec "$cid" nginx -s reload'
check_not 'T8: hook NEVER execs a bare edge name' file_has "$HOOK" 'docker exec edge '
check '(extra) sudoers 90-deploy mode 0440'      mode_is "$SCEN_DIR/etc/sudoers.d/90-deploy" 440
check '(extra) sudoers grants NOPASSWD'          file_has "$SCEN_DIR/etc/sudoers.d/90-deploy" 'deploy ALL=(ALL) NOPASSWD:ALL'
check '(extra) authorized_keys installed'        file_has "$SCEN_DIR/home_root/deploy/.ssh/authorized_keys" "$KEY"
check '(extra) authorized_keys mode 0600'        mode_is "$SCEN_DIR/home_root/deploy/.ssh/authorized_keys" 600

OWNER_KEY='ssh-ed25519 AAAAOwnerKeyFixture personal@host'
DEPLOY_KEYS="$SCEN_DIR/home_root/deploy/.ssh/authorized_keys"
printf '%s\n' "$OWNER_KEY" >> "$DEPLOY_KEYS"
cp "$DEPLOY_KEYS" "$SCEN_DIR/expected-authorized-keys"

# — run 2 on the SAME state, journal truncated (mutations must NOT repeat) —
: > "$JOURNAL"
run_provision --user deploy --pubkey "$SCEN_DIR/pubkey.txt" --server-ip "$GATE_IP"

check 'T2: authorized_keys preserved byte-for-byte' cmp -s "$SCEN_DIR/expected-authorized-keys" "$DEPLOY_KEYS"
check 'T2: second run exits 0'                       test "$RC" -eq 0
check 'T2 control: blocks re-ran (ufw journaled)'    jhas '^ufw limit 22/tcp'
check 'T2 control: blocks re-ran (ln journaled)'     jhas '^ln -sf'
check 'T2: no useradd'                               jhasnt '^useradd '
check 'T2: no mkswap'                                jhasnt '^mkswap '
check 'T2: no swapon activation'                     jhasnt '^swapon /'
check 'T2: no snap install'                          jhasnt '^snap install'
check 'T2: no certbot certonly'                      jhasnt '^certbot certonly'
check 'T2: no DNS query (gate skipped behind lineage guard)' jhasnt '^dig '
check 'T2: no apt-get install at all'                jhasnt '^apt-get install'
check 'T2: no docker-ce install'                     jhasnt 'apt-get .*docker-ce'
check 'T2: no sshd reload'                           jhasnt '^systemctl reload ssh'
check 'T2: no sshd -t'                               jhasnt '^sshd -t'
check 'T8: hook NOT rewritten on run 2'              jhasnt 'tee .*memo-edge-reload\.sh'

# — T8b: the hook's resolution tail EXECUTED against the shims (hermetic):
# everything from the first ^cid= line to EOF (the runtime part after the
# copy_pair lines), run with the same strict flags the hook itself sets.
sed -n '/^cid=/,$p' "$HOOK" > "$SCEN_DIR/hook-tail.sh"
hook_exec() { # $1 = edge_ids content ('' = file absent → zero matches); sets HK_RC/HK_OUT
  rm -f "$SCEN_DIR/state/edge_ids"
  if [ -n "$1" ]; then printf '%s\n' "$1" > "$SCEN_DIR/state/edge_ids"; fi
  : > "$SCEN_DIR/state/hook-journal.log"
  HK_OUT=$SCEN_DIR/hook-out.log
  set +e
  env PATH="$BIN:$PATH" \
      JOURNAL="$SCEN_DIR/state/hook-journal.log" \
      STUB_STATE="$SCEN_DIR/state" \
      bash -euo pipefail "$SCEN_DIR/hook-tail.sh" >"$HK_OUT" 2>&1
  HK_RC=$?
  set -e
}

hook_exec ''
check 'T8b: zero ids → rc 1'                      test "$HK_RC" -eq 1
check 'T8b: zero ids → loud ERROR'                grep -Fq 'ERROR:' "$HK_OUT"
check 'T8b: zero ids → ERROR names the label'     grep -Fq 'com.docker.compose.service=edge' "$HK_OUT"
check 'T8b: zero ids → NO docker exec'            test "$(grep -Ec '^docker exec' "$SCEN_DIR/state/hook-journal.log" || true)" -eq 0

hook_exec "$(printf 'deploy-edge-1\ndeploy-edge-2')"
check 'T8b: two ids → rc 1'                       test "$HK_RC" -eq 1
check 'T8b: two ids → loud exactly-one ERROR'     grep -Fq 'exactly one' "$HK_OUT"
check 'T8b: two ids → NO docker exec'             test "$(grep -Ec '^docker exec' "$SCEN_DIR/state/hook-journal.log" || true)" -eq 0

hook_exec 'deploy-edge-1'
check 'T8b: one id → rc 0'                        test "$HK_RC" -eq 0
check 'T8b: one id → nginx -t journaled'          grep -Eq '^docker exec deploy-edge-1 nginx -t$' "$SCEN_DIR/state/hook-journal.log"
check 'T8b: one id → reload journaled'            grep -Eq '^docker exec deploy-edge-1 nginx -s reload$' "$SCEN_DIR/state/hook-journal.log"

# =============================================================================
# Scenario B — T4 lock-out guard: no --pubkey, no ~/.ssh/authorized_keys.
# =============================================================================
new_scenario B
run_provision --user deployer

check 'T4: exits non-zero'                      test "$RC" -ne 0
check 'T4: clear message names the key problem' grep -Eq 'public key|pubkey|authorized_keys' "$OUT"
check 'T4: NO sshd drop-in write'               jhasnt 'tee .*00-memo-hardening'
check 'T4: NO sshd -t'                          jhasnt '^sshd -t'
check 'T4: NO ssh reload'                       jhasnt '^systemctl reload ssh'

# =============================================================================
# Scenario G1 — DNS gate: stage.colourmountains.ru unresolved via BOTH public
# resolvers → exit EXACTLY 10, no certbot, the output names the gate domain
# and a public resolver. (Uses the ~/.ssh/authorized_keys fallback.)
# =============================================================================
new_scenario G1
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
# NOTE: no state/dig_answer → the dig shim returns NOTHING for every resolver
run_provision --user deploy --server-ip "$GATE_IP"

check 'G1: exit code is exactly 10'             test "$RC" -eq 10
check 'G1: NO certbot certonly'                 jhasnt '^certbot certonly'
check 'G1: output names the gate domain'        grep -Fq 'stage.colourmountains.ru' "$OUT"
check 'G1: output names a public resolver'      grep -Fq '8.8.8.8' "$OUT"
check 'G1: output tells to set the A record'    grep -Fq "$GATE_IP" "$OUT"
check '(extra) fallback keys honored: user created' jhas '^useradd -m -s /bin/bash deploy'

# =============================================================================
# Scenario G2 — gate: stage. resolves to ANOTHER server (the old one) →
# exit 10, the output shows the observed and the expected IP, no certbot.
# =============================================================================
new_scenario G2
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$OLD_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP"

check 'G2: exit code is exactly 10'             test "$RC" -eq 10
check 'G2: NO certbot certonly'                 jhasnt '^certbot certonly'
check 'G2: output shows the observed IP'        grep -Fq "$OLD_IP" "$OUT"
check 'G2: output shows the expected IP'        grep -Fq "$GATE_IP" "$OUT"

# =============================================================================
# Scenario G3 — gate: --server-ip missing AND PROVISION_SERVER_IP unset →
# exit 10 with the --server-ip hint, no certbot.
# G3b — env fallback: PROVISION_SERVER_IP alone → the gate passes.
# =============================================================================
new_scenario G3
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy

check 'G3: exit code is exactly 10'             test "$RC" -eq 10
check 'G3: NO certbot certonly'                 jhasnt '^certbot certonly'
check 'G3: NO DNS query before the pause'       jhasnt '^dig '
check 'G3: output contains the --server-ip hint' grep -q -- '--server-ip' "$OUT"
check 'G3: output mentions PROVISION_SERVER_IP' grep -Fq 'PROVISION_SERVER_IP' "$OUT"

new_scenario G3b
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
PRESET_ENV="PROVISION_SERVER_IP=$GATE_IP"
run_provision --user deploy

check 'G3b: env fallback lets the gate pass → exit 0' test "$RC" -eq 0
check 'G3b: certbot certonly ran'               jhas '^certbot certonly'

# =============================================================================
# Scenario G4 — resolver fallback: 8.8.8.8 DOWN → 1.1.1.1 decides (both
# queries journaled, certbot reached). G4b — BOTH down → exit 10.
# =============================================================================
new_scenario G4
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
printf '%s\n' '8.8.8.8' > "$SCEN_DIR/state/dig_down"
run_provision --user deploy --server-ip "$GATE_IP"

check 'G4: exit 0'                              test "$RC" -eq 0
check 'G4: certbot certonly ran'                jhas '^certbot certonly'
check 'G4: first resolver was queried (and failed)' jhas '@8\.8\.8\.8 stage\.colourmountains\.ru A$'
check 'G4: second resolver decided'             jhas '@1\.1\.1\.1 stage\.colourmountains\.ru A$'

new_scenario G4b
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
printf '%s\n' '8.8.8.8' '1.1.1.1' > "$SCEN_DIR/state/dig_down"
run_provision --user deploy --server-ip "$GATE_IP"

check 'G4b: exit code is exactly 10'            test "$RC" -eq 10
check 'G4b: NO certbot certonly'                jhasnt '^certbot certonly'
check 'G4b: output names both public resolvers' grep -Fq '1.1.1.1' "$OUT"

# =============================================================================
# Scenario G5 — the gate IGNORES the three main names: fake dig answers the
# OLD server for them and THIS server for stage. → gate passes; the journal
# has NO query for a main name (space-anchored: stage.colourmountains.ru
# contains colourmountains.ru).
# =============================================================================
new_scenario G5
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
printf '%s\n' "$OLD_IP" > "$SCEN_DIR/state/dig_answer_colourmountains.ru"
printf '%s\n' "$OLD_IP" > "$SCEN_DIR/state/dig_answer_www.colourmountains.ru"
printf '%s\n' "$OLD_IP" > "$SCEN_DIR/state/dig_answer_xn--b1acfa3biol7a6ce.xn--p1ai"
run_provision --user deploy --server-ip "$GATE_IP"

check 'G5: gate passes → exit 0'                test "$RC" -eq 0
check 'G5: certbot certonly ran'                jhas '^certbot certonly'
check 'G5: stage. was queried'                   jhas ' stage\.colourmountains\.ru A$'
check 'G5: canonical was NEVER queried'         jhasnt ' colourmountains\.ru A$'
check 'G5: www was NEVER queried'               jhasnt ' www\.colourmountains\.ru A$'
check 'G5: punycode name was NEVER queried'     jhasnt ' xn--b1acfa3biol7a6ce\.xn--p1ai A$'

# =============================================================================
# Scenario D — T6 port 80 occupied in REHEARSAL mode → exit EXACTLY 11,
# no certbot certonly, no temp server.
# =============================================================================
new_scenario D
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
printf 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*\n' > "$SCEN_DIR/state/ss_ltn"
run_provision --user deploy --server-ip "$GATE_IP"

check 'T6: exit code is exactly 11'             test "$RC" -eq 11
check 'T6: NO certbot certonly'                 jhasnt '^certbot certonly'
check 'T6: temp server never started'           jhasnt 'python3 -m http.server'

# =============================================================================
# Scenario GOLIVE1 — go-live with port 80 BUSY (the running edge serves the
# ACME webroot): a pre-existing single-name lineage + an OLD pair in
# /opt/memo/certs + exactly ONE edge container on the compose label (docker
# shim). NO temp server; certbot --expand with the exact 4-name -d list; the
# pair is REPLACED; edge looked up by the label and reloaded BY ID (never
# the bare service name); exit 0; acceptance text mentions subjectAltName.
# =============================================================================
new_scenario GOLIVE1
mkdir -p "$SCEN_DIR/home/.ssh" "$SCEN_DIR/opt/memo/certs"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
seed_lineage "$SCEN_DIR"
printf 'OLD-PAIR-FULLCHAIN\n' > "$SCEN_DIR/opt/memo/certs/fullchain.pem"
printf 'OLD-PAIR-PRIVKEY\n'   > "$SCEN_DIR/opt/memo/certs/privkey.pem"
printf 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*\n' > "$SCEN_DIR/state/ss_ltn"
# edge_running = legacy shim knob (the pre-label inspect path; the label
# lookup ignores it) — kept so the "never the bare name" guard stays honest
: > "$SCEN_DIR/state/edge_running"
printf 'deploy-edge-1\n' > "$SCEN_DIR/state/edge_ids"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP" --cert-mode golive

check 'GOLIVE-1: exit 0'                        test "$RC" -eq 0
check 'GOLIVE-1: NO temporary http.server'      jhasnt 'python3 -m http.server'
check 'GOLIVE-1: certbot --expand 4-name list in order' \
  jhas '^certbot certonly .*--cert-name colourmountains\.ru --expand -d colourmountains\.ru -d www\.colourmountains\.ru -d xn--b1acfa3biol7a6ce\.xn--p1ai -d stage\.colourmountains\.ru'
check 'GOLIVE-1: fullchain REPLACED with the new lineage' file_has "$SCEN_DIR/opt/memo/certs/fullchain.pem" 'ARCHIVE-FULLCHAIN-1'
check_not 'GOLIVE-1: old pair content GONE'     file_has "$SCEN_DIR/opt/memo/certs/fullchain.pem" 'OLD-PAIR-FULLCHAIN'
check 'GOLIVE-1: privkey REPLACED'              file_has "$SCEN_DIR/opt/memo/certs/privkey.pem" 'ARCHIVE-PRIVKEY-1'
check 'GOLIVE-1: privkey mode 0600'             mode_is "$SCEN_DIR/opt/memo/certs/privkey.pem" 600
check 'GOLIVE-1: edge looked up by compose label' \
  jhas '^docker ps -q --filter label=com\.docker\.compose\.service=edge$'
check 'GOLIVE-1: edge nginx -t journaled (by id)'    jhas '^docker exec deploy-edge-1 nginx -t$'
check 'GOLIVE-1: edge reload journaled (by id)'      jhas '^docker exec deploy-edge-1 nginx -s reload$'
check 'GOLIVE-1: bare edge name NEVER exec-ed'       jhasnt '^docker exec edge '
check 'GOLIVE-1: no docker inspect fallback'         jhasnt '^docker inspect '
check 'GOLIVE-1: acceptance text mentions subjectAltName' grep -Fq 'subjectAltName' "$OUT"

# =============================================================================
# Scenario GOLIVE-2 — go-live with port 80 FREE: temp server starts before
# certbot and stops after; the same 4-name --expand certbot line.
# =============================================================================
new_scenario GOLIVE2
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP" --cert-mode golive

check 'GOLIVE-2: exit 0'                        test "$RC" -eq 0
check 'GOLIVE-2: temp server before certbot'    jbefore 'python3 -m http.server 80' '^certbot certonly'
check 'GOLIVE-2: temp server stopped after'     jbefore '^certbot certonly' 'python3 http.server stopped'
check 'GOLIVE-2: certbot --expand 4-name list in order' \
  jhas '^certbot certonly .*--cert-name colourmountains\.ru --expand -d colourmountains\.ru -d www\.colourmountains\.ru -d xn--b1acfa3biol7a6ce\.xn--p1ai -d stage\.colourmountains\.ru'
check 'GOLIVE-2: pair copied'                   file_has "$SCEN_DIR/opt/memo/certs/fullchain.pem" 'ARCHIVE-FULLCHAIN-1'

# =============================================================================
# Scenario GOLIVE-3 — edge NOT running: no docker exec in the journal, the
# "not running" note printed, exit 0 (never fails the script here).
# =============================================================================
new_scenario GOLIVE3
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP" --cert-mode golive

check 'GOLIVE-3: exit 0'                        test "$RC" -eq 0
check 'GOLIVE-3: NO docker exec at all'         jhasnt '^docker exec'
check 'GOLIVE-3: "not running" note printed'    grep -Fq 'edge is not running' "$OUT"

# =============================================================================
# Scenario GOLIVE-4 — the gate applies in golive mode too: stage. → wrong IP
# → exit 10, no certbot.
# =============================================================================
new_scenario GOLIVE4
mkdir -p "$SCEN_DIR/home/.ssh"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
printf '%s\n' "$OLD_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP" --cert-mode golive

check 'GOLIVE-4: exit code is exactly 10'       test "$RC" -eq 10
check 'GOLIVE-4: NO certbot certonly'           jhasnt '^certbot certonly'
check 'GOLIVE-4: output shows both IPs'         grep -Fq "$OLD_IP" "$OUT" && grep -Fq "$GATE_IP" "$OUT"

# =============================================================================
# Scenario GOLIVE5 — TWO edge containers match the compose label: ambiguous
# state → exit EXACTLY 1, loud ERROR ("refusing to guess"), NO docker exec
# at all; the pair was already replaced (copy_cert precedes the lookup).
# Port 80 busy (like GOLIVE1) so no temp server is involved.
# =============================================================================
new_scenario GOLIVE5
mkdir -p "$SCEN_DIR/home/.ssh" "$SCEN_DIR/opt/memo/certs"
printf '%s\n' "$KEY" > "$SCEN_DIR/home/.ssh/authorized_keys"
seed_lineage "$SCEN_DIR"
printf 'OLD-PAIR-FULLCHAIN\n' > "$SCEN_DIR/opt/memo/certs/fullchain.pem"
printf 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*\n' > "$SCEN_DIR/state/ss_ltn"
printf 'deploy-edge-1\ndeploy-edge-2\n' > "$SCEN_DIR/state/edge_ids"
printf '%s\n' "$GATE_IP" > "$SCEN_DIR/state/dig_answer"
run_provision --user deploy --server-ip "$GATE_IP" --cert-mode golive

check 'GOLIVE-5: exit code is exactly 1'        test "$RC" -eq 1
check 'GOLIVE-5: loud ERROR refuses to guess'   grep -Fq 'refusing to guess which edge container to reload' "$OUT"
check 'GOLIVE-5: lookup used the compose label' jhas '^docker ps -q --filter label=com\.docker\.compose\.service=edge$'
check 'GOLIVE-5: NO docker exec at all'         jhasnt '^docker exec'
check 'GOLIVE-5: pair replaced BEFORE the abort' file_has "$SCEN_DIR/opt/memo/certs/fullchain.pem" 'ARCHIVE-FULLCHAIN-1'

# =============================================================================
# Scenario E — (extra) preflight: non-Ubuntu host → exit 2, nothing done.
# =============================================================================
new_scenario E
printf 'ID=debian\nVERSION_CODENAME=bookworm\n' > "$SCEN_DIR/etc/os-release"
run_provision --user deploy

check 'preflight: non-ubuntu exits 2'           test "$RC" -eq 2
check 'preflight: nothing was done'             test ! -s "$JOURNAL"

# =============================================================================
# T7 — usage: missing --user / unknown option / --help / bad flag values
# (plain env: the parser must exit BEFORE any preflight or filesystem access).
# =============================================================================
t7_run() { # args... → sets T7_RC, T7_OUT
  T7_OUT=$WORK/t7.log
  set +e
  HOME="$WORK" PROVISION_SERVER_IP='' bash "$UNDER_TEST" "$@" >"$T7_OUT" 2>&1
  T7_RC=$?
  set -e
}

t7_run
check 'T7: missing --user exits non-zero'       test "$T7_RC" -ne 0
check 'T7: missing --user prints usage'         grep -q 'Usage:' "$T7_OUT"

t7_run --wat
check 'T7: unknown option exits non-zero'       test "$T7_RC" -ne 0
check 'T7: unknown option prints usage'         grep -q 'Usage:' "$T7_OUT"

t7_run --user deploy --cert-mode stale
check 'ARGS: invalid --cert-mode exits non-zero'        test "$T7_RC" -ne 0
check 'ARGS: invalid --cert-mode is NOT the DNS pause'  test "$T7_RC" -ne 10
check 'ARGS: invalid --cert-mode prints usage'          grep -q 'Usage:' "$T7_OUT"

t7_run --user deploy --server-ip not-an-ip
check 'ARGS: malformed --server-ip exits non-zero'      test "$T7_RC" -ne 0
check 'ARGS: malformed --server-ip is NOT the DNS pause' test "$T7_RC" -ne 10
check 'ARGS: malformed --server-ip prints usage'        grep -q 'Usage:' "$T7_OUT"

t7_run --help
check 'T7: --help exits 0'                      test "$T7_RC" -eq 0
check 'T7: --help prints usage'                 grep -q 'Usage:' "$T7_OUT"
check 'T7: usage documents the test seams'      grep -q 'PROVISION_ETC_ROOT' "$T7_OUT"
check 'T7: usage documents exit code 10 (pause)' grep -Eq '10.*PAUSED|PAUSED' "$T7_OUT"
check 'T7: usage documents --user as required'  grep -q -- '--user' "$T7_OUT"
check 'T7: usage documents --cert-mode'         grep -q -- '--cert-mode' "$T7_OUT"
check 'T7: usage documents --server-ip'         grep -q -- '--server-ip' "$T7_OUT"
check 'T7: usage documents PROVISION_SERVER_IP' grep -q 'PROVISION_SERVER_IP' "$T7_OUT"

# =============================================================================
printf 'PASS %d / FAIL %d\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
