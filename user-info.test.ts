import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {QqBotApi} from "./api.ts";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import {parseQqBotConfig,type QqBotMessage} from "./protocol.ts";
const config={instance:"profile",appId:"123",appSecret:"synthetic-user-info",transport:"webhook" as const,guild:"public" as const,userInfo:true};
test("official C2C user info projects avatar/name without union or active-delivery preference",async()=>{
 const calls:string[]=[];const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
  const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});calls.push(url.pathname);expect(init?.method).toBe("GET");return Response.json({username:"name",avatar:"https://thirdqq.qlogo.cn/bqqthird?key=synthetic",union_openid:"private-identifier",allow_proactive_msg:true});
 })as typeof fetch;
 const result=await new QqBotApi(config,request).readActorProfile("c2c/openid",new AbortController().signal);
 expect(result).toEqual({status:"ok",actorProfile:{username:"name",avatar:"https://thirdqq.qlogo.cn/bqqthird?key=synthetic"}});expect(calls).toEqual(["/v2/users/c2c%2Fopenid/info"]);expect(JSON.stringify(result)).not.toContain("private-identifier");expect(JSON.stringify(result)).not.toContain("allow_proactive_msg");
});
test("userinfo distinguishes no friendship, throttling, network, malformed responses and cancellation",async()=>{
 for(const variant of ["not-friend","rate","network","protocol","cancel"] as const){
  const stop=new AbortController(),request=(async(input:URL|RequestInfo)=>{
   if(new URL(String(input)).pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});
   if(variant==="network")throw Error("synthetic unavailable");if(variant==="cancel")stop.abort();
   return variant==="not-friend"?Response.json({err_code:40184001},{status:403}):variant==="rate"?Response.json({},{status:429}):Response.json({union_openid:"not-public"});
  })as typeof fetch;
  const r=await new QqBotApi(config,request).readActorProfile("u",stop.signal);
  expect(r.status).toBe(["network","protocol"].includes(variant)?"unknown":"rejected");if(r.status!=="ok"){
   expect(r.failure?.reason).toBe(variant==="rate"?"rate-limit":variant==="cancel"?"cancelled":variant);if(variant==="not-friend")expect(r.code).toBe(40184001);
  }
 }
});
test("gateway userinfo is disabled by default and never crosses C2C/group/guild ID domains",async()=>{
 for(const [scene,enabled] of [["c2c",true],["group",true],["guild",true],["c2c",false]]as const){
  let message:QqBotMessage|undefined,calls=0;const request=(async(input:URL|RequestInfo)=>new URL(String(input)).pathname.includes("getAppAccessToken")?Response.json({access_token:"synthetic",expires_in:7200}):(calls++,Response.json({username:"actual"})))as typeof fetch;
  const c={...config,userInfo:enabled},g=createQqBotGateway(c,{request}),stop=new AbortController(),run=g.start(async m=>{message=m;},stop.signal);
  try{
   const fields=scene==="c2c"?{author:{user_openid:"same-string"}}:scene==="group"?{group_openid:"group",author:{member_openid:"same-string"}}:{guild_id:"guild",channel_id:"channel",author:{id:"same-string"}};
   const raw=JSON.stringify({op:0,t:scene==="c2c"?"C2C_MESSAGE_CREATE":scene==="group"?"GROUP_AT_MESSAGE_CREATE":"AT_MESSAGE_CREATE",d:{id:"trigger",timestamp:new Date().toISOString(),content:"avatar",...fields}}),ts=String(Math.floor(Date.now()/1000));
   await g.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":c.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(c.appSecret).privateKey).toString("hex")}}));await Bun.sleep(1);
   const route={...message!,replyTo:"trigger"};expect((await g.readActorProfile(route,"other",stop.signal)).status).toBe(enabled?"rejected":"unsupported");expect(calls).toBe(0);
   const r=await g.readActorProfile(route,"same-string",stop.signal);expect(r.status).toBe(!enabled?"unsupported":scene==="c2c"?"ok":"rejected");expect(calls).toBe(scene==="c2c"&&enabled?1:0);
  }finally{stop.abort();await run;}
 }
 expect(()=>parseQqBotConfig({...config,userInfo:"true"})).toThrow();
});
