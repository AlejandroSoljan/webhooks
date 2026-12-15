const person = /^\d{1,20}@(lid|s\.whatsapp\.net)$/;
const group = /^\d{1,20}(?:-\d{1,20})?@g\.us$/;
const rawKey = /^(true|false)_(\d{1,20}@(lid|s\.whatsapp\.net|c\.us)|\d{1,20}(?:-\d{1,20})?@g\.us)_([A-Za-z0-9]{10,128})(?:_(\d{1,20}@(lid|s\.whatsapp\.net|c\.us)))?$/;
const verifiedSource = 'baileys-address-binding';

const validChatJid = jid => typeof jid === 'string' && (person.test(jid) || group.test(jid));

function parseSourceKey(key) {
  if (typeof key !== 'string' || key.length > 260) return null;
  const parsed = rawKey.exec(key);
  if (!parsed) return null;
  const [, direction, address, , id, participant] = parsed;
  const jid = address.replace(/@c\.us$/, '@s.whatsapp.net');
  if (participant && !group.test(jid)) return null;
  return { jid, id, fromMe: direction === 'true' };
}

async function contactDirectory(service, scope, jids) {
  const names = new Map(), verified = new Map(), links = new Map();
  const rowsFor = ids => service.col('contacts').find({
    ...scope, $or: [{ jid: { $in: ids } }, { verifiedAlias: { $in: ids }, verifiedIdentitySource: verifiedSource }],
  }, { projection: { jid: 1, name: 1, source: 1, verifiedAlias: 1, verifiedIdentitySource: 1, identityConflict: 1 } }).toArray();
  const link = (jid, alias) => {
    if (!links.has(jid)) links.set(jid, new Set());
    links.get(jid).add(alias);
  };
  const addRows = rows => {
    for (const row of rows) {
      const jid = row.jid, alias = row.verifiedAlias;
      if (row.name && row.source !== 'whatsapp-web') names.set(jid, row.name);
      if (row.verifiedIdentitySource !== verifiedSource || !person.test(jid || '') || !person.test(alias || '')) continue;
      if (person.exec(jid)[1] === person.exec(alias)[1]) continue;
      link(jid, alias);
      link(alias, jid);
      if (row.identityConflict !== true) verified.set(jid, alias);
    }
  };
  const requested = new Set(jids.filter(validChatJid));
  if (requested.size) addRows(await rowsFor([...requested]));
  // The counterpart may have a second claimant or be marked as conflicting.
  const counterparts = [...links.keys()].filter(jid => !requested.has(jid));
  if (counterparts.length) addRows(await rowsFor(counterparts));
  return jid => {
    const alias = verified.get(jid);
    const aliases = alias && verified.get(alias) === jid && links.get(jid)?.size === 1 && links.get(alias)?.size === 1
      ? [jid, alias] : [jid];
    const labels = aliases.map(id => names.get(id) || '');
    return { aliases, labels, name: labels.find(Boolean) || '' };
  };
}

module.exports = { validChatJid, parseSourceKey, contactDirectory };
