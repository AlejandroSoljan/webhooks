#!/bin/sh
# Standalone staging test with a synthetic origin and a loopback proxy.
set -eu
src=${1:?path to wweb-agent-db.conf}
dir=$(mktemp -d)
test_port=19317
origin_port=19318
trap 'if [ -f "$dir/nginx.pid" ]; then nginx -p "$dir/" -c test.conf -s quit; fi' EXIT
sed "s/127\.0\.0\.1:3000/127.0.0.1:$origin_port/" "$src" > "$dir/snippet"
head -c 16384 /dev/zero | tr '\000' x > "$dir/data"
cat > "$dir/test.conf" <<EOF
pid $dir/nginx.pid;
error_log $dir/error.log;
events {}
http {
  access_log off;
  client_body_temp_path $dir/client;
  proxy_temp_path $dir/proxy;
  fastcgi_temp_path $dir/fastcgi;
  uwsgi_temp_path $dir/uwsgi;
  scgi_temp_path $dir/scgi;
  server { listen 127.0.0.1:$origin_port; location = /api/ext/wweb/agent/db { default_type application/json; alias $dir/data; } }
  server { listen 127.0.0.1:$test_port; include $dir/snippet; }
}
EOF
nginx -p "$dir/" -c test.conf -t
nginx -p "$dir/" -c test.conf
url="http://127.0.0.1:$test_port/api/ext/wweb/agent/db"
curl -fsS -H 'Accept-Encoding: identity' "$url" -o "$dir/plain"
curl -fsS -H 'Via: 1.1 synthetic' -H 'Accept-Encoding: gzip' -D "$dir/headers" "$url" -o "$dir/gz"
grep -iq '^Content-Encoding: gzip' "$dir/headers"
gzip -dc "$dir/gz" | cmp - "$dir/data"
cmp "$dir/plain" "$dir/data"
wc -c "$dir/plain" "$dir/gz"
