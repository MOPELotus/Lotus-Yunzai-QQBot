import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import type {QqBotMessage} from "./protocol.ts";
import type {QqBotGuildMuteGrant} from "./guild-mute-grants.ts";
const config={instance:"schedule",appId:"123",appSecret:"synthetic-mute-grants",transport:"webhook" as const,guild:"public" as const,
 scopeOperations:["guild.self","guild.member","guild.mute-all"] as const,proactive:["guild"] as const};
async function fixture(options:{operator?:string[];bot?:string[];unknownWrite?:boolean;cancelBeforeWrite?:boolean;enabled?:boolean}={}){
 const calls:{method:string;path:string;body:unknown}[]=[],stop=new AbortController();let message:QqBotMessage|undefined;
 const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
  const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});
  calls.push({method:String(init?.method),path:url.pathname,body:init?.body?JSON.parse(String(init.body)):undefined});
  if(url.pathname==="/users/@me")return Response.json({id:"bot",bot:true});
  if(url.pathname.endsWith("/members/operator"))return Response.json({user:{id:"operator"},roles:options.operator??["2"]});
  if(url.pathname.endsWith("/members/bot")){if(options.cancelBeforeWrite)stop.abort();return Response.json({user:{id:"bot"},roles:options.bot??["4"]});}
  if(options.unknownWrite)throw Error("synthetic write uncertainty");return new Response(null,{status:204});
 }) as typeof fetch;
 const activeConfig={...config,...(options.enabled===false&&{scopeOperations:[]})};const gateway=createQqBotGateway(activeConfig,{request});const run=gateway.start(async m=>{message=m;},stop.signal);
 const raw=JSON.stringify({op:0,t:"AT_MESSAGE_CREATE",d:{id:"confirm",timestamp:new Date().toISOString(),content:"confirm schedule",guild_id:"guild",channel_id:"channel",author:{id:"operator"}}}),ts=String(Math.floor(Date.now()/1000));
 await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));await Bun.sleep(1);
 return {gateway,calls,stop,request,config:activeConfig,route:{...message!,replyTo:"confirm"},close:async()=>{stop.abort();await run;}};
}
test("dedicated guild grant reads both native administrators, binds fixed action, and executes after restart without old triggers",async()=>{
 const f=await fixture();let grant:QqBotGuildMuteGrant;
 try{
  expect(await f.gateway.issueGuildMuteGrant({...f.route,replyTo:"not-observed"},{seconds:86400,authority:"authority-revision"},f.stop.signal)).toBeUndefined();
  grant=(await f.gateway.issueGuildMuteGrant(f.route,{seconds:86400,authority:"authority-revision"},f.stop.signal))!;expect(grant).toBeDefined();expect(grant.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  expect(f.calls.map(c=>c.path)).toEqual(["/users/@me","/guilds/guild/members/operator","/guilds/guild/members/bot"]);expect(f.calls.every(c=>c.method==="GET")).toBe(true);
 }finally{await f.close();}
 const restart=createQqBotGateway(f.config,{request:f.request}),stop=new AbortController(),run=restart.start(async()=>{},stop.signal);
 try{
  const saved=JSON.parse(JSON.stringify(grant!));expect(await restart.executeGuildMuteGrant(saved,{seconds:86400,authority:"authority-revision"},stop.signal)).toEqual({status:"ok",data:null});
  expect(f.calls.at(-1)).toEqual({method:"PATCH",path:"/guilds/guild/mute",body:{mute_seconds:"86400"}});expect(f.calls.filter(c=>c.method==="PATCH")).toHaveLength(1);
 }finally{stop.abort();await run;}
});
test("signed schedule grant cannot change realm, actor, target, revision, operation or borrow read-only notification proof",async()=>{
 const f=await fixture();try{
  const options={seconds:0 as const,authority:"bound-authority"},grant=(await f.gateway.issueGuildMuteGrant(f.route,options,f.stop.signal))!,start=f.calls.length;
  for(const bad of [{...grant,actor:"other"},{...grant,scope:{...grant.scope,instance:"other"}},{...grant,conversation:{...grant.conversation,parentId:"other"}},
   {...grant,seconds:86400},{...grant,authority:"old"},{...grant,token:"x".repeat(43)},{...grant,type:"guild.remove-member"}])
   expect((await f.gateway.executeGuildMuteGrant(bad as QqBotGuildMuteGrant,options,f.stop.signal)).status).toBe("rejected");
  expect((await f.gateway.executeGuildMuteGrant(grant,{...options,seconds:86400},f.stop.signal)).status).toBe("rejected");
  expect((await f.gateway.executeGuildMuteGrant(grant,{...options,authority:"changed-current-policy"},f.stop.signal)).status).toBe("rejected");
  const target=f.gateway.createProactiveTarget(f.route)!;expect((await f.gateway.executeGuildMuteGrant({...grant,token:target.token},options,f.stop.signal)).status).toBe("rejected");expect(f.calls).toHaveLength(start);
 }finally{await f.close();}
});
test("operator or bot native role loss, config disable, and cancellation never produce a management write",async()=>{
 const issuer=await fixture();let grant:QqBotGuildMuteGrant;try{grant=(await issuer.gateway.issueGuildMuteGrant(issuer.route,{seconds:86400,authority:"authority"},issuer.stop.signal))!;}finally{await issuer.close();}
 for(const options of [{operator:["1"]},{bot:["5"]},{enabled:false},{cancelBeforeWrite:true}]){
  const f=await fixture(options);try{
   expect((await f.gateway.executeGuildMuteGrant(grant!,{seconds:86400,authority:"authority"},f.stop.signal)).status).not.toBe("ok");expect(f.calls.every(c=>c.method==="GET")).toBe(true);
  }finally{await f.close();}
 }
});
test("uncertain guild scheduled write remains unknown and is not automatically repeated",async()=>{
 const f=await fixture({unknownWrite:true});try{
  const options={seconds:86400 as const,authority:"authority"},grant=(await f.gateway.issueGuildMuteGrant(f.route,options,f.stop.signal))!;
  expect((await f.gateway.executeGuildMuteGrant(grant,options,f.stop.signal)).status).toBe("unknown");expect(f.calls.filter(c=>c.method==="PATCH")).toHaveLength(1);
 }finally{await f.close();}
});
