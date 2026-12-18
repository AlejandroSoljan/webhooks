// Asisto | Version: 5.00.382 | Fecha: 2026-12-18
const http = require('node:http');
const ORIGIN = 'https://asistobot.com.ar';
const EXTENSION_ORIGIN = 'chrome-extension://mhdkipfdcoobcghfoklghmpfgkcbbaop';
const RECOVERY_COOLDOWN_MS = 10 * 60 * 1000;
const RECOVERY_LIMIT = 24;
const RECOVERY_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const RECOVERY_CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const recoveryContact = /^\d{1,20}@(lid|s\.whatsapp\.net)$/;
const recoveryGroup = /^\d{1,20}(?:-\d{1,20})?@g\.us$/;
function validRecoveryMessage(row, now) {
  if (typeof row?.jid !== 'string' || typeof row.id !== 'string' ||
      !/^[a-zA-Z0-9]{10,128}$/.test(row.id) || typeof row.fromMe !== 'boolean' ||
      typeof row.at !== 'string' || row.at.length !== 24) return false;
  const at = Date.parse(row.at);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== row.at ||
      at < now - RECOVERY_MAX_AGE_MS || at > now + RECOVERY_CLOCK_TOLERANCE_MS) return false;
  const group = recoveryGroup.test(row.jid);
  if (!group && !recoveryContact.test(row.jid)) return false;
  if (row.participant !== undefined && (typeof row.participant !== 'string' || !recoveryContact.test(row.participant))) return false;
  return !group || row.fromMe || !!row.participant;
}

async function startLocal({ readAccount, transcription, recoverAudio, getRuntimeInfo, port = 17658 }) {
  const requestedAudio = new Map();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const deny = status => { res.writeHead(status); res.end(); };
    const origin = req.headers.origin;
    const recoveryRequest = req.url === '/recover-audio';
    const runtimeInfoRequest = req.url === '/runtime-info';
    const extensionRequest = (req.url === '/extension-session' || req.url === '/transcription' || recoveryRequest || runtimeInfoRequest) && (origin === EXTENSION_ORIGIN || (!origin && req.headers['x-asisto-extension-id'] === EXTENSION_ORIGIN.slice('chrome-extension://'.length)));
    const pairingRequest = req.url === '/pairing' && origin === ORIGIN;
    if ((!extensionRequest && !pairingRequest) || req.headers.host !== `127.0.0.1:${server.address().port}`) return deny(403);
    res.setHeader('Access-Control-Allow-Origin', origin || EXTENSION_ORIGIN);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      if (!['GET', 'POST'].includes(req.headers['access-control-request-method']) || !String(req.headers['access-control-request-headers'] || '').toLowerCase().split(',').map(x => x.trim()).includes('x-asisto-local')) return deny(403);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Allow-Headers', 'X-Asisto-Local, X-Asisto-Extension-Id, Content-Type');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      return deny(204);
    }
    if ((req.method !== 'GET' && !((req.url === '/transcription' || recoveryRequest) && req.method === 'POST')) || req.headers['x-asisto-local'] !== '1') return deny(403);
    try {
      const account = readAccount();
      if (extensionRequest) {
        if (!account?.approved || !/^[A-Za-z0-9_-]{43}$/.test(account.token || '')) return deny(401);
        res.setHeader('Content-Type', 'application/json');
        if (runtimeInfoRequest) {
          const info = getRuntimeInfo?.() || {};
          const version = /^\d+\.\d+\.\d+$/.test(info.version || '') ? info.version : null;
          return res.end(JSON.stringify({ script: 'agent.cjs', version }));
        }
        if (recoveryRequest) {
          if (!recoverAudio || req.method !== 'POST') return deny(404);
          if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return deny(415);
          if (Number(req.headers['content-length']) > 2048) return deny(413);
          const chunks = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 2048) return deny(413);
            chunks.push(chunk);
          }
          let input;
          try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return deny(400); }
          if (!account.tenantId || !account.userId || input?.owner !== account.tenantId + ':' + account.userId) return deny(403);
          const messages = input.messages, now = Date.now();
          if (!Array.isArray(messages) || messages.length < 1 || messages.length > 3 || !messages.every(row => validRecoveryMessage(row, now))) return deny(400);
          const batch = [], keys = [];
          for (const [key, time] of requestedAudio) {
            if (now - time >= RECOVERY_COOLDOWN_MS) requestedAudio.delete(key);
          }
          for (const { jid, id, fromMe, at, participant } of messages) {
            if (requestedAudio.size >= RECOVERY_LIMIT) break;
            const key = input.owner + ':' + jid + ':' + id + ':' + fromMe;
            if (requestedAudio.has(key)) continue;
            requestedAudio.set(key, now);
            batch.push({ jid, id, fromMe, at, ...(participant ? { participant } : {}) });
            keys.push(key);
          }
          try {
            if (batch.length) await recoverAudio(batch);
            return res.end(JSON.stringify({ requested: batch.length }));
          } catch {
            for (const key of keys) requestedAudio.delete(key);
            res.statusCode = 409;
            return res.end(JSON.stringify({ error: 'whatsapp_not_connected' }));
          }
        }
        if (req.url === '/transcription') {
          if (!transcription || req.method !== 'POST') return deny(404);
          let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 2048) return deny(413); }
          const input = JSON.parse(body);
          if (input.owner !== account.tenantId + ':' + account.userId) return deny(403);
          try { return res.end(JSON.stringify(await transcription.handle(input))); }
          catch (error) { res.statusCode = 409; return res.end(JSON.stringify({ error: error.message })); }
        }
        return res.end(JSON.stringify({ token: account.token }));
      }
      let state = { state: 'starting' };
      if (account?.approved) state = { state: 'approved', userId: account.userId, tenantId: account.tenantId };
      else if (account && new Date(account.expiresAt) > new Date() && /^[A-F0-9]{12}$/.test(account.code || '')) state = { state: 'pending', code: account.code };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(state));
    } catch { deny(503); }
  });
  server.requestTimeout = 5000; server.headersTimeout = 5000; server.maxHeadersCount = 20;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server;
}
module.exports = { startLocal };
