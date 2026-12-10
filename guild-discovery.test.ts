import {expect,test} from "bun:test";
import {readJoinedGuilds} from "./guild-discovery.ts";
import {parseQqBotConfig} from "./protocol.ts";
const signal=()=>new AbortController().signal;
test("joined guild discovery reads through short pages to empty, encodes cursor, and strips identity metadata",async()=>{
 const paths:string[]=[],pages=[[{id:"g/one",name:"one",owner_id:"secret",permissions:"7"}],[{id:"two",name:"two"}],[]];
 const r=await readJoinedGuilds(async path=>{paths.push(path);return {status:200,body:{guilds:pages.shift()}};},signal());
 expect(r).toEqual({status:"complete",guilds:[{id:"g/one",name:"one"},{id:"two",name:"two"}],pages:3});
 expect(paths).toEqual(["/users/@me/guilds?limit=100","/users/@me/guilds?limit=100&after=g%2Fone","/users/@me/guilds?limit=100&after=two"]);expect(JSON.stringify(r)).not.toContain("secret");
});
test("joined guild discovery retains verified prefix on refusal, bad page, repeated cursor and cancellation",async()=>{
 for(const failure of ["refusal","protocol","loop","network","cancelled"]){
  const stop=new AbortController();let count=0;
  const r=await readJoinedGuilds(async()=>{
   count++;if(count===1)return {status:200,body:[{id:"first"}]};
   if(failure==="network")throw Error("synthetic network");
   if(failure==="cancelled")stop.abort();
   return failure==="refusal"?{status:403,body:{code:11253}}:failure==="protocol"?{status:200,body:[{name:"missing id"}]}:{status:200,body:[{id:"first"}]};
  },stop.signal);
  expect(r.status).toBe("partial");expect(r.guilds).toEqual([{id:"first"}]);expect(count).toBe(2);
 }
 const stop=new AbortController();stop.abort();let calls=0;expect((await readJoinedGuilds(async()=>{calls++;return {status:200,body:[]};},stop.signal)).status).toBe("rejected");expect(calls).toBe(0);
});
test("joined guild discovery has a truthful bound and explicit validated configuration",async()=>{
 let count=0;const r=await readJoinedGuilds(async()=>({status:200,body:[{id:String(++count)}]}),signal());expect(r.status).toBe("partial");expect(r.failure?.reason).toBe("limit");expect(r.pages).toBe(100);expect(r.guilds).toHaveLength(100);
 const config={instance:"discovery",appId:"123",appSecret:"synthetic",guild:"public"};expect(parseQqBotConfig({...config,guildDiscovery:true}).guildDiscovery).toBe(true);expect(parseQqBotConfig(config).guildDiscovery).toBeUndefined();expect(()=>parseQqBotConfig({...config,guildDiscovery:"true"})).toThrow();
});

test("gateway discovery requires explicit gate and current observed guild origin",async()=>{
 const {sign}=await import("node:crypto"),{createQqBotGateway}=await import("./host.ts"),{webhookKeys}=await import("./webhook.ts");
 for(const enabled of [false,true]){
  const config={instance:"discovery",appId:"123",appSecret:"synthetic-discovery",transport:"webhook" as const,guild:"public" as const,guildDiscovery:enabled};
  let message:import("./protocol.ts").QqBotMessage|undefined,calls=0;
  const request=(async(input:URL|RequestInfo)=>new URL(String(input)).pathname.includes("getAppAccessToken")?Response.json({access_token:"synthetic",expires_in:7200}):(calls++,Response.json([]))) as typeof fetch;
  const gateway=createQqBotGateway(config,{request}),stop=new AbortController(),run=gateway.start(async m=>{message=m;},stop.signal);
  try{
   const d={id:"command",timestamp:new Date().toISOString(),guild_id:"guild",channel_id:"channel",author:{id:"actor"},content:"list"},ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:"AT_MESSAGE_CREATE",d});
   await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));await Bun.sleep(1);
   const route={...message!,replyTo:"command"};
   expect((await gateway.listJoinedGuilds({...route,replyTo:"forged"},stop.signal)).status).toBe(enabled?"rejected":"unsupported");expect(calls).toBe(0);
   expect((await gateway.listJoinedGuilds(route,stop.signal)).status).toBe(enabled?"complete":"unsupported");expect(calls).toBe(enabled?1:0);
  }finally{stop.abort();await run;}
 }
});
