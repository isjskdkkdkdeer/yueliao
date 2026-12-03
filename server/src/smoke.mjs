// Smoke test: node server/src/smoke.mjs [baseUrl]
// Requires the server running (no keys set: demo translation expected).
// Talks to the POST /actions RPC contract, not the old REST routes.
// Prints PASS/FAIL per step and exits non-zero on failure.
const BASE = process.argv[2] || 'http://localhost:3001';
let failures = 0;
async function check(name, fn) {
  try { const r = await fn(); console.log(`PASS ${name}: ${r}`); }
  catch (e) { failures++; console.log(`FAIL ${name}: ${e.message}`); }
}
const j = async (p, o = {}) => {
  const r = await fetch(BASE + p, { headers: { 'Content-Type': 'application/json' }, ...o });
  const t = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(t)}`);
  return t;
};
// RPC call: { action, args, actionCallId } -> { data } or throws on { error }.
const call = async (action, args = {}) => {
  const t = await j('/actions', {
    method: 'POST',
    body: JSON.stringify({ action, args, actionCallId: crypto.randomUUID() }),
  });
  if (t.error !== undefined) throw new Error(`${action}: ${t.error}`);
  if (t.data === undefined) throw new Error(`${action}: no data in response`);
  return t.data;
};

await check('health', async () => (await j('/api/health')).ok ? 'ok' : 'not ok');

await check('list contacts (empty on fresh DB)', async () => {
  const d = await call('listContacts');
  if (!Array.isArray(d.contacts)) throw new Error('contacts is not an array');
  if (d.contacts.length !== 0) throw new Error(`expected 0, got ${d.contacts.length}`);
  return '0 contacts';
});

let cid, convId;
await check('create contact', async () => {
  const d = await call('addContact', { name: 'Smoke Test', phone: '+86 138 0000 0000', note: 'smoke test' });
  cid = d.id;
  if (typeof cid !== 'number') throw new Error('no numeric id');
  return `id=${cid}`;
});

await check('get or create conversation', async () => {
  const d = await call('getOrCreateConversation', { contact_id: cid });
  convId = d.id;
  return `conversation id=${convId}`;
});

await check('send message (demo translation expected without key)', async () => {
  const d = await call('sendMessage', { conversation_id: convId, sender: 'me', text: '你好' });
  const tr = d.message?.translation;
  if (!tr) throw new Error('empty translation');
  return `translation=${tr}`;
});

await check('list messages', async () => {
  const d = await call('listMessages', { conversation_id: convId });
  if (d.messages.length !== 1) throw new Error(`expected 1, got ${d.messages.length}`);
  if (d.messages[0].original !== '你好') throw new Error('original mismatch');
  return `1 message, translation=${d.messages[0].translation}`;
});

await check('translate text', async () => {
  const d = await call('translateText', { text: '谢谢', from: 'zh', to: 'vi' });
  if (!d.translation) throw new Error('empty translation');
  return d.translation;
});

await check('list calls (empty)', async () => {
  const d = await call('listCalls');
  if (d.calls.length !== 0) throw new Error(`expected 0, got ${d.calls.length}`);
  return '0 calls';
});

await check('log a call', async () => {
  const d = await call('logCall', { contact_id: cid, contact_name: 'Smoke Test', kind: 'video', direction: 'out', duration_sec: 42 });
  return `call id=${d.id} duration=42s`;
});

await check('settings + profile ID (no credential fields)', async () => {
  const d = await call('getSettings');
  const s = d.settings;
  if (!/^VT\d{9}$/.test(s.account_id)) throw new Error('bad account_id ' + s.account_id);
  // No field may BE a credential: a key ending in _api_key / _api_secret,
  // or a string value shaped like a key. (livekit_api_secret_set is a
  // boolean presence flag, not a secret, so it is allowed — assert that.)
  if (typeof s.livekit_api_secret_set !== 'boolean') throw new Error('livekit_api_secret_set is not a boolean flag');
  for (const [k, v] of Object.entries(s)) {
    if (/(^|_)(api_key|api_secret|secret)$/.test(k)) throw new Error(`credential field present: ${k}`);
    if (typeof v === 'string' && /^(sk-|gsk_|rk-)/.test(v)) throw new Error(`key-like value in field: ${k}`);
  }
  return s.account_id;
});

await check('STT status (deepgram/groq unconfigured)', async () => {
  const d = await call('getSttStatus');
  if (d.deepgram_configured !== false) throw new Error('deepgram should be unconfigured');
  if (d.groq_configured !== false) throw new Error('groq should be unconfigured');
  return `active=${d.active_provider}`;
});

await check('service status (system TTS, no azure fields)', async () => {
  const d = await call('getServiceStatus');
  if (d.tts?.mode !== 'system') throw new Error(`tts.mode=${d.tts?.mode}`);
  const keys = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) { keys.push(k); walk(val); }
    } else if (typeof v === 'string' && v.toLowerCase().includes('azure')) {
      throw new Error(`azure value present: ${v}`);
    }
  };
  walk(d);
  if (keys.some((k) => k.toLowerCase().includes('azure'))) throw new Error('azure field present');
  return 'tts.mode=system, no azure fields';
});

await check('livekit status (unconfigured)', async () => {
  const d = await call('livekitStatus');
  if (d.configured !== false) throw new Error('livekit should be unconfigured');
  return 'configured=false';
});

await check('cleanup smoke contact', async () => {
  const d = await call('deleteContact', { id: cid });
  if (d.ok !== true) throw new Error('delete did not return ok');
  const after = await call('listContacts');
  if (after.contacts.length !== 0) throw new Error('contact still listed after delete');
  return 'deleted';
});

console.log(failures === 0 ? 'SMOKE: ALL PASS' : `SMOKE: ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
