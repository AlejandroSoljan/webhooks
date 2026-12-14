#!/usr/bin/env bash
# Asisto | Version: 5.00.363 | Fecha: 2026-12-14
set -euo pipefail

usage() {
  echo "Usage: $0 --release ACTIVE_RELEASE --reviewed-main-sha 40_HEX_SHA --confirm-active-release ACTIVE_RELEASE" >&2
  exit 2
}

release=
reviewed_sha=
confirmation=
while (($#)); do
  case "$1" in
    --release) (($# >= 2)) || usage; release=$2; shift 2 ;;
    --reviewed-main-sha) (($# >= 2)) || usage; reviewed_sha=$2; shift 2 ;;
    --confirm-active-release) (($# >= 2)) || usage; confirmation=$2; shift 2 ;;
    *) usage ;;
  esac
done
[[ "$(id -u)" == 0 ]] || { echo "Run this command with sudo" >&2; exit 1; }
[[ "$release" =~ ^[A-Za-z0-9._-]+$ && "$confirmation" == "$release" ]] || usage
[[ "$reviewed_sha" =~ ^[0-9a-f]{40}$ ]] || usage

exec 9>/run/lock/asisto-auto-deploy.lock
flock -n 9 || { echo "A deployment is running" >&2; exit 1; }

source_dir=/var/lib/asisto/deploy-source
git -C "$source_dir" fetch --quiet --depth=1 origin main
main_sha=$(git -C "$source_dir" rev-parse FETCH_HEAD)
[[ "$main_sha" == "$reviewed_sha" ]] || { echo "Reviewed SHA is not the current origin/main" >&2; exit 1; }

current=/opt/asisto/current
active=$(readlink -f "$current")
expected="/opt/asisto/releases/$release"
[[ "$active" == "$expected" && -d "$active" ]] || { echo "Active release changed; no baseline was written" >&2; exit 1; }
systemctl is-active --quiet asisto-production || { echo "Production service is not active" >&2; exit 1; }
curl --fail --silent --max-time 5 http://127.0.0.1:3000/healthz | grep -q '"ok":true' || { echo "Production health check failed" >&2; exit 1; }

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
fingerprint=$(file_hashes "$active" | sha256sum | cut -d' ' -f1)
state_dir=/var/lib/asisto-release-checks
install -d -o root -g root -m 0750 "$state_dir"
record="$state_dir/$release.sha256"
if [[ -e "$record" ]]; then
  [[ "$(cat "$record")" == "$fingerprint" ]] || { echo "Existing baseline differs; refusing to overwrite it" >&2; exit 1; }
  echo "Verified baseline already exists for $release ($reviewed_sha)"
  exit 0
fi
tmp=$(mktemp "$state_dir/.baseline.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "$fingerprint" > "$tmp"
chown root:root "$tmp"
chmod 0440 "$tmp"
[[ "$(readlink -f "$current")" == "$active" ]] || { echo "Active release changed before baseline write" >&2; exit 1; }
mv -T -- "$tmp" "$record"
trap - EXIT
echo "Recorded verified baseline for $release against reviewed main $reviewed_sha; no application files or data changed"
