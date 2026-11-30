set -eu
previous=$(readlink -f /opt/asisto/current)
[ "$previous" = /opt/asisto/releases/260e3afc08e6-auto-pKZwrZRu ] || { echo 'Active release changed'; exit 1; }
echo 'e5e482669ccacc9f1961d27f6a7bcdb20f109ed54923a283ee1677b7e9966cac  /tmp/AsistoTranscriptionRuntime-win-x64-2.zip' | sha256sum -c -
next=/opt/asisto/releases/v5.00.360-local-spanish-20261130
[ ! -e "$next" ]
cp -a --reflink=auto "$previous" "$next"
tar --no-same-owner -xzf /tmp/local-transcription-360.tgz -C "$next"
cp /tmp/AsistoTranscriptionRuntime-win-x64-2.zip "$next/static/downloads/"
for f in src/support/service.js src/support/devices.js src/support/local_transcription.js src/support/migration.js desktop/support/agent.cjs desktop/support/local.cjs desktop/support/transcription.cjs extensions/whatsapp-support/panel.js; do node --check "$next/$f"; done
chown -R asisto:asisto "$next"
ln -s "$next" /opt/asisto/current-local-next
mv -Tf /opt/asisto/current-local-next /opt/asisto/current
if systemctl restart asisto-production; then
 for n in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3000/healthz; then echo; readlink -f /opt/asisto/current; exit 0; fi
  sleep 2
 done
fi
ln -s "$previous" /opt/asisto/current-local-rollback
mv -Tf /opt/asisto/current-local-rollback /opt/asisto/current
systemctl restart asisto-production
exit 1
