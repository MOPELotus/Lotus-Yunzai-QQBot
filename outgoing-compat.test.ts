import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {makeReply,QqBotApi} from "./api.ts";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import {flattenParts,prepareQqBotParts} from "./outgoing.ts";
import {parseQqBotConfig,type QqBotConfig,type QqBotMessage,type QqBotOutgoingPart} from "./protocol.ts";
const config:QqBotConfig={instance:"compat",appId:"123",appSecret:"synthetic",transport:"webhook",guild:"private",guildDirect:true,interactions:true};
const group={kind:"group",transportKind:"group",id:"group"} as const;
const guild={kind:"channel",transportKind:"guild",id:"chan",parentId:"guild"} as const;
const signal=new AbortController().signal;
const png=Buffer.from([137,80,78,71,13,10,26,10,0]);
const keyboard={type:"keyboard",rows:[{buttons:[{id:"go",label:"Go",action:{type:"callback",data:"#test",permission:{type:"users",ids:["actor"]}}}]}]} as const;
test("automatic raw/template/inline Markdown maps text, images and buttons only when enabled",async()=>{
  const published:unknown[]=[];
  const helpers={publishFile:async(part:unknown)=>{published.push(part);return {url:"https://files.example/image.png",width:120,height:80};}};
  const parts:QqBotOutgoingPart[]=[{type:"text",text:"hello @everyone <qqbot-at-user"},{type:"image",bytes:png,name:"image.png"},keyboard];
  const raw=await prepareQqBotParts({...config,markdown:{mode:"raw"}},helpers,group,parts,signal);
  const reply=makeReply(group,raw);
  expect(reply?.markdown?.content).toContain("@\u200beveryone &lt;qqbot-at-user");
  expect(reply?.markdown?.content).toContain("![image #120px #80px](https://files.example/image.png)");
  expect(reply?.keyboard).toBeDefined();expect(published).toHaveLength(1);
  const template=await prepareQqBotParts({...config,markdown:{mode:"template",templateId:"approved",textKey:"body"}},helpers,group,[{type:"text",text:"Hi"}],signal);
  expect(makeReply(group,template)?.markdown).toEqual({custom_template_id:"approved",params:[{key:"body",values:["Hi"]}]});
  const inline=await prepareQqBotParts({...config,markdown:{mode:"inline"}},helpers,group,[{type:"text",text:"Hi"},{type:"keyboard",rows:[{buttons:[{id:"web",label:"Site",action:{type:"url",data:"https://example.com/"}}]}]}],signal);
  expect(makeReply(group,inline)?.markdown?.content).toBe("Hi\n[Site](https://example.com/)");expect(makeReply(group,inline)?.keyboard).toBeUndefined();
  expect(await prepareQqBotParts(config,helpers,group,[{type:"text",text:"Hi"}],signal)).toEqual([{type:"text",text:"Hi"}]);
  expect(()=>parseQqBotConfig({...config,markdown:{mode:"template"}})).toThrow();
});
test("guild and direct-message media publish fixed public URLs; conversions delegate to host",async()=>{
  for(const conversation of [guild,{kind:"private",transportKind:"dm",id:"dm"} as const]){
    for(const type of ["audio","video","file"] as const){
      const prepared=await prepareQqBotParts(config,{publishFile:async()=>"https://files.example/file"},conversation,[{type,bytes:Buffer.from("blob"),name:"file.bin"}],signal);
      expect(makeReply(conversation,prepared)?.text).toBe("https://files.example/file");
    }
  }
  let compressed=false,converted=false;
  const prepared=await prepareQqBotParts({...config,imageMaxBytes:1024},{compressImage:async(bytes,max)=>{expect(bytes.length).toBe(2048);expect(max).toBe(1024);compressed=true;return png;}},group,[{type:"image",bytes:new Uint8Array(2048),name:"image.png"}],signal);
  expect(compressed).toBe(true);expect(makeReply(group,prepared)?.image?.mime).toBe("image/png");
  const audio=await prepareQqBotParts(config,{transformAudio:async()=>{converted=true;return Buffer.from("#!SILK_V3data");}},group,[{type:"audio",bytes:Buffer.from("opaque audio"),name:"audio.silk"}],signal);
  expect(converted).toBe(true);expect(makeReply(group,audio)?.media?.mime).toBe("audio/silk");
  for(const url of ["file:///secret","https://127.0.0.1/x","javascript:alert(1)"])
    await expect(prepareQqBotParts(config,{publishFile:async()=>url},guild,[{type:"file",bytes:png,name:"file"}],signal)).rejects.toThrow();
  await expect(prepareQqBotParts(config,{},guild,[{type:"file",bytes:png,name:"file"}],signal)).rejects.toThrow();
});
test("restricted raw/node envelopes expand without allowing request routing or reply overrides",()=>{
  const parts:QqBotOutgoingPart[]=[{type:"node",messages:[[{type:"text",text:"A"}],[{type:"raw",parts:[{type:"text",text:"B"},{type:"face",id:"14"}]}]]}];
  expect(makeReply(guild,parts)?.text).toBe("AB<emoji:14>");
  expect(makeReply(group,[{type:"face",id:"14"}])).toBeUndefined();
  expect(makeReply(guild,[{type:"ark",data:{template_id:23,kv:[{key:"#PROMPT#",value:"test"}]}}])?.ark?.template_id).toBe(23);
  expect(makeReply(guild,[{type:"embed",data:{title:"Title",fields:[{name:"Field"}]}}])?.embed?.title).toBe("Title");
  expect(makeReply(guild,[{type:"ark",data:{template_id:23,kv:[],msg_id:"forged"}}])).toBeUndefined();
  expect(makeReply(guild,[{type:"raw",data:{content:"forged",msg_id:"forged"}}] as unknown as QqBotOutgoingPart[])).toBeUndefined();
  let nested:QqBotOutgoingPart[]=[{type:"text",text:"end"}];for(let i=0;i<10;i++)nested=[{type:"node",messages:[nested]}];expect(()=>flattenParts(nested)).toThrow();
});
test("QR conversion is optional, receives URL only, and cancellation halts preparation",async()=>{
  const urls:string[]=[];const prepared=await prepareQqBotParts({...config,urlToQr:true},{qrCode:async url=>{urls.push(url);return png;}},guild,[{type:"text",text:"See https://example.com/path now"}],signal);
  expect(urls).toEqual(["https://example.com/path"]);expect(makeReply(guild,prepared)?.image).toBeDefined();
  const c=new AbortController();c.abort();await expect(prepareQqBotParts(config,{},group,[{type:"text",text:"x"}],c.signal)).rejects.toThrow();
});
async function fixture(callbackCommands=true){
  const sent:Record<string,unknown>[]=[],received:QqBotMessage[]=[],acks:number[]=[];let counter=0;
  const request=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});
    const body=JSON.parse(String(init?.body));
    if(url.pathname.endsWith("/files"))return Response.json({file_info:"synthetic-file"});
    if(init?.method==="PUT"){acks.push(body.code);return new Response(null,{status:204});}
    if(url.pathname==="/users/@me/dms"){expect(body).toEqual({recipient_id:"member",source_guild_id:"guild"});return Response.json({guild_id:"dm-session",channel_id:"dm-channel"});}
    sent.push(body);return Response.json({id:"sent-"+(++counter)});
  }) as typeof fetch;
  const gateway=createQqBotGateway({...config,callbackCommands,proactive:["dm"]},{request});
  const c=new AbortController(),running=gateway.start(async message=>{received.push(message);},c.signal);
  const deliver=async(type:string,d:unknown,id?:string)=>{
    const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:type,d,...(id&&{id})});
    await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":"123","x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
    await Bun.sleep(2);
  };
  return {gateway,c,received,sent,acks,deliver,async close(){c.abort();await running;}};
}
test("trusted cached callback enters ordinary receiver with real event reply scope; unknown and denied buttons do not",async()=>{
  const f=await fixture();try{
    await f.deliver("GROUP_AT_MESSAGE_CREATE",{id:"menu-source",timestamp:new Date().toISOString(),content:"menu",group_openid:"group",author:{member_openid:"actor"}});
    const message=f.received[0]!,route={...message,replyTo:message.messageId};
    expect((await f.gateway.send(route,[{type:"markdown",content:"menu"},keyboard],f.c.signal)).status).toBe("accepted");
    const click=(id:string,actor:string,button="go")=>f.deliver("INTERACTION_CREATE",{id,type:11,application_id:"123",scene:"group",group_openid:"group",group_member_openid:actor,data:{resolved:{button_id:button,button_data:"#test"}}},"outer-"+id);
    await click("unknown","actor","unknown");await click("denied","other");expect(f.received).toHaveLength(1);
    await click("valid","actor");expect(f.received).toHaveLength(2);expect(f.received[1]?.parts).toEqual([{type:"text",text:"#test"}]);
    const command=f.received[1]!;await f.gateway.send({...command,replyTo:command.messageId},[{type:"text",text:"ordinary business reply"}],f.c.signal);
    expect(f.sent[1]).toMatchObject({event_id:"outer-valid",msg_seq:1,content:"ordinary business reply"});expect(f.sent[1]).not.toHaveProperty("msg_id");
    await click("valid","actor");expect(f.received).toHaveLength(2);expect(f.acks).toEqual([4,4,0]);
  }finally{await f.close();}
});
test("node batches and direct-session creation preserve actual receipt IDs and source guild",async()=>{
  const f=await fixture();try{
    await f.deliver("MESSAGE_CREATE",{id:"source",timestamp:new Date().toISOString(),content:"Hi",channel_id:"chan",guild_id:"guild",author:{id:"actor"}});
    const message=f.received[0]!,route={...message,replyTo:message.messageId};
    // API fixture handles JSON only, use nested texts to verify envelope expansion with one actual message.
    const result=await f.gateway.sendMany(route,[[{type:"node",messages:[[{type:"text",text:"one"}],[{type:"text",text:"two"}]]}]],f.c.signal);
    expect(result).toMatchObject({status:"complete",completed:1,receipts:[{status:"accepted",messageId:"sent-1"}]});expect(f.sent[0]?.content).toBe("onetwo");
    const target=await f.gateway.openGuildDirect(route,"member",f.c.signal);expect(target?.conversation).toEqual({kind:"private",transportKind:"dm",id:"dm-session",parentId:"guild"});
    expect((await f.gateway.sendProactive(target!,[{type:"text",text:"DM"}],f.c.signal)).status).toBe("accepted");
    expect(await f.gateway.openGuildDirect({...route,replyTo:"forged"},"member",f.c.signal)).toBeUndefined();
  }finally{await f.close();}
});

test("multiple nested binary images become separate sends with no duplicate publishing or conversion",async()=>{
  const f=await fixture();try{
    await f.deliver("GROUP_AT_MESSAGE_CREATE",{id:"source",timestamp:new Date().toISOString(),content:"Hi",group_openid:"group",author:{member_openid:"actor"}});
    const message=f.received[0]!,route={...message,replyTo:message.messageId};
    const image={type:"image" as const,bytes:png,name:"image.png"};
    const result=await f.gateway.sendMany(route,[[{type:"node",messages:[[image],[image]]}]],f.c.signal);
    expect(result).toMatchObject({status:"complete",completed:2,remaining:0,receipts:[{status:"accepted",messageId:"sent-1"},{status:"accepted",messageId:"sent-2"}]});
    expect(f.sent).toHaveLength(2);expect(f.sent.map(body=>body.msg_seq)).toEqual([1,2]);
  }finally{await f.close();}
});
