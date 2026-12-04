#!/usr/bin/env bash
# Asisto | Reversible MCN policy release without changing queues/auth/config | 2026-12-04
set -euo pipefail
base=${1:?base}; service=${2:?service}; port=${3:?port}; commit=${4:?commit}
case "$base:$service:$port" in
 /opt/asisto:asisto-production:3000|/opt/asisto/turnero:asisto-turnero:3102|/opt/asisto/turnero-local:asisto-turnero-local:3102) ;;
 *) exit 2 ;;
esac
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
# Production shares the publisher lock; take it before capturing the active release.
if [[ "$base" == /opt/asisto ]]; then
 exec 9>/run/lock/asisto-auto-deploy.lock
else
 exec 9>"$base/mcn-all-stock.lock"
fi
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
previous=$(readlink -f "$base/current")
case "$previous" in "$base"/releases/*) ;; *) exit 2 ;; esac
release="$previous-mcn-all-stock-${commit:0:12}"
test ! -e "$release"
state_dir=/var/lib/asisto-release-checks
review_dir=/var/lib/asisto-review
pending_manifest=
previous_manifest=
baseline_tmp=
manifest_existed=0
preserve_backup=0
cleanup() {
 if [[ -n "$pending_manifest" ]]; then rm -f -- "$pending_manifest"; fi
 if [[ -n "$baseline_tmp" ]]; then rm -f -- "$baseline_tmp"; fi
 if [[ -n "$previous_manifest" && "$preserve_backup" = 0 ]]; then rm -f -- "$previous_manifest"; fi
}
trap cleanup EXIT
# Keep this digest contract identical to deploy/lightsail/auto-deploy.sh.
release_digest() (
 cd "$1"
 find . -maxdepth 1 -type f \( -name '*.js' -o -name '*.html' -o -name '*.json' -o -name '*.png' -o -name '*.jpg' -o -name '*.ico' \) -print0
 find src static desktop scripts extensions tests data -type f -print0
)
file_hashes() (
 set -o pipefail
 cd "$1"
 release_digest "$PWD" | LC_ALL=C sort -z | xargs -0 -r sha256sum --
)
fingerprint() {
 file_hashes "$1" | sha256sum | cut -d' ' -f1
}
check_active() {
 [[ "$(readlink -f "$base/current")" == "$previous" ]] || { echo 'Active release changed; aborting' >&2; return 1; }
 if [[ "$base" == /opt/asisto ]]; then
  local record="$state_dir/$(basename "$previous").sha256"
  [[ -f "$record" ]] || { echo 'Active production release has no verified baseline; reconcile it before publishing' >&2; return 1; }
  [[ "$(fingerprint "$previous")" == "$(<"$record")" ]] || { echo 'Active production fingerprint differs from its verified baseline; aborting' >&2; return 1; }
 fi
}
check_active
cp -a --reflink=auto "$previous" "$release"
node "$(dirname "$0")/patch-mcn-all-stock.cjs" "$release"
node --check "$release/qr_product_web.js"
for file in turnero_server.js customer_app_web.js qr_local_scanner.js; do
 if test -f "$previous/$file"; then cmp "$previous/$file" "$release/$file"; fi
done
printf 'commit=%s\nprevious=%s\n' "$commit" "$previous" > "$release/MCN_ALL_STOCK_RELEASE.txt"
check_active
if [[ "$base" == /opt/asisto ]]; then
 install -d -o root -g manager-go-dev -m 0750 "$review_dir"
 pending_manifest=$(mktemp "$review_dir/.production.XXXXXXXX")
 printf '# Release %s\n# UTC %s\n' "$release" "$(date -u +%FT%TZ)" > "$pending_manifest"
 file_hashes "$release" >> "$pending_manifest"
 chown root:manager-go-dev "$pending_manifest"
 chmod 0440 "$pending_manifest"
 if [[ -f "$review_dir/production.sha256" ]]; then
  previous_manifest=$(mktemp "$review_dir/.production-before-mcn.XXXXXXXX")
  cp -p -- "$review_dir/production.sha256" "$previous_manifest"
  manifest_existed=1
 fi
 baseline_tmp=$(mktemp "$state_dir/.mcn-all-stock.XXXXXXXX")
 tail -n +3 "$pending_manifest" | sha256sum | cut -d' ' -f1 > "$baseline_tmp"
 chown root:root "$baseline_tmp"
 chmod 0644 "$baseline_tmp"
 mv -Tf -- "$baseline_tmp" "$state_dir/$(basename "$release").sha256"
 baseline_tmp=
fi
rollback() {
 local failed_status=$?
 trap - ERR
 preserve_backup=1
 local active
 active=$(readlink -f "$base/current")
 if [[ "$active" != "$release" && "$active" != "$previous" ]]; then
  echo 'Another publisher changed current; automatic rollback refused, previous manifest backup retained' >&2
  exit "$failed_status"
 fi
 ln -s "$previous" "$base/mcn-stock-rollback-$$"
 mv -Tf "$base/mcn-stock-rollback-$$" "$base/current"
 if [[ "$base" == /opt/asisto ]]; then
  if [[ "$manifest_existed" = 1 ]]; then
   mv -Tf -- "$previous_manifest" "$review_dir/production.sha256"
   previous_manifest=
  else
   rm -f -- "$review_dir/production.sha256"
  fi
 fi
 systemctl restart "$service"
 preserve_backup=0
 echo "Publication failed; restored $previous" >&2
 exit "$failed_status"
}
trap rollback ERR
ln -s "$release" "$base/mcn-stock-next-$$"
mv -Tf "$base/mcn-stock-next-$$" "$base/current"
systemctl restart "$service"
healthy=0
for attempt in $(seq 1 30); do
 if curl --fail --silent --max-time 2 "http://127.0.0.1:$port/healthz" | grep -q '"ok":true'; then healthy=1; break; fi
 sleep 1
done
test "$healthy" = 1
systemctl is-active --quiet "$service"
[[ "$(readlink -f "$base/current")" == "$release" ]]
if [[ "$base" == /opt/asisto ]]; then
 mv -Tf -- "$pending_manifest" "$review_dir/production.sha256"
 pending_manifest=
fi
trap - ERR
printf 'ACTIVE=%s\nPREVIOUS=%s\n' "$release" "$previous"
