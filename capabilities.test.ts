import { expect, test } from "bun:test";
import { sign } from "node:crypto";
import { QqBotApi, makeReply } from "./api.ts";
import { createQqBotGateway } from "./host.ts";
import { webhookKeys } from "./webhook.ts";
import { parseQqBotMessage, parseQqBotConfig } from "./protocol.ts";
import type { QqBotButton, QqBotConversation, QqBotMessage, QqBotOutgoingPart } from "./protocol.ts";

const config = { instance: "media-test", appId: "12345", appSecret: "synthetic-only", transport: "webhook" as const,
  groupAndPrivate: true, guild: "public" as const, guildDirect: true };
const c2c: QqBotConversation = { kind: "private", transportKind: "c2c", id: "opaque-user" };
const group: QqBotConversation = { kind: "group", transportKind: "group", id: "opaque-group" };
const guild: QqBotConversation = { kind: "channel", transportKind: "guild", id: "channel", parentId: "guild" };
const dm: QqBotConversation = { kind: "private", transportKind: "dm", id: "direct-guild" };
const signal = () => new AbortController().signal;
const token = () => Response.json({ access_token: "synthetic-access-token", expires_in: 7200 });
const jsonBody = (init?: RequestInit) => JSON.parse(String(init?.body));
const button: QqBotButton = { id: "next", label: "Next", action: { type: "command", data: "#next", enter: true, reply: true,
  permission: { type: "users", ids: ["actor-openid"] } } };

test("bounded binary audio, video and file uploads use correct C2C/group types without reading paths", async () => {
  for (const conversation of [c2c, group]) {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const request = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.includes("getAppAccessToken")) return token();
      const body = jsonBody(init); sent.push({ path: url.pathname, body });
      return url.pathname.endsWith("/files") ? Response.json({ file_info: "signed-file-info".repeat(100) }) : Response.json({ id: "receipt" });
    }) as typeof fetch;
    const api = new QqBotApi(config, request);
    const fixtures = [
      ["audio", Buffer.from("#!SILK_V3synthetic"), "audio.silk", 3],
      ["audio", Buffer.from("RIFF0000WAVEsynthetic"), "audio.wav", 3],
      ["audio", Buffer.from("ID3synthetic"), "audio.mp3", 3],
      ["audio", Buffer.from("fLaCsynthetic"), "audio.flac", 3],
      ["video", Buffer.from("0000ftypmp42synthetic"), "video.mp4", 2],
      ["file", Buffer.from("synthetic document"), "report.txt", 4],
    ] as const;
    for (const [type, bytes, name, fileType] of fixtures) {
      const reply = makeReply(conversation, [{ type, bytes, name }]); expect(reply).toBeDefined();
      expect(await api.reply(conversation, "incoming", 1, reply!, signal())).toMatchObject({status: "accepted"});
      expect(sent.at(-2)?.body).toMatchObject({ file_type: fileType, file_data: bytes.toString("base64"), srv_send_msg: false });
      if (type === "file") expect(sent.at(-2)?.body.file_name).toBe(name);
      expect(sent.at(-1)?.body).toMatchObject({ msg_type: 7, msg_id: "incoming", msg_seq: 1 });
    }
    expect(makeReply(conversation,[{type:"audio",bytes:new Uint8Array([1]),name:"bad"}])).toBeUndefined();
    expect(makeReply(conversation,[{type:"file",bytes:new Uint8Array([1]),name:"../secret"}])).toBeUndefined();
    expect(makeReply(conversation,[{type:"file",bytes:new Uint8Array(64*1024*1024+1),name:"huge"}])).toBeUndefined();
  }
});

test("large media follows bounded chunk prepare/PUT/part-finish/complete with no auth on storage URLs",async()=>{
  const bytes=new Uint8Array(6*1024*1024);bytes.fill(17);
  const calls: {path:string; method:string; body?:Record<string,unknown>}[]=[];
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));const headers=new Headers(init?.headers);
    if(url.pathname.includes("getAppAccessToken"))return token();
    if(url.hostname.endsWith(".myqcloud.com")){
      expect(headers.get("authorization")).toBeNull();expect(init?.method).toBe("PUT");
      expect((init?.body as Uint8Array).byteLength).toBe(3*1024*1024);calls.push({path:url.pathname,method:"PUT"});return new Response(null,{status:200});
    }
    const body=jsonBody(init);calls.push({path:url.pathname,method:init?.method??"GET",body});
    if(url.pathname.endsWith("/upload_prepare")){
      expect(body).toMatchObject({file_type:4,file_size:bytes.length,file_name:"large.bin"});
      expect(body.md5).toMatch(/^[a-f0-9]{32}$/u);expect(body.sha1).toMatch(/^[a-f0-9]{40}$/u);
      return Response.json({upload_id:"upload-1",block_size:3*1024*1024,parts:[1,2].map(index=>({index,presigned_url:`https://bucket.cos.ap-guangzhou.myqcloud.com/part-${index}?synthetic=signature`}))});
    }
    if(url.pathname.endsWith("/upload_part_finish"))return Response.json({});
    if(url.pathname.endsWith("/files")){expect(body).toEqual({upload_id:"upload-1"});return Response.json({file_info:"complete-info"});}
    return Response.json({id:"large-receipt"});
  }) as typeof fetch;
  const api=new QqBotApi(config,request);
  expect(await api.reply(c2c,"trigger",1,makeReply(c2c,[{type:"file",bytes,name:"large.bin"}])!,signal())).toMatchObject({status:"accepted"});
  expect(calls.map(call=>call.path.split("/").at(-1))).toEqual(["upload_prepare","part-1","upload_part_finish","part-2","upload_part_finish","files","messages"]);
  let external=false;
  const malicious=(async(input:URL|RequestInfo)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return token();
    if(url.pathname.endsWith("/upload_prepare"))return Response.json({upload_id:"x",block_size:bytes.length,parts:[{index:1,presigned_url:"https://127.0.0.1/private"}]});
    external=true;throw new Error("unexpected external request");
  }) as typeof fetch;
  expect(await new QqBotApi(config,malicious).reply(c2c,"trigger",1,makeReply(c2c,[{type:"file",bytes,name:"large.bin"}])!,signal())).toEqual({status:"unknown"});
  expect(external).toBe(false);
});

test("Markdown and template keyboards preserve explicit actor permissions and reject malformed combinations",async()=>{
  for(const conversation of [c2c,group,guild,dm]){
    const posts:Record<string,unknown>[]=[];
    const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
      if(String(input).includes("getAppAccessToken"))return token();posts.push(jsonBody(init));return Response.json({id:"rich-receipt"});
    }) as typeof fetch;
    const parts:QqBotOutgoingPart[]=[{type:"markdown",content:"**Example**"},{type:"keyboard",rows:[{buttons:[button]}]}];
    const content=makeReply(conversation,parts)!;expect(content).toBeDefined();
    expect(await new QqBotApi(config,request).reply(conversation,"trigger",1,content,signal())).toMatchObject({status:"accepted"});
    expect(posts[0]).toMatchObject({markdown:{content:"**Example**"},keyboard:{content:{rows:[{buttons:[{id:"next",action:{type:2,data:"#next",permission:{type:0,specify_user_ids:["actor-openid"]},enter:true,reply:true}}]}]}}});
    if(conversation.transportKind==="c2c"||conversation.transportKind==="group")expect(posts[0]?.msg_type).toBe(2);
    expect(makeReply(conversation,[{type:"markdown",templateId:"template-1",params:[{key:"body",values:["value"]}]},{type:"keyboard",id:"keyboard-template"}]))
      .toMatchObject({markdown:{custom_template_id:"template-1",params:[{key:"body",values:["value"]}]},keyboard:{id:"keyboard-template"}});
    expect(makeReply(conversation,[{type:"keyboard",id:"template"}])).toBeUndefined();
    expect(makeReply(conversation,[{type:"markdown",content:"x"},{type:"keyboard",rows:[{buttons:[button,button]}]}])).toBeUndefined();
  }
  expect(makeReply(group,[{type:"markdown",content:"x"},{type:"keyboard",rows:[{buttons:[{...button,action:{type:"url",data:"file:///secret"}}]}]}])).toBeUndefined();
  expect(makeReply(group,[{type:"markdown",content:"x"},{type:"keyboard",rows:[{buttons:[{...button,action:{type:"callback",data:"data",permission:{type:"roles",ids:["1"]}}}]}]}])).toBeUndefined();
});

test("own accepted receipts can be recalled in all scenes once and never cross scopes or unknown sends",async()=>{
  const cases=[
    ["C2C_MESSAGE_CREATE",{author:{user_openid:"actor"}},"/v2/users/actor/messages/own"],
    ["GROUP_AT_MESSAGE_CREATE",{author:{member_openid:"actor"},group_openid:"group"},"/v2/groups/group/messages/own"],
    ["AT_MESSAGE_CREATE",{author:{id:"actor"},guild_id:"guild",channel_id:"channel"},"/channels/channel/messages/own?hidetip=false"],
    ["DIRECT_MESSAGE_CREATE",{author:{id:"actor"},guild_id:"direct"},"/dms/direct/messages/own?hidetip=false"],
  ] as const;
  for(const[type,fields,path]of cases){
    const deleted:string[]=[];
    const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
      if(String(input).includes("getAppAccessToken"))return token();
      if(init?.method==="DELETE"){deleted.push(new URL(String(input)).pathname+new URL(String(input)).search);return new Response(null,{status:200});}
      return Response.json({id:"own"});
    })as typeof fetch;
    const gateway=createQqBotGateway(config,{request});const c=new AbortController();let incoming:QqBotMessage|undefined;
    const running=gateway.start(async message=>{incoming=message;},c.signal);
    try{
      const timestamp=String(Math.floor(Date.now()/1000));const body=JSON.stringify({op:0,t:type,d:{id:"trigger",timestamp:new Date().toISOString(),content:"test",...fields}});
      await gateway.handleWebhook(new Request("https://local/webhook",{method:"POST",body,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":timestamp,"x-signature-ed25519":sign(null,Buffer.from(timestamp+body),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
      for(let i=0;i<50&&!incoming;i++)await Bun.sleep(1);expect(incoming).toBeDefined();
      const route={...incoming!,replyTo:incoming!.messageId};
      expect(await gateway.recall(route,"trigger",signal())).toBe("unsupported");
      expect(await gateway.send(route,[{type:"text",text:"reply"}],signal())).toMatchObject({status:"accepted"});
      expect(await gateway.recall({...route,scope:{...route.scope,instance:"other"}},"own",signal())).toBe("unsupported");
      expect(await Promise.all([gateway.recall(route,"own",signal()),gateway.recall(route,"own",signal())])).toEqual(["confirmed","confirmed"]);
      expect(deleted).toEqual([path]);
    }finally{c.abort();await running;}
  }
});

test("known callback buttons expose opaque actor context once and acknowledge invalid or replayed interactions without executing data",async()=>{
  const acknowledgements:unknown[]=[];const handled:unknown[]=[];const c=new AbortController();let message:QqBotMessage|undefined;
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return token();
    if(url.pathname.startsWith("/interactions/")){acknowledgements.push(jsonBody(init));return new Response(null,{status:200});}
    return Response.json({id:"button-message"});
  })as typeof fetch;
  const gateway=createQqBotGateway({...config,interactions:true},{request,onInteraction:async event=>{handled.push(event);return 0 as const;}});
  const running=gateway.start(async incoming=>{message=incoming;},c.signal);
  const deliver=async(type:string,d:unknown)=>{
    const ts=String(Math.floor(Date.now()/1000));const body=JSON.stringify({op:0,t:type,d});
    return gateway.handleWebhook(new Request("https://local/",{method:"POST",body,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+body),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
  };
  try{
    await deliver("GROUP_AT_MESSAGE_CREATE",{id:"trigger",timestamp:new Date().toISOString(),group_openid:"group",author:{member_openid:"actor-openid"},content:"start"});
    for(let i=0;i<50&&!message;i++)await Bun.sleep(1);expect(message).toBeDefined();
    const callback:QqBotButton={...button,action:{type:"callback",data:"opaque-action",permission:{type:"users",ids:["actor-openid"]}}};
    expect(await gateway.send({...message!,replyTo:message!.messageId},[{type:"markdown",content:"Choose"},{type:"keyboard",rows:[{buttons:[callback]}]}],signal())).toMatchObject({status:"accepted"});
    const interaction={id:"event-1",type:11,chat_type:1,group_openid:"group",group_member_openid:"actor-openid",data:{resolved:{button_id:"next",button_data:"opaque-action"}}};
    await deliver("INTERACTION_CREATE",interaction);
    for(let i=0;i<50&&acknowledgements.length<1;i++)await Bun.sleep(1);
    expect(handled).toHaveLength(1);expect(handled[0]).toMatchObject({actor:"actor-openid",eventId:"event-1",messageId:"button-message",data:"opaque-action",scope:{account:config.appId,instance:config.instance}});
    expect(acknowledgements).toEqual([{code:0}]);
    await deliver("INTERACTION_CREATE",interaction);
    await deliver("INTERACTION_CREATE",{...interaction,id:"event-2",group_member_openid:"wrong-actor"});
    await deliver("INTERACTION_CREATE",{...interaction,id:"event-3",group_openid:"wrong-group"});
    await deliver("INTERACTION_CREATE",{...interaction,id:"event-4",data:{resolved:{button_id:"next",button_data:"#登录 stolen"}}});
    for(let i=0;i<50&&acknowledgements.length<4;i++)await Bun.sleep(1);
    expect(handled).toHaveLength(1);expect(acknowledgements).toEqual([{code:0},{code:4},{code:4},{code:4}]);
  }finally{c.abort();await running;}
});

test("uncertain recall is not replayed, and explicit rejection remains distinct", async () => {
  for (const [status, expected] of [[503,"unknown"],[403,"rejected"],[204,"confirmed"]] as const) {
    let deletes=0;
    const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
      if(String(input).includes("getAppAccessToken"))return token();
      expect(init?.method).toBe("DELETE");deletes++;
      return new Response(null,{status});
    }) as typeof fetch;
    expect(await new QqBotApi(config,request).recall(c2c,"own",signal())).toBe(expected);
    expect(deletes).toBe(1);
  }
});


test("incoming signed attachment URLs preserve media kinds and reject unsafe or oversized sources", () => {
  const url="https://cdn.example.test/object?signature="+"x".repeat(1024);
  const message=parseQqBotMessage("C2C_MESSAGE_CREATE",{id:"incoming",timestamp:new Date().toISOString(),author:{user_openid:"actor"},
    attachments:[...(["image/png","audio/silk","video/mp4","application/pdf"].map(content_type=>({url,content_type,filename:"asset"}))),
      {url:"https://user:password@example.test/private"},{url:"http://example.test/private"},{url:url+"x".repeat(8192)}]},config);
  expect(message?.parts.map(part=>part.type)).toEqual(["image","audio","video","file"]);
  for(const part of message!.parts) if("id" in part) expect(part.id).toBe(url);
});

test("group mentions retain OpenID using the official embedded tag with safe attributes",()=>{
  expect(makeReply(group,[{type:"text",text:"Hello "},{type:"mention",id:"member-openid"}])).toMatchObject({text:'Hello <qqbot-at-user id="member-openid" />'});
  expect(makeReply(group,[{type:"mention",id:'member"<&'}])).toMatchObject({text:'<qqbot-at-user id="member&quot;&lt;&amp;" />'});
  expect(makeReply(c2c,[{type:"mention",id:"member-openid"}])).toBeUndefined();
});

test("command image picker is C2C only and custom scheme buttons require explicit safe configuration",()=>{
  const picker:QqBotOutgoingPart[]=[{type:"markdown",content:"Select"},{type:"keyboard",rows:[{buttons:[{...button,action:{type:"command",data:"#image",anchor:1,enter:true}}]}]}];
  expect(makeReply(c2c,picker)?.keyboard).toMatchObject({content:{rows:[{buttons:[{action:{type:2,anchor:1}}]}]}});
  expect(JSON.stringify(makeReply(c2c,picker))).not.toContain('"enter"');
  for(const conversation of [group,guild,dm])expect(makeReply(conversation,picker)).toBeUndefined();
  const link=(data:string):QqBotOutgoingPart[]=>[{type:"markdown",content:"Open"},{type:"keyboard",rows:[{buttons:[{...button,action:{type:"url",data}}]}]}];
  const synthetic="qqmini-test://synthetic-client/path?opaque=example";
  expect(makeReply(c2c,link(synthetic))).toBeUndefined();
  expect(makeReply(c2c,link(synthetic),["qqmini-test"])?.keyboard).toMatchObject({content:{rows:[{buttons:[{action:{type:0,data:synthetic}}]}]}});
  for(const data of ["javascript://synthetic/exec","file://synthetic/private","data://synthetic/content","qqmini-test:opaque","qqmini-test://user:password@synthetic/path",synthetic+"\n"])
    expect(makeReply(c2c,link(data),["javascript","file","data","qqmini-test"])).toBeUndefined();
});


test("custom button scheme configuration is explicit, bounded and never permits local or executable schemes",()=>{
  expect(parseQqBotConfig({...config,allowedButtonSchemes:["qqmini-test"]}).allowedButtonSchemes).toEqual(["qqmini-test"]);
  for(const allowedButtonSchemes of ["qqmini-test",["javascript"],["file"],["data"],["vbscript"],["https"],["MixedCase"],["x y"],["qqmini-test","qqmini-test"],Array.from({length:17},(_,i)=>"scheme"+i)])
    expect(()=>parseQqBotConfig({...config,allowedButtonSchemes})).toThrow();
});

test("current button styles, callback grouping and confirmation modal map to official fields with bounded text",()=>{
  const parts=(item:QqBotButton):QqBotOutgoingPart[]=>[{type:"markdown",content:"Confirm"},{type:"keyboard",rows:[{buttons:[item]}]}];
  const grouped:QqBotButton={id:"allow",label:"Confirm",style:4,groupId:"exclusive-action",action:{type:"callback",data:"trusted:allow",
    confirmation:{content:"Confirm this action?",confirmText:"OK",cancelText:"No"}}};
  expect(makeReply(c2c,parts(grouped))?.keyboard).toMatchObject({content:{rows:[{buttons:[{group_id:"exclusive-action",render_data:{style:4},
    action:{modal:{content:"Confirm this action?",confirm_text:"OK",cancel_text:"No"}}}]}]}});
  expect(makeReply(group,parts({...grouped,style:3}))?.keyboard).toMatchObject({content:{rows:[{buttons:[{render_data:{style:3}}]}]}});
  for(const invalid of [{...grouped,style:2},{...grouped,label:"x".repeat(11)},{...grouped,action:{...grouped.action,type:"command"}},
    {...grouped,action:{...grouped.action,confirmation:{content:"https://example.com"}}},{...grouped,action:{...grouped.action,confirmation:{content:"Open example.com"}}},
    {...grouped,action:{...grouped.action,confirmation:{content:"x".repeat(41)}}},{...grouped,action:{...grouped.action,confirmation:{content:"Confirm",confirmText:"longer"}}}])
    expect(makeReply(c2c,parts(invalid as QqBotButton))).toBeUndefined();
});

test("documented GIF/WebP/BMP images and Ogg audio upload their original bytes without local URL fetching",async()=>{
  for(const [type,bytes,name,mime]of [
    ["image",Buffer.from("GIF89a1234567"),"image.gif","image/gif"],
    ["image",Buffer.from("RIFF0000WEBPVP8 "),"image.webp","image/webp"],
    ["image",Buffer.from("BM123456789012"),"image.bmp","image/bmp"],
    ["audio",Buffer.from("OggSsynthetic"),"audio.ogg","audio/ogg"],
  ]as const){
    const bodies:Record<string,unknown>[]=[];
    const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
      if(String(input).includes("getAppAccessToken"))return token();const body=jsonBody(init);bodies.push(body);
      return String(input).endsWith("/files")?Response.json({file_info:"uploaded"}):Response.json({id:"receipt"});
    })as typeof fetch;
    const content=makeReply(c2c,[{type,bytes,name}]);expect(content).toBeDefined();
    if(type==="image")expect(content?.image?.mime).toBe(mime);else expect(content?.media?.mime).toBe(mime);
    expect((await new QqBotApi(config,request).reply(c2c,"incoming",1,content!,signal())).status).toBe("accepted");
    expect(bodies[0]).toMatchObject({file_data:bytes.toString("base64"),file_type:type==="image"?1:3});
  }
});

test("current C2C/group link cards map only to explicit msg_type 8 and reject malformed metadata before API",async()=>{
  const card={type:"link-card" as const,title:"Official guide",description:"Synthetic description",url:"https://example.com/article",imageUrl:"https://example.com/cover.png"};
  for(const conversation of [c2c,group]){
    const bodies:Record<string,unknown>[]=[];
    const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
      if(String(input).includes("getAppAccessToken"))return token();bodies.push(jsonBody(init));return Response.json({id:"card-receipt"});
    })as typeof fetch;
    const api=new QqBotApi(config,request),content=makeReply(conversation,[card]);expect(content).toBeDefined();
    expect(await api.reply(conversation,"original",1,content!,signal())).toEqual({status:"accepted",messageId:"card-receipt"});
    expect(bodies[0]).toEqual({msg_type:8,card:{type:"tuwen",content:{title:card.title,description:card.description,url:card.url,pic_url:card.imageUrl}},msg_id:"original",msg_seq:1});
    expect((await api.proactive(conversation,content!,signal())).status).toBe("accepted");expect(bodies[1]).not.toHaveProperty("msg_id");
    expect(bodies[1]).not.toHaveProperty("msg_seq");
  }
  for(const conversation of [guild,dm])expect(makeReply(conversation,[card])).toBeUndefined();
  for(const invalid of [{...card,title:""},{...card,title:"x".repeat(51)},{...card,description:"x".repeat(201)},
    {...card,url:"http://example.com/article"},{...card,imageUrl:"file:///secret"},{...card,url:"https://user:password@example.com"},
    {...card,url:"https://127.0.0.1/private"},{...card,url:"https://example.com/"+"x".repeat(1024)}])expect(makeReply(c2c,[invalid])).toBeUndefined();
  expect(makeReply(c2c,[card,{type:"text",text:"must not disappear"}])).toBeUndefined();
  expect(makeReply(c2c,[card,{type:"markdown",content:"other"}])).toBeUndefined();
});

test("everyone is an explicit guild format, never a fabricated group member",()=>{
  expect(makeReply(guild,[{type:"mention",id:"all"}])?.text).toBe("@everyone");
  expect(makeReply(group,[{type:"mention",id:"all"}])).toBeUndefined();
  expect(makeReply(c2c,[{type:"mention",id:"all"}])).toBeUndefined();
  expect(makeReply(dm,[{type:"mention",id:"all"}])).toBeUndefined();
});

test("plain group text cannot inject reserved mention tags",()=>{expect(makeReply(group,[{type:"text",text:'<qqbot-at-user id="all" /> <@all>'}])?.text).toBe('&lt;qqbot-at-user id="all" /&gt; &lt;@all&gt;');});

test("MPEG Layer III sync is distinguished from AAC ADTS and Layer II without transcoding",()=>{
 for(const second of [0xfb,0xf3,0xe3]){
  const reply=makeReply(group,[{type:"audio",name:"source.mp3",bytes:Uint8Array.from([0xff,second,0x90,0x64])}]);
  expect(reply?.media?.mime).toBe("audio/mpeg");
 }
 for(const second of [0xf1,0xf9,0xfd,0xeb])
  expect(makeReply(group,[{type:"audio",name:"not-mp3.mp3",bytes:Uint8Array.from([0xff,second,0x90,0x64])}])).toBeUndefined();
 expect(makeReply(group,[{type:"audio",name:"source.mp3",bytes:Buffer.from("ID3synthetic")}])?.media?.mime).toBe("audio/mpeg");
});
