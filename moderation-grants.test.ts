import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import {parseQqBotConfig,type QqBotMessage} from "./protocol.ts";
import type {QqBotModerationAction,QqBotModerationPolicy,QqBotModerationGrant} from "./moderation-grants.ts";
async function fixture(scene:"group"|"guild"="group",guildMode:"public"|"private"="public"){
 const scopeOperations=scene==="group"?["group.bot-state","group.member","group.mute-members","group.remove-members","group.mute-status","group.join-requests","group.approve-join"] as const:["guild.self","guild.member","guild.mute-member","guild.remove-member"] as const;
 const config={instance:"moderation",appId:"123",appSecret:"synthetic-moderation",transport:"webhook" as const,guild:guildMode,scopeOperations,moderationRecall:true};
 const calls:{path:string;method:string;body:unknown}[]=[],roles={issuer:"admin",bot:"admin",target:"member"},control={unknown:false,muted:true,request:true,approved:false,wrongRequest:false,recallCode:undefined as number|undefined,recallStatus:200};let message:QqBotMessage|undefined;
 const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
  const path=new URL(String(input)).pathname;if(path.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});
  const method=String(init?.method);calls.push({path,method,body:init?.body?JSON.parse(String(init.body)):undefined});
  if(method!=="GET"){if(control.unknown)throw Error("synthetic uncertain write");if(path.includes("/messages/"))return Response.json(control.recallCode===undefined?{}:{err_code:control.recallCode},{status:control.recallStatus});return scene==="guild"?new Response(null,{status:204}):Response.json(path.endsWith("batch_remove_members")?{remove_members_result:"success",fail_openids:[]}:{});}
  if(path.endsWith("/restrict_chat_setting"))return Response.json({global_rule:{mode:"none"},members:control.muted?[{member_openid:"subject",mute_expire_at:new Date(Date.now()+60000).toISOString()}]:[]});
  if(path.endsWith("/join_request_list"))return Response.json({list:control.request?[{member_openid:"subject",username:"name",join_request_id:control.wrongRequest?"other":"real-request",...(control.approved&&{auto_approved:{strategy_id:"already"}})}]:[],next_cursor:""});
  if(path==="/users/@me")return Response.json({id:"bot",bot:true});
  if(path.endsWith("/bot_state"))return Response.json({member_openid:"bot",member_role:roles.bot,allow_proactive_msg:false});
  const id=path.split("/").at(-1)!,role=id==="issuer"?roles.issuer:id==="bot"?roles.bot:roles.target;
  return Response.json(scene==="group"?{member_openid:id,member_role:role}:{user:{id},roles:role==="admin"?["2"]:role==="channel-admin"?["5"]:["1"]});
 })as typeof fetch;
 const gateway=createQqBotGateway(config,{request}),stop=new AbortController(),run=gateway.start(async m=>{message=m;},stop.signal);
 const ts=String(Math.floor(Date.now()/1000)),fields=scene==="group"?{group_openid:"group",author:{member_openid:"issuer"}}:{guild_id:"guild",channel_id:"channel",author:{id:"issuer"}},raw=JSON.stringify({op:0,t:scene==="group"?"GROUP_AT_MESSAGE_CREATE":guildMode==="private"?"MESSAGE_CREATE":"AT_MESSAGE_CREATE",d:{id:"operator-confirm",timestamp:new Date().toISOString(),content:"confirm policy",...fields}});
 await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));await Bun.sleep(1);
 async function emit(actor="subject",id="screened",timestamp=new Date().toISOString()){
  const fields=scene==="group"?{group_openid:"group",author:{member_openid:actor}}:{guild_id:"guild",channel_id:"channel",author:{id:actor}},ts=String(Math.floor(Date.now()/1000));
  const raw=JSON.stringify({op:0,t:scene==="group"?"GROUP_AT_MESSAGE_CREATE":guildMode==="private"?"MESSAGE_CREATE":"AT_MESSAGE_CREATE",d:{id,timestamp,content:"actual reviewed message",...fields}});
  await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));await Bun.sleep(1);return {...message!,replyTo:id};
 }
 return {config,gateway,stop,calls,roles,control,request,emit,route:{...message!,replyTo:"operator-confirm"},close:async()=>{stop.abort();await run;}};
}
const actions:readonly QqBotModerationAction[]=[{type:"mute",seconds:60},{type:"remove"}];
const issue=async(f:Awaited<ReturnType<typeof fixture>>)=>f.gateway.issueModerationPolicy(f.route,{actions,authority:"current-realm-owner-actor-revision",expiresAt:Date.now()+86400_000},f.stop.signal);
const options=(action:QqBotModerationAction={type:"mute",seconds:60})=>({subject:"subject",deadline:Date.now(),requestKey:"actual-host-claimed-event-key",action,authority:"current-realm-owner-actor-revision"});
test("two-stage explicit policy supports later actual subjects after restart without forging an operator trigger",async()=>{
 for(const scene of ["group","guild"]as const){
  const f=await fixture(scene);let policy:QqBotModerationPolicy;
  try{policy=(await issue(f))!;expect(policy).toBeDefined();expect(f.calls.every(c=>c.method==="GET")).toBe(true);expect(await f.gateway.issueModerationPolicy({...f.route,replyTo:"old-unknown"},{actions,authority:"a",expiresAt:Date.now()+1000},f.stop.signal)).toBeUndefined();}finally{await f.close();}
  const restart=createQqBotGateway(f.config,{request:f.request}),stop=new AbortController(),run=restart.start(async()=>{},stop.signal);
  try{
   const expected=options(),grant=await restart.deriveModerationGrant(JSON.parse(JSON.stringify(policy!)),expected,stop.signal);expect(grant).toBeDefined();expect(grant!.expiresAt-grant!.issuedAt).toBeLessThanOrEqual(5*60_000);
   const result=await restart.executeModerationGrant(grant!,expected,stop.signal);expect(result.status).toBe("ok");expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(1);
   const write=f.calls.at(-1)!;if(scene==="group"){expect(write.path).toBe("/v2/groups/group/restrict_chat_setting");expect((write.body as {members:{member_openid:string;op:string}[]}).members[0]).toMatchObject({member_openid:"subject",op:"add"});}else expect(write).toEqual({path:"/guilds/guild/members/subject/mute",method:"PATCH",body:{mute_seconds:"60"}});
   expect((await restart.executeModerationGrant(grant!,expected,stop.signal)).status).toBe("rejected");expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(1);
  }finally{stop.abort();await run;}
 }
});
test("policy/subject/action/deadline/authority tampering and future execution are denied before writes",async()=>{
 const f=await fixture();try{
  const policy=(await issue(f))!,expected=options(),grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!,writes=()=>f.calls.filter(c=>c.method!=="GET").length;
  for(const p of [{...policy,issuer:"other"},{...policy,conversation:{...policy.conversation,id:"other"}},{...policy,authority:"stale"},{...policy,actions:[{type:"remove"}]}])
   expect(await f.gateway.deriveModerationGrant(p as QqBotModerationPolicy,expected,f.stop.signal)).toBeUndefined();
  expect(await f.gateway.deriveModerationGrant(policy,{...expected,deadline:Date.now()+10000},f.stop.signal)).toBeUndefined();
  for(const changed of [{...expected,subject:"other"},{...expected,deadline:expected.deadline+1},{...expected,requestKey:"other"},{...expected,action:{type:"remove"}as const},{...expected,authority:"old"}])
   expect((await f.gateway.executeModerationGrant(grant,changed,f.stop.signal)).status).toBe("rejected");
  expect((await f.gateway.executeModerationGrant({...grant,subject:"other"},expected,f.stop.signal)).status).toBe("rejected");expect(writes()).toBe(0);
  expect(await f.gateway.issueModerationPolicy(f.route,{actions,authority:"a",expiresAt:Date.now()+32*86400_000},f.stop.signal)).toBeUndefined();
 }finally{await f.close();}
});
test("fresh issuer/Bot/target role checks protect administrators, bots and revoked policy actors",async()=>{
 for(const scene of ["group","guild"]as const){const f=await fixture(scene);try{
  const policy=(await issue(f))!;
  for(const who of ["issuer","bot","target"]as const){const expected={...options({type:"remove"}),requestKey:who},grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;expect(grant).toBeDefined();const old=f.roles[who];f.roles[who]=who==="target"?scene==="guild"?"channel-admin":"admin":"member";
   expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("rejected");f.roles[who]=old;
  }
  expect(await f.gateway.deriveModerationGrant(policy,{...options(),subject:"issuer"},f.stop.signal)).toBeUndefined();expect(await f.gateway.deriveModerationGrant(policy,{...options(),subject:"bot"},f.stop.signal)).toBeUndefined();expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(0);
 }finally{await f.close();}}
});
test("uncertain writes consume a policy request key, including a newly derived grant, and never automatically replay",async()=>{
 const f=await fixture();try{
  const policy=(await issue(f))!,expected=options({type:"remove"}),grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;f.control.unknown=true;
  expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("unknown");const again=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;
  expect((await f.gateway.executeModerationGrant(again,expected,f.stop.signal)).status).toBe("rejected");expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(1);
 }finally{await f.close();}
});
test("policy expiry and five-minute subject-grant expiry require real renewal rather than old-nonce refresh",async()=>{
 const f=await fixture();const originalNow=Date.now;try{
  const policy=(await issue(f))!,expected=options(),grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;
  Date.now=()=>grant.expiresAt+1;expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("rejected");
  Date.now=()=>policy.expiresAt+1;expect(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal)).toBeUndefined();expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(0);
 }finally{Date.now=originalNow;await f.close();}
});

test("unmute is a distinct bound action, checks actual current mute membership and sends only op del",async()=>{
 const f=await fixture();try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"unmute"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!;
  const expected={...options({type:"unmute"}),authority:"a"},grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;expect(grant).toBeDefined();
  f.control.muted=false;expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("rejected");expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(0);
  f.control.muted=true;expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("ok");expect(f.calls.at(-1)).toEqual({path:"/v2/groups/group/restrict_chat_setting",method:"POST",body:{members:[{op:"del",member_openid:"subject"}]}});
 }finally{await f.close();}
});
test("decline join signs exact request id and rechecks the actual listed request before one safe refusal",async()=>{
 const f=await fixture();try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"decline-join"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!;
  const expected={...options({type:"decline-join"}),authority:"a",requestId:"real-request"},grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;expect(grant).toBeDefined();
  expect((await f.gateway.executeModerationGrant(grant,{...expected,requestId:"other-request"},f.stop.signal)).status).toBe("rejected");
  f.control.approved=true;expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("rejected");f.control.approved=false;
  f.control.request=false;expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("rejected");f.control.request=true;
  expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("ok");expect(f.calls.at(-1)).toEqual({path:"/v2/groups/group/approval_join_request/subject",method:"POST",body:{op:"decline",join_request_id:"real-request"}});expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(1);
 }finally{await f.close();}
});
test("signed policy polling uses only its allowed source, current authority and actual native admin reads",async()=>{
 const f=await fixture();try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"unmute"},{type:"decline-join"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!;
  expect((await f.gateway.readModerationPolicy(policy,{type:"group.mute-status",authority:"a"},f.stop.signal)).status).toBe("ok");
  expect((await f.gateway.readModerationPolicy(policy,{type:"group.join-requests",authority:"a",limit:20},f.stop.signal)).status).toBe("ok");
  expect((await f.gateway.readModerationPolicy(policy,{type:"group.mute-status",authority:"stale"},f.stop.signal)).status).toBe("rejected");
  f.roles.issuer="member";expect((await f.gateway.readModerationPolicy(policy,{type:"group.mute-status",authority:"a"},f.stop.signal)).status).toBe("rejected");expect(f.calls.filter(c=>c.method!=="GET")).toHaveLength(0);
 }finally{await f.close();}
});

test("guild unmute maps explicit zero duration while join approval is never projected onto guilds",async()=>{
 const f=await fixture("guild");try{
  expect(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"decline-join"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal)).toBeUndefined();
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"unmute"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!,expected={...options({type:"unmute"}),authority:"a"},grant=(await f.gateway.deriveModerationGrant(policy,expected,f.stop.signal))!;
  expect((await f.gateway.executeModerationGrant(grant,expected,f.stop.signal)).status).toBe("ok");expect(f.calls.at(-1)).toEqual({path:"/guilds/guild/members/subject/mute",method:"PATCH",body:{mute_seconds:"0"}});
 }finally{await f.close();}
});

test("moderation recalls only a real current incoming message with signed policy while own-reply recall stays separate",async()=>{
 for(const scene of ["group","guild"]as const){const f=await fixture(scene,"private");try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"recall"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!,route=await f.emit();expect(policy).toBeDefined();
  expect(await f.gateway.recall(route,"screened",f.stop.signal)).not.toBe("confirmed");
  expect((await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal)).status).toBe("ok");
  expect(f.calls.filter(c=>c.method==="DELETE")).toEqual([{path:scene==="group"?"/v2/groups/group/messages/screened":"/channels/channel/messages/screened",method:"DELETE",body:undefined}]);
  expect((await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal)).status).toBe("ok");expect(f.calls.filter(c=>c.method==="DELETE")).toHaveLength(1);
  expect(await f.gateway.deriveModerationGrant(policy,{...options({type:"recall"}),authority:"a"},f.stop.signal)).toBeUndefined();
 }finally{await f.close();}}
});
test("moderation recall denies public guilds, old messages, forged scopes, changed policy and protected member roles",async()=>{
 const publicGuild=await fixture("guild");try{expect(await publicGuild.gateway.issueModerationPolicy(publicGuild.route,{actions:[{type:"recall"}],authority:"a",expiresAt:Date.now()+86400_000},publicGuild.stop.signal)).toBeUndefined();}finally{await publicGuild.close();}
 const f=await fixture();try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"recall"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!,route=await f.emit();
  expect((await f.gateway.recallModeratedMessage(policy,{...route,replyTo:"arbitrary-id"},{authority:"a"},f.stop.signal)).status).toBe("rejected");
  expect((await f.gateway.recallModeratedMessage(policy,{...route,conversation:{...route.conversation,id:"other"}},{authority:"a"},f.stop.signal)).status).toBe("rejected");
  expect((await f.gateway.recallModeratedMessage(policy,route,{authority:"stale"},f.stop.signal)).status).toBe("rejected");
  for(const role of ["admin","owner"]){f.roles.target=role;expect((await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal)).status).toBe("rejected");}
  f.roles.target="member";
  for(const who of ["issuer","bot"]as const){const oldRole=f.roles[who];f.roles[who]="member";expect((await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal)).status).toBe("rejected");f.roles[who]=oldRole;}
  const old=await f.emit("subject","old",new Date(Date.now()-121000).toISOString());expect((await f.gateway.recallModeratedMessage(policy,old,{authority:"a"},f.stop.signal)).status).toBe("rejected");expect(f.calls.filter(c=>c.method==="DELETE")).toHaveLength(0);
 }finally{await f.close();}
});
test("uncertain or provider-rejected incoming recall attempts are never automatically repeated",async()=>{
 for(const variant of ["network","expired","pending"]as const){const f=await fixture();try{
  const policy=(await f.gateway.issueModerationPolicy(f.route,{actions:[{type:"recall"}],authority:"a",expiresAt:Date.now()+86400_000},f.stop.signal))!,route=await f.emit();
  if(variant==="network")f.control.unknown=true;if(variant==="expired")f.control.recallCode=40064004;if(variant==="pending")f.control.recallStatus=202;
  const first=await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal);expect(first.status).toBe(variant==="expired"?"rejected":"unknown");
  expect(await f.gateway.recallModeratedMessage(policy,route,{authority:"a"},f.stop.signal)).toEqual(first);expect(f.calls.filter(c=>c.method==="DELETE")).toHaveLength(1);
 }finally{await f.close();}}
});

test("administrator message recall is explicitly disabled by default and validates its boolean gate",async()=>{
 const config={instance:"off",appId:"123",appSecret:"synthetic-off",transport:"webhook" as const};
 expect(parseQqBotConfig(config).moderationRecall).toBeUndefined();expect(()=>parseQqBotConfig({...config,moderationRecall:"true"})).toThrow();
 const gateway=createQqBotGateway(config,{request:(async()=>{throw Error("must not call");})as unknown as typeof fetch}),stop=new AbortController(),run=gateway.start(async()=>{},stop.signal);
 try{expect((await gateway.recallModeratedMessage({}as QqBotModerationPolicy,{}as never,{authority:"a"},stop.signal)).status).toBe("unsupported");}finally{stop.abort();await run;}
});
