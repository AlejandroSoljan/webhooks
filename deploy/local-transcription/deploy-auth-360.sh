set -eu
previous=$(readlink -f /opt/asisto/current)
[ "$previous" = /opt/asisto/releases/v5.00.360-local-spanish-20261130 ] || { echo 'Active release changed'; exit 1; }
echo 'e5e482669ccacc9f1961d27f6a7bcdb20f109ed54923a283ee1677b7e9966cac  /tmp/AsistoTranscriptionRuntime-win-x64-2.zip' | sha256sum -c -
next=/opt/asisto/releases/v5.00.360-local-spanish-auth-20261130
[ ! -e "$next" ]
cp -a --reflink=auto "$previous" "$next"
tar --no-same-owner -xzf /tmp/local-transcription-auth-360.tgz -C "$next"
cp /tmp/AsistoTranscriptionRuntime-win-x64-2.zip "$next/static/downloads/"
for f in auth_ui.js src/support/service.js src/support/devices.js src/support/local_transcription.js src/support/migration.js desktop/support/agent.cjs desktop/support/local.cjs desktop/support/transcription.cjs extensions/whatsapp-support/panel.js; do node --check "$next/$f"; done
chown -R asisto:asisto "$next"
cd "$next"
node - <<'JS'
require('dotenv').config({path:'/etc/asisto/production.env',quiet:true});
const {MongoClient}=require('mongodb');
(async()=>{if(process.env.MONGODB_DBNAME!=='Cluster0')throw Error('unexpected database');const c=await new MongoClient(process.env.MONGODB_URI).connect();try{const db=c.db(process.env.MONGODB_DBNAME);await db.command({ping:1});console.log('Database verified',require('os').hostname(),db.databaseName);await db.collection('support_local_transcriptions').createIndex({tenantId:1,userId:1,state:1,createdAt:1},{name:'owner_queue'});console.log('Local queue index OK');}finally{await c.close();}})().catch(()=>{console.error('Database verification/index failed');process.exitCode=1});
JS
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
