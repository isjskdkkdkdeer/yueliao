// Isolated real SQLite/API regression; never points at an existing deployment.
// Run from the repo after npm run build: node server/src/friends.smoke.mjs
import assert from 'node:assert/strict';
import { randomInt, randomBytes, pbkdf2Sync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const folder = await mkdtemp(join(tmpdir(), 'yueliao-friends-regression-'));
const dbPath = join(folder, 'test.sqlite');
const port = randomInt(21000, 45000);
const origin = 'http://127.0.0.1:' + port;
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const proc = spawn(process.execPath, [join(root,'server/dist/host.js')], {
  cwd: root, stdio: ['ignore','pipe','pipe'],
  env: {PATH: process.env.PATH, HOME: folder, PORT: String(port), DB_PATH: dbPath,
    YUELIAO_FRIENDS_ENABLED: '1', YUELIAO_FRIENDS_INSECURE_LOCAL: '1'},
});
let startup = '';
proc.stderr.on('data', b => { startup += b.toString(); });
const testPassword = 'Local-only-test-97';
const headersOf = (session, from = origin) => ({ 'content-type':'application/json',origin:from,...session?{cookie:session}:{}});
const call = async (route, {session, body, from} = {}) => {
  const r = await fetch(origin + '/api/friends' + route, {headers:headersOf(session,from),...body===undefined?{}:{method:'POST',body:JSON.stringify(body)}});
  return { code:r.status, value:await r.json(), rawCookie:r.headers.get('set-cookie') };
};
const ok = async (expect, result) => {
  const value = await result; assert.equal(value.code, expect, JSON.stringify(value.value)); return value;
};
const credentials = (email, password=testPassword) => ({email,password});
const digest = (password) => {
  const salt=randomBytes(16).toString('hex');
  return 'pbkdf2:100000:'+salt+':'+pbkdf2Sync(password,salt,100000,32,'sha256').toString('hex');
};
const one = 'friend-one@example.invalid', two = 'friend-two@example.invalid', three = 'friend-three@example.invalid';
let conn;
try {
  for(let i=0;i<80;i++){
    if(await fetch(origin+'/api/health').then(r=>r.ok).catch(()=>false))break;
    if(proc.exitCode!==null) throw Error(startup);
    await new Promise(r=>setTimeout(r,120));
  }
  assert.equal((await fetch(origin+'/api/health')).status,200);
  conn=createClient({url:'file:'+dbPath});
  for(const email of [one,two,three])await conn.execute({sql:'INSERT INTO accounts(email,password_hash,created_at) VALUES (?,?,?)',args:[email,digest(testPassword),Date.now()]});
  await ok(401,call(""));
  await ok(403,call("/session",{body:credentials(one),from:'https://not-yueliao.example'}));
  await ok(401,call("/session",{body:credentials(one, 'wrong')}));
  const sign = async (email) => {
    const p = await ok(200,call('/session',{body:credentials(email)}));
    assert.match(p.rawCookie, /HttpOnly/i);
    assert.match(p.rawCookie, /SameSite=Strict/i);
    return {session:p.rawCookie.split(';')[0],publicId:p.value.myId};
  };
  const A=await sign(one), B=await sign(two), C=await sign(three);
  assert.equal(new Set([A.publicId,B.publicId,C.publicId]).size,3);
  const get = async (A) => (await ok(200,call("",A))).value.relationships;
  assert.deepEqual(await get(A),[]);
  await ok(400,call("/requests",{...A,body:{publicId:A.publicId}}));
  const unknown = ["VT100000001", "VT100000002", "VT100000003", "VT100000004"].find(id => ![A.publicId,B.publicId,C.publicId].includes(id));
  await ok(404,call("/requests",{...A,body:{publicId:unknown}}));
  await ok(201,call("/requests",{...A,body:{publicId:B.publicId}}));
  await ok(409,call("/requests",{...A,body:{publicId:B.publicId}}));
  assert.deepEqual(await get(C),[]);
  let [row] = await get(B);
  assert.equal(row.publicId,A.publicId);
  assert.equal(row.status,'pending');
  assert.equal(row.direction,'received');
  assert.deepEqual(Object.keys(row).sort(),['direction','publicId','requestId','status']);
  await ok(404,call('/requests/'+row.requestId,{...C,body:{decision:'accept'}}));
  await ok(404,call('/requests/'+row.requestId,{...A,body:{decision:'accept'}}));
  await ok(200,call('/requests/'+row.requestId,{...B,body:{decision:'accept'}}));
  assert.equal((await get(A))[0].status,'accepted');
  assert.equal((await get(B))[0].status,'accepted');
  await ok(201,call("/requests",{...C,body:{publicId:B.publicId}}));
  row=(await get(B)).find(x=>x.publicId===C.publicId);
  await ok(200,call('/requests/'+row.requestId,{...B,body:{decision:'decline'}}));
  assert.deepEqual(await get(C),[]);
  await ok(409,call("/requests",{...C,body:{publicId:B.publicId}}));
  await ok(200,call('/logout',{...C,body:{}}));
  await ok(401,call("",C));
  await conn.execute({sql:'UPDATE accounts SET password_hash=? WHERE email=?',args:[digest('Changed-password-55'),two]});
  await ok(401,call("",B));
  const logOut=await fetch(origin+'/actions',{method:'POST',headers:headersOf(A.session),body:JSON.stringify({action:'updateSettings',args:{logged_out:true},actionCallId:'friend-logout-regression'})});
  assert.equal(logOut.status,200);
  await ok(401,call("",A));
  console.log('PASS verified friends: separate accounts, request and recipient consent, no self-accept or outsider access, duplicates and decline cooldown, wrong-origin block, logout and password change revocation.');
} finally {
  conn?.close();
  if(proc.exitCode===null) {
    const closed=new Promise(r=>proc.once('exit',r));proc.kill();await closed;
  }
  await rm(folder,{recursive:true,force:true});
}
