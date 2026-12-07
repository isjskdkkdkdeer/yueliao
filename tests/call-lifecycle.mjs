import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Actions } from "../server/dist/actions.js";
import { openDb } from "../server/dist/db.js";
import { migrate } from "../server/node_modules/drizzle-orm/libsql/migrator.js";
import * as schema from "../server/dist/schema.js";

test("recipient-scoped voice/video lifecycle and caption synchronization on a disposable database", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yueliao-call-regression-"));
  try {
    const db = await openDb(join(dir, "test.sqlite"));
    await migrate(db, { migrationsFolder: new URL("../drizzle/", import.meta.url).pathname });
    const [a,b,c] = await db.insert(schema.accounts).values([
      { yueliaoId:"123456781", profileName:"测试 A" },
      { yueliaoId:"123456782", profileName:"测试 B" },
      { yueliaoId:"123456783", profileName:"测试 C" },
    ]).returning();
    const tokens = new Map();
    for(const account of [a,b,c]) {
      const raw = randomBytes(32).toString("hex");
      tokens.set(account.id, raw);
      await db.insert(schema.accountSessions).values({
        tokenHash: createHash("sha256").update("yl-session:" + raw).digest("hex"),
        accountId: account.id,
      });
    }
    const [aToB,bToA] = await db.insert(schema.contacts).values([
      { ownerAccountId:a.id, yueliaoId:b.yueliaoId, name:"A 保存的 B" },
      { ownerAccountId:b.id, yueliaoId:a.yueliaoId, name:"B 保存的 A" },
    ]).returning();
    // No outgoing network calls: sign test tokens using a disposable fixture.
    const run = async (actor,action,args={}, configured=true) => {
      const token = tokens.get(actor?.id);
      const def=Actions[action];
      const ctx={sessionToken: token, db:()=>db, invalidateQueries:()=>{}, executePrivileged:async () =>
        configured ? {ws_url:"wss://calls.example.test",api_key:"fixture",api_secret:"fixture-local-test-secret-never-used-in-production"} : {ws_url:"",api_key:"",api_secret:""}
      };
      return def.response.parse(await def.handler(ctx, def.request.parse({...args,session_token:token})));
    };
    await assert.rejects(run(a,"signalCall",{ contact_id:aToB.id, contact_name:"B",kind:"voice" },false),/通话服务未就绪/);
    assert.equal((await run(b,"pollIncomingCall")).call,null);
    const {id} = await run(a,"signalCall",{ contact_id:aToB.id, contact_name:"B",kind:"voice" });
    assert.equal((await run(a,"pollIncomingCall")).call,null);
    assert.equal((await run(c,"pollIncomingCall")).call,null);
    assert.equal((await run(null,"pollIncomingCall")).call,null);
    const call=(await run(b,"pollIncomingCall")).call;
    assert.equal(call.id,id);
    assert.equal(call.contact_id,bToA.id);
    assert.equal(call.contact_name,"B 保存的 A");
    await assert.rejects(run(a,"livekitToken",{signal_id:id}),/当前通话不可用/);
    const key=randomUUID();
    assert.equal((await run(b,"respondCall",{id,response:"accepted",answer_key:key})).ok,true);
    assert.equal((await run(b,"respondCall",{id,response:"accepted",answer_key:key})).ok,true);
    assert.equal((await run(a,"getSignal",{id})).status,"accepted");
    const caller=await run(a,"livekitToken",{signal_id:id});
    const callee=await run(b,"livekitToken",{signal_id:id});
    assert.equal(caller.room_name,callee.room_name);
    assert.notEqual(caller.identity,callee.identity);
    const grants=JSON.parse(Buffer.from(caller.token.split(".")[1],"base64url").toString());
    assert.equal(grants.video.room,caller.room_name);
    assert.ok(grants.exp - grants.nbf <= 300);
    assert.equal((await run(a,"markCallReady",{id})).status,"accepted");
    assert.equal((await run(b,"markCallReady",{id})).status,"active");
    assert.equal((await run(a,"getSignal",{id})).status,"active");
    const p={room:caller.room_name,uid:"caption-test-one",who:"me",original:"你好",translation:"Xin chào",from:"zh",at_sec:2};
    const first=await run(a,"appendCallCaption",p);
    const initial=(await run(b,"listCallCaptions",{room:p.room})).captions[0];
    assert.equal(initial.who,"them");
    assert.equal(initial.revision,1);
    assert.equal((await run(a,"listCallCaptions",{room:p.room})).captions[0].who,"me");
    const revised=await run(a,"appendCallCaption",{...p,revision:2,translation:"Chào bạn"});
    assert.ok(revised.seq > first.seq);
    assert.equal((await run(a,"appendCallCaption",p)).seq,revised.seq);
    const correction=(await run(b,"listCallCaptions",{room:p.room,after_seq:first.seq})).captions[0];
    assert.equal(correction.revision,2);
    assert.equal(correction.translation,"Chào bạn");
    await run(b,"cancelSignal",{id});
    assert.equal((await run(a,"getSignal",{id})).status,"ended");
    assert.equal((await run(b,"getSignal",{id})).status,"ended");
    assert.equal((await run(a,"cancelSignal",{id})).ok,true);
    assert.equal((await run(b,"listCallCaptions",{room:p.room})).captions.length,1);
    const video=await run(b,"signalCall",{ contact_id:bToA.id, contact_name:"A",kind:"video" });
    await run(a,"respondCall",{id:video.id,response:"accepted",answer_key:randomUUID()});
    assert.notEqual((await run(a,"livekitToken",{signal_id:video.id})).room_name,caller.room_name);
    await run(b,"cancelSignal",{id:video.id});
    assert.equal((await run(a,"getSignal",{id:video.id})).status,"ended");
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
