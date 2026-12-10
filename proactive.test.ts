import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import {parseQqBotConfig,type QqBotConversation,type QqBotMessage,type QqBotProactiveTarget} from "./protocol.ts";

async function fixture(scene:QqBotConversation["transportKind"]="group", enabled=true, result:{status?:number;code?:number;network?:boolean;tokenStatus?:number;tokenNetwork?:boolean}={}){
  const config={instance:"notify",appId:"123",appSecret:"synthetic-notification",transport:"webhook" as const,guild:"public" as const,guildDirect:true,
    ...(enabled&&{proactive:[scene]})};
  const posts:{path:string;body:unknown}[]=[];let tokenCalls=0;
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken")){tokenCalls++;if(result.tokenNetwork)throw Error("synthetic token network lost");return Response.json({access_token:"synthetic-access",expires_in:7200},{status:result.tokenStatus??200});}
    expect(init?.method).toBe("POST");const body=init?.body instanceof FormData?init.body:JSON.parse(String(init?.body));posts.push({path:url.pathname,body});
    if(result.network)throw Error("synthetic transport lost");
    return Response.json({...((url.pathname.endsWith("/files"))?{file_info:"synthetic-file-info"}:{id:"actual-receipt"}),...(result.code!==undefined&&{code:result.code})},{status:result.status??200});
  }) as typeof fetch;
  const gateway=createQqBotGateway(config,{request});const c=new AbortController();let message:QqBotMessage|undefined;
  const running=gateway.start(async incoming=>{message=incoming;},c.signal);
  const types={group:"GROUP_AT_MESSAGE_CREATE",c2c:"C2C_MESSAGE_CREATE",guild:"AT_MESSAGE_CREATE",dm:"DIRECT_MESSAGE_CREATE"};
  const fields={group:{group_openid:"group",author:{member_openid:"actor"}},c2c:{author:{user_openid:"actor"}},guild:{guild_id:"guild",channel_id:"channel",author:{id:"actor"}},dm:{guild_id:"direct",author:{id:"actor"}}};
  const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:types[scene],d:{id:"explicit-subscription-command",timestamp:new Date().toISOString(),content:"subscribe",...fields[scene]}});
  await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,
    "x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
  for(let i=0;i<100&&!message;i++)await Bun.sleep(1);expect(message).toBeDefined();
  const route={...message!,replyTo:message!.messageId};
  return {config,gateway,c,route,posts,request,tokens:()=>tokenCalls,async close(){c.abort();await running;}};
}

test("proactive defaults disabled and only an observed original route can mint a target",async()=>{
  const disabled=await fixture("group",false),enabled=await fixture();
  try{
    expect(disabled.gateway.createProactiveTarget(disabled.route)).toBeUndefined();
    expect(enabled.gateway.createProactiveTarget({...enabled.route,replyTo:"unknown"})).toBeUndefined();
    expect(enabled.gateway.createProactiveTarget({...enabled.route,scope:{...enabled.route.scope,account:"999"}})).toBeUndefined();
    expect(enabled.gateway.createProactiveTarget(enabled.route)?.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(disabled.posts).toHaveLength(0);expect(enabled.posts).toHaveLength(0);expect(enabled.tokens()).toBe(0);
    for(const proactive of [["group","group"],["unknown"],"group"])
      expect(()=>parseQqBotConfig({...enabled.config,proactive})).toThrow();
  }finally{await disabled.close();await enabled.close();}
});

test("all four proactive routes omit invented passive IDs and return real receipts",async()=>{
  const paths={group:"/v2/groups/group/messages",c2c:"/v2/users/actor/messages",guild:"/channels/channel/messages",dm:"/dms/direct/messages"};
  for(const scene of ["c2c","group","guild","dm"]as const){
    const f=await fixture(scene);
    try{
      const target=f.gateway.createProactiveTarget(f.route)!;expect(target).toBeDefined();
      expect(await f.gateway.sendProactive(target,[{type:"text",text:"scheduled result"}],f.c.signal)).toEqual({status:"accepted",messageId:"actual-receipt"});
      expect(f.posts).toEqual([{path:paths[scene],body:{content:"scheduled result",...(["c2c","group"].includes(scene)&&{msg_type:0})}}]);
      const body=f.posts[0]!.body;expect(JSON.stringify(body)).not.toContain('"msg_id"');expect(JSON.stringify(body)).not.toContain('"event_id"');expect(JSON.stringify(body)).not.toContain('"msg_seq"');
      expect(JSON.stringify(body)).not.toContain('"is_wakeup"');
    }finally{await f.close();}
  }
});

test("proactive media uses bounded upload and multipart without passive identifiers",async()=>{
  const audio=await fixture("c2c"),image=await fixture("dm");
  try{
    expect((await audio.gateway.sendProactive(audio.gateway.createProactiveTarget(audio.route)!,[{type:"audio",bytes:Buffer.from("#!SILK_V3synthetic"),name:"audio.silk"}],audio.c.signal)).status).toBe("accepted");
    expect(audio.posts.at(-1)?.body).toEqual({content:" ",msg_type:7,media:{file_info:"synthetic-file-info"}});
    expect((await image.gateway.sendProactive(image.gateway.createProactiveTarget(image.route)!,[{type:"image",bytes:Uint8Array.from([137,80,78,71,13,10,26,10,0]),name:"image.png"}],image.c.signal)).status).toBe("accepted");
    const form=image.posts[0]!.body as FormData;expect(form.has("file_image")).toBe(true);expect(form.has("msg_id")).toBe(false);
  }finally{await audio.close();await image.close();}
});

test("target proof binds conversation and realm, persists across restart, and respects current operator gate",async()=>{
  const f=await fixture();let target:QqBotProactiveTarget;
  try{
    target=JSON.parse(JSON.stringify(f.gateway.createProactiveTarget(f.route)!));
    for(const changed of [{...target,token:"x".repeat(43)},{...target,conversation:{...target.conversation,id:"other"}},
      {...target,scope:{...target.scope,instance:"other"}},{...target,scope:{...target.scope,account:"999"}}])
      expect((await f.gateway.sendProactive(changed,[{type:"text",text:"must not send"}],f.c.signal)).status).toBe("rejected");
    expect(f.posts).toHaveLength(0);
  }finally{await f.close();}
  const restart=createQqBotGateway(f.config,{request:f.request}),stop=new AbortController();const running=restart.start(async()=>{},stop.signal);
  try{
    expect(restart.createProactiveTarget(f.route)).toBeUndefined();
    expect(await restart.sendProactive(target!,[{type:"text",text:"after restart"}],stop.signal)).toMatchObject({status:"accepted",messageId:"actual-receipt"});
  }finally{stop.abort();await running;}
  const disabled=createQqBotGateway({...f.config,proactive:[]},{request:f.request}),off=new AbortController();const offline=disabled.start(async()=>{},off.signal);
  try{
    expect((await disabled.sendProactive(target!,[{type:"text",text:"disabled"}],off.signal)).status).toBe("unsupported");
    off.abort();expect((await disabled.sendProactive(target!,[{type:"text",text:"cancelled"}],off.signal)).status).toBe("rejected");
    expect(f.posts).toHaveLength(1);
  }finally{off.abort();await offline;}
});

test("proactive authorization, throttling and uncertain transport retain accurate stages without replay",async()=>{
  const cases=[
    [{status:400,code:40034105},"rejected","permission","send",400,40034105],
    [{status:429,code:40034100},"rejected","rate-limit","send",429,40034100],
    [{status:503},"unknown","server","send",503,undefined],
    [{network:true},"unknown","network","send",undefined,undefined],
    [{tokenStatus:401},"rejected","authentication","authentication",401,undefined],
    [{tokenStatus:429},"rejected","rate-limit","authentication",429,undefined],
    [{tokenNetwork:true},"unknown","network","authentication",undefined,undefined],
    [{status:200,code:304023},"unknown","pending-audit","send",200,304023],
  ]as const;
  for(const [options,status,reason,stage,httpStatus,code]of cases){
    const f=await fixture("group",true,options);
    try{
      expect(await f.gateway.sendProactive(f.gateway.createProactiveTarget(f.route)!,[{type:"text",text:"notification"}],f.c.signal)).toEqual({status,
        failure:{stage,reason,...(httpStatus!==undefined&&{httpStatus}),...(code!==undefined&&{code})}});
      expect(f.posts).toHaveLength("tokenStatus" in options || "tokenNetwork" in options ? 0 : 1);expect(f.tokens()).toBe(1);
    }finally{await f.close();}
  }
});

test("signed durable targets permit only configured member revalidation after restart, never management writes",async()=>{
  const first=await fixture("group");let target:QqBotProactiveTarget;
  try{target=JSON.parse(JSON.stringify(first.gateway.createProactiveTarget(first.route)!));}finally{await first.close();}
  const requests:{path:string;method?:string}[]=[];let role="admin";
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    requests.push({path:url.pathname,method:init?.method});return Response.json({member_openid:"actor",member_role:role,bot:false});
  })as typeof fetch;
  const gateway=createQqBotGateway({...first.config,scopeOperations:["group.member","group.remove-members"]},{request}),c=new AbortController();
  const running=gateway.start(async()=>{},c.signal);
  try{
    expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toEqual({status:"ok",data:{member_openid:"actor",member_role:"admin",bot:false}});
    role="member";expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toMatchObject({status:"ok",data:{member_role:"member"}});
    role="unknown-role";expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toMatchObject({status:"unknown"});
    expect(await gateway.readMemberFromTarget({...target!,conversation:{...target!.conversation,id:"other-group"}},"actor",c.signal)).toMatchObject({status:"rejected"});
    expect(await gateway.readMemberFromTarget({...target!,scope:{...target!.scope,instance:"other"}},"actor",c.signal)).toMatchObject({status:"rejected"});
    expect(await gateway.readMemberFromTarget(target!,{type:"group.remove-members",members:["actor"]} as unknown as string,c.signal)).toMatchObject({status:"rejected"});
    expect(await gateway.scopeOperation({...target!,replyTo:"old-expired-message"},{type:"group.remove-members",members:["actor"]},c.signal)).toMatchObject({status:"rejected"});
    expect(requests).toEqual(Array.from({length:3},()=>({path:"/v2/groups/group/members/actor",method:"GET"})));
    c.abort();expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toMatchObject({status:"rejected"});expect(requests).toHaveLength(3);
  }finally{c.abort();await running;}
  const disabled=createQqBotGateway({...first.config,scopeOperations:[]},{request}),off=new AbortController();const waiting=disabled.start(async()=>{},off.signal);
  try{expect(await disabled.readMemberFromTarget(target!,"actor",off.signal)).toEqual({status:"unsupported"});expect(requests).toHaveLength(3);}
  finally{off.abort();await waiting;}
});

test("durable guild member proof retains the signed source guild and preserves actual role changes",async()=>{
  const first=await fixture("guild");let target:QqBotProactiveTarget;
  try{target=JSON.parse(JSON.stringify(first.gateway.createProactiveTarget(first.route)!));}finally{await first.close();}
  const paths:string[]=[];let roles=["2"];
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    expect(init?.method).toBe("GET");paths.push(url.pathname);return Response.json({user:{id:"actor",username:"Synthetic"},roles});
  })as typeof fetch;
  const gateway=createQqBotGateway({...first.config,scopeOperations:["guild.member"]},{request}),c=new AbortController();const running=gateway.start(async()=>{},c.signal);
  try{
    expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toMatchObject({status:"ok",data:{user:{id:"actor"},roles:["2"]}});
    roles=["1"];expect(await gateway.readMemberFromTarget(target!,"actor",c.signal)).toMatchObject({status:"ok",data:{roles:["1"]}});
    expect(await gateway.readMemberFromTarget({...target!,conversation:{kind:"channel",transportKind:"guild",id:target!.conversation.id,parentId:"other-guild"}},"actor",c.signal)).toMatchObject({status:"rejected"});
    expect(paths).toEqual(["/guilds/guild/members/actor","/guilds/guild/members/actor"]);
  }finally{c.abort();await running;}
});
