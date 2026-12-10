import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway} from "./host.ts";
import {QqBotApi} from "./api.ts";
import {parseQqBotMessage,type QqBotMessage} from "./protocol.ts";
import {webhookKeys} from "./webhook.ts";
const config={instance:"quotes",appId:"123",appSecret:"synthetic-quotes",transport:"webhook" as const,guild:"public" as const};
const raw=(id="quoted")=>({id,channel_id:"c",guild_id:"g",timestamp:new Date().toISOString(),content:"quote",author:{id:"u",username:"name",avatar:"https://q.qlogo.cn/avatar.png",bot:true},attachments:[{url:"https://gchat.qpic.cn/a.png",content_type:"image/png",filename:"a.png"}]});
test("actor profile retains only provider fields and bot filtering differs only for explicit quoted reads",()=>{
 const body=raw();expect(parseQqBotMessage("AT_MESSAGE_CREATE",body,config)).toBeUndefined();
 expect(parseQqBotMessage("AT_MESSAGE_CREATE",body,config,{allowBot:true})?.actorProfile).toEqual({avatar:"https://q.qlogo.cn/avatar.png",username:"name",bot:true});
 for(const avatar of ["file:///etc/passwd","http://q.qlogo.cn/avatar","https://u:p@q.qlogo.cn/avatar","https://q.qlogo.cn/avatar#hash"])
  expect(parseQqBotMessage("AT_MESSAGE_CREATE",{...body,author:{...body.author,bot:false,avatar}},config)?.actorProfile?.avatar).toBeUndefined();
 for(const [type,fields]of [["C2C_MESSAGE_CREATE",{user_openid:"u"}],["GROUP_AT_MESSAGE_CREATE",{member_openid:"u"}]] as const)
  expect(parseQqBotMessage(type,{id:"m",timestamp:new Date().toISOString(),content:"profile",group_openid:"group",author:{...fields,avatar:"https://q.qlogo.cn/a.png"}},config)?.actorProfile?.avatar).toBe("https://q.qlogo.cn/a.png");
});
test("GET quoted guild messages validates exact id/channel/guild and preserves a bot author's attachment",async()=>{
 for(const variant of ["valid","wrapper","id","channel","guild","failure","network"]){
  const calls:string[]=[];const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
   const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});
   calls.push(url.pathname);expect(init?.method).toBe("GET");
   if(variant==="network")throw Error("synthetic disconnect");
   if(variant==="failure")return Response.json({code:11253},{status:403});
   const body={...raw(),...(variant==="id"&&{id:"different"}),...(variant==="channel"&&{channel_id:"other"}),...(variant==="guild"&&{guild_id:"other"})};return Response.json(variant==="wrapper"?{message:body}:body);
  }) as typeof fetch;
  const api=new QqBotApi(config,request),signal=new AbortController().signal,result=await api.readMessage({kind:"channel",transportKind:"guild",id:"c",parentId:"g"},"quoted",signal);
  expect(result.status).toBe(["valid","wrapper"].includes(variant)?"ok":variant==="failure"?"rejected":"unknown");expect(calls).toEqual(["/channels/c/messages/quoted"]);
  if(result.status==="ok"){expect(result.message.actorProfile?.bot).toBe(true);expect(result.message.parts.some(p=>p.type==="image")).toBe(true);}
  expect((await api.readMessage({kind:"group",transportKind:"group",id:"g"},"quoted",signal)).status).toBe("unsupported");expect(calls).toHaveLength(1);
 }
});
test("gateway quotes are bound to current actual reference and scope, with cancellation before any GET",async()=>{
 const calls:string[]=[],messages:QqBotMessage[]=[];
 const request=(async(input:URL|RequestInfo)=>{const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});calls.push(url.pathname);return Response.json(raw());}) as typeof fetch;
 const gateway=createQqBotGateway(config,{request}),stop=new AbortController(),run=gateway.start(async m=>{messages.push(m);},stop.signal);
 try{
  const ts=String(Math.floor(Date.now()/1000)),d={...raw("trigger"),author:{id:"actor"},message_reference:{message_id:"quoted"}},rawBody=JSON.stringify({op:0,t:"AT_MESSAGE_CREATE",d});
  expect((await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:rawBody,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+rawBody),webhookKeys(config.appSecret).privateKey).toString("hex")}}))).status).toBe(200);
  await Bun.sleep(1);const origin=messages[0]!,route={...origin,replyTo:origin.messageId};
  expect((await gateway.readMessage(route,"arbitrary-history",stop.signal)).status).toBe("rejected");
  expect((await gateway.readMessage({...route,conversation:{...route.conversation,id:"other"}},"quoted",stop.signal)).status).toBe("rejected");
  const cancelled=new AbortController();cancelled.abort();expect((await gateway.readMessage(route,"quoted",cancelled.signal)).status).toBe("rejected");expect(calls).toHaveLength(0);
  const result=await gateway.readMessage(route,"quoted",stop.signal);expect(result.status).toBe("ok");expect(calls).toEqual(["/channels/c/messages/quoted"]);
 }finally{stop.abort();await run;}
});
