import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import type {QqBotMessage,QqBotOutgoingPart} from "./protocol.ts";

const rows=(count:number):readonly(readonly QqBotOutgoingPart[])[]=>Array.from({length:count},(_,index)=>[{type:"text",text:"part-"+index}]);
async function fixture(scene:"group"|"c2c"|"guild"|"dm"="group", statuses:readonly number[]=[], onPost?:(index:number)=>void){
  const config={instance:"batch",appId:"123",appSecret:"synthetic-batch",transport:"webhook" as const,groupAndPrivate:true,guild:"public" as const,guildDirect:true};
  const posted:{path:string;body:Record<string,unknown>}[]=[];
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    expect(init?.method).toBe("POST");const index=posted.length;posted.push({path:url.pathname,body:JSON.parse(String(init?.body))});onPost?.(index);
    return Response.json({id:"receipt-"+index},{status:statuses[index]??200});
  }) as typeof fetch;
  const gateway=createQqBotGateway(config,{request});const c=new AbortController();let message:QqBotMessage|undefined;
  const running=gateway.start(async incoming=>{message=incoming;},c.signal);
  const types={group:"GROUP_AT_MESSAGE_CREATE",c2c:"C2C_MESSAGE_CREATE",guild:"AT_MESSAGE_CREATE",dm:"DIRECT_MESSAGE_CREATE"};
  const fields={group:{group_openid:"opaque-group",author:{member_openid:"actor"}},c2c:{author:{user_openid:"actor"}},guild:{guild_id:"guild",channel_id:"channel",author:{id:"actor"}},dm:{guild_id:"direct",author:{id:"actor"}}};
  const deliver=async(id:string)=>{
    message=undefined;const ts=String(Math.floor(Date.now()/1000));const raw=JSON.stringify({op:0,t:types[scene],d:{id,timestamp:new Date().toISOString(),content:"batch",...fields[scene]}});
    await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,
      "x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
    for(let i=0;i<100&&!message;i++)await Bun.sleep(1);
    expect(message).toBeDefined();return {...message!,replyTo:message!.messageId};
  };
  const route=await deliver("trigger");
  return {gateway,c,posted,route,deliver,async close(){c.abort();await running;}};
}

test("batch sends individual messages in order with actual receipts in all four scenes",async()=>{
  for(const scene of ["group","c2c","guild","dm"]as const){
    const f=await fixture(scene);
    try{
      const result=await f.gateway.sendMany(f.route,rows(3),f.c.signal);
      expect(result).toMatchObject({status:"complete",completed:3,remaining:0});
      expect(result.receipts).toEqual([0,1,2].map(index=>({status:"accepted",messageId:"receipt-"+index})));
      expect(f.posted.map(post=>post.body.content)).toEqual(["part-0","part-1","part-2"]);
      if(scene==="group"||scene==="c2c")expect(f.posted.map(post=>post.body.msg_seq)).toEqual([1,2,3]);
    }finally{await f.close();}
  }
});

test("group/C2C batch shares scene-specific passive attempts with ordinary sends and reports unattempted remainder",async()=>{
  for(const scene of ["group","c2c"]as const){
    const f=await fixture(scene);
    try{
      expect(await f.gateway.send(f.route,[{type:"text",text:"prior"}],f.c.signal)).toMatchObject({status:"accepted"});
      const result=await f.gateway.sendMany(f.route,rows(6),f.c.signal);
      const quota=scene==="c2c"?4:5;
      expect(result).toMatchObject({status:"partial",completed:quota-1,remaining:7-quota});expect(result.receipts).toHaveLength(quota-1);expect(f.posted).toHaveLength(quota);
      expect(await f.gateway.sendMany(f.route,rows(1),f.c.signal)).toEqual({status:"rejected",completed:0,remaining:1,receipts:[]});
      const next=await f.deliver("new-user-trigger");
      expect(await f.gateway.sendMany(next,rows(2),f.c.signal)).toMatchObject({status:"complete",completed:2,remaining:0});
      expect(f.posted.at(-1)?.body.msg_seq).toBe(2);
    }finally{await f.close();}
  }
});

test("unknown batch write stops immediately without replay; rejection preserves accepted prefix",async()=>{
  for(const [status,expected]of [[503,"unknown"],[403,"partial"]]as const){
    const f=await fixture("group",[200,status,200]);
    try{
      const result=await f.gateway.sendMany(f.route,rows(4),f.c.signal);
      expect(result).toMatchObject({status:expected,completed:1,remaining:2});
      expect(result.receipts).toEqual([{status:"accepted",messageId:"receipt-0"},{status:status===503?"unknown":"rejected"}]);
      expect(f.posted).toHaveLength(2);
    }finally{await f.close();}
  }
});

test("batch preflights formats, limits and scope before writing; abort does not leak another message",async()=>{
  const f=await fixture();
  try{
    for(const messages of [[],rows(101),[[{type:"text",text:"valid"}],[{type:"unknown"}]],[[{type:"file",name:"too-large",bytes:new Uint8Array(64*1024*1024+1)}]]])
      expect(await f.gateway.sendMany(f.route,messages as readonly(readonly QqBotOutgoingPart[])[],f.c.signal)).toMatchObject({status:"unsupported",completed:0,receipts:[]});
    expect(await f.gateway.sendMany({...f.route,scope:{...f.route.scope,instance:"other"}},rows(1),f.c.signal)).toMatchObject({status:"rejected",remaining:1});
    const c=new AbortController();c.abort();expect(await f.gateway.sendMany(f.route,rows(2),c.signal)).toMatchObject({status:"rejected",remaining:2});expect(f.posted).toHaveLength(0);
  }finally{await f.close();}
  const c=new AbortController();const cancelled=await fixture("group",[],()=>c.abort());
  try{
    const result=await cancelled.gateway.sendMany(cancelled.route,rows(3),c.signal);
    expect(result.completed).toBe(1);expect(result.status).toBe("partial");expect(result.remaining).toBe(2);expect(cancelled.posted).toHaveLength(1);
  }finally{await cancelled.close();}
});

test("concurrent batches cannot exceed the trigger quota and cancellation interrupts channel pacing",async()=>{
  const f=await fixture();
  try{
    const results=await Promise.all([f.gateway.sendMany(f.route,rows(4),f.c.signal),f.gateway.sendMany(f.route,rows(4),f.c.signal)]);
    expect(results.reduce((sum,result)=>sum+result.completed,0)).toBe(5);expect(f.posted).toHaveLength(5);
    expect(new Set(f.posted.map(post=>post.body.msg_seq)).size).toBe(5);
    expect(results.reduce((sum,result)=>sum+result.remaining,0)).toBe(3);
  }finally{await f.close();}
  const c=new AbortController();const channel=await fixture("guild",[],()=>setTimeout(()=>c.abort(),10));
  try{
    expect(await channel.gateway.sendMany(channel.route,rows(3),c.signal)).toMatchObject({status:"partial",completed:1,remaining:2});
    expect(channel.posted).toHaveLength(1);
  }finally{await channel.close();}
});
