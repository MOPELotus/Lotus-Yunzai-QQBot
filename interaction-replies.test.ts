import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway,type QqBotInteractionReply} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import type {QqBotInteraction,QqBotMessage,QqBotReceipt} from "./protocol.ts";

async function fixture(scene:"c2c"|"group", options:{outer?:boolean;failed?:boolean;many?:boolean;missingButton?:boolean;ambiguous?:boolean}={}){
  const config={instance:"interaction",appId:"123",appSecret:"synthetic-interaction",transport:"webhook" as const,interactions:true};
  const posts:Record<string,unknown>[]=[],acks:{path:string;code:number}[]=[];const events:QqBotInteraction[]=[];const receipts:QqBotReceipt[]=[];
  let retained:QqBotInteractionReply|undefined;let incoming:QqBotMessage|undefined;
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    const body=JSON.parse(String(init?.body));
    if(init?.method==="PUT"){acks.push({path:url.pathname,code:body.code});return new Response(null,{status:204});}
    posts.push(body);return Response.json({id:"provider-receipt-"+posts.length},{status:body.event_id&&options.failed?503:200});
  }) as typeof fetch;
  const gateway=createQqBotGateway(config,{request,onInteraction:async(event,_signal,reply)=>{
    events.push(event);retained=reply;
    const count=options.many?(scene==="c2c"?5:6):1;
    for(let index=0;index<count;index++)receipts.push(await reply([{type:"text",text:"trusted menu result"}]));
    return receipts[0]?.status==="accepted"?0:1;
  }});
  const c=new AbortController();const running=gateway.start(async message=>{incoming=message;},c.signal);
  const deliver=async(type:string,d:unknown,outer?:string)=>{
    const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:type,d,...(outer&&{id:outer})});
    return gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,
      "x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
  };
  await deliver(scene==="c2c"?"C2C_MESSAGE_CREATE":"GROUP_AT_MESSAGE_CREATE",{id:"original-message",timestamp:new Date().toISOString(),content:"menu",
    ...(scene==="c2c"?{author:{user_openid:"actor"}}:{group_openid:"group",author:{member_openid:"actor"}})});
  for(let i=0;i<100&&!incoming;i++)await Bun.sleep(1);expect(incoming).toBeDefined();
  const button={id:"help",label:"Help",action:{type:"callback" as const,data:"trusted:help",permission:{type:"users" as const,ids:["actor"]}}};
  expect((await gateway.send({...incoming!,replyTo:incoming!.messageId},[{type:"markdown",content:"Menu"},{type:"keyboard",rows:[{buttons:[button,...(options.ambiguous?[{...button,id:"other-help"}]:[])]}]}],c.signal)).status).toBe("accepted");
  const body={id:"actual-interaction-id",type:11,application_id:"123",timestamp:new Date().toISOString(),scene,chat_type:scene==="c2c"?2:1,
    ...(scene==="c2c"?{user_openid:"actor"}:{group_openid:"group",group_member_openid:"actor"}),
    data:{resolved:{button_data:"trusted:help",...(!options.missingButton&&{button_id:"help"})}}};
  const click=()=>deliver("INTERACTION_CREATE",body,options.outer?"actual-outer-event-id":undefined);
  const settled=async()=>{for(let i=0;i<100&&!acks.length;i++)await Bun.sleep(1);expect(acks.length).toBeGreaterThan(0);};
  return {gateway,c,posts,acks,events,receipts,click,deliver,settled,retained:()=>retained,async close(){c.abort();await running;}};
}

test("button reply preserves outer event_id, acknowledges inner interaction ID once and closes retained reply capability",async()=>{
  for(const scene of ["c2c","group"] as const){
    const f=await fixture(scene,{outer:true});
    try{
      await f.click();await f.settled();
      expect(f.events[0]).toMatchObject({eventId:"actual-interaction-id",replyEventId:"actual-outer-event-id",actor:"actor"});
      expect(f.posts[1]).toMatchObject({event_id:"actual-outer-event-id",msg_seq:1,content:"trusted menu result"});expect(f.posts[1]).not.toHaveProperty("msg_id");
      expect(f.acks).toEqual([{path:"/interactions/actual-interaction-id",code:0}]);
      await f.click();await Bun.sleep(2);expect(f.acks).toHaveLength(1);expect(f.events).toHaveLength(1);
      expect(await f.retained()!([{type:"text",text:"must not survive handler"}])).toEqual({status:"rejected"});expect(f.posts).toHaveLength(2);
    }finally{await f.close();}
  }
});

test("official SDK fallback derives reply event prefix from real interaction ID and missing button IDs resolve only unambiguous owned actions",async()=>{
  const f=await fixture("group",{missingButton:true});
  try{
    await f.click();await f.settled();expect(f.events[0]).toMatchObject({buttonId:"help",replyEventId:"INTERACTION_CREATE:actual-interaction-id"});
    expect(f.posts[1]?.event_id).toBe("INTERACTION_CREATE:actual-interaction-id");expect(f.acks[0]?.path).toBe("/interactions/actual-interaction-id");
  }finally{await f.close();}
  const ambiguous=await fixture("group",{missingButton:true,ambiguous:true});
  try{await ambiguous.click();await ambiguous.settled();expect(ambiguous.events).toHaveLength(0);expect(ambiguous.posts).toHaveLength(1);expect(ambiguous.acks[0]?.code).toBe(4);}
  finally{await ambiguous.close();}
});

test("event replies stop on unknown without message fallback and unknown platform menus are explicitly declined",async()=>{
  const f=await fixture("c2c",{outer:true,failed:true});
  try{
    await f.click();await f.settled();expect(f.receipts).toEqual([{status:"unknown"}]);expect(f.posts).toHaveLength(2);expect(f.acks[0]?.code).toBe(1);
    await f.deliver("INTERACTION_CREATE",{id:"menu-interaction",type:12,scene:"c2c",user_openid:"actor",data:{resolved:{feature_id:"unconfigured-menu"}}});
    for(let i=0;i<100&&f.acks.length<2;i++)await Bun.sleep(1);
    expect(f.acks[1]).toEqual({path:"/interactions/menu-interaction",code:4});expect(f.posts).toHaveLength(2);
  }finally{await f.close();}
});

test("event reply capabilities obey current C2C/group quota instead of borrowing the original message ID",async()=>{
  for(const scene of ["c2c","group"]as const){
    const f=await fixture(scene,{outer:true,many:true});
    try{
      await f.click();await f.settled();const quota=scene==="c2c"?4:5;
      expect(f.receipts.filter(receipt=>receipt.status==="accepted")).toHaveLength(quota);expect(f.receipts.at(-1)).toEqual({status:"rejected"});
      expect(f.posts.slice(1).map(body=>body.msg_seq)).toEqual(Array.from({length:quota},(_,index)=>index+1));
      expect(f.posts.slice(1).every(body=>body.event_id==="actual-outer-event-id"&&!body.msg_id)).toBe(true);
    }finally{await f.close();}
  }
});
