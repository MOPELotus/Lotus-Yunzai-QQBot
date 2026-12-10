import {expect,test} from "bun:test";
import {readQqBotMembers} from "./members.ts";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
import {sign} from "node:crypto";
import type {QqBotMessage} from "./protocol.ts";
const signal=()=>new AbortController().signal;
const groupMember=(id:string)=>({member_openid:id,username:"name-"+id,member_role:"member",bot:false});

test("group members follow next_cursor to completion and retain opaque identities without union-ID linking",async()=>{
  const paths:string[]=[];
  const result=await readQqBotMembers({kind:"group",id:"opaque-group"},async path=>{
    paths.push(path);return {status:200,body:paths.length===1?{members:[{...groupMember("member-1"),union_openid:"never-a-QQ-alias"}],next_cursor:"cursor next"}:{members:[groupMember("member-1"),groupMember("member-2")],next_cursor:""}};
  },signal());
  expect(paths).toEqual(["/v2/groups/opaque-group/members","/v2/groups/opaque-group/members?cursor=cursor+next"]);
  expect(result).toMatchObject({status:"complete",membership:{kind:"group",id:"opaque-group"},pages:2,members:[{id:"member-1",name:"name-member-1",role:"member",bot:false},{id:"member-2",name:"name-member-2",role:"member",bot:false}]});
  expect(JSON.stringify(result)).not.toContain("union_openid");expect(JSON.stringify(result)).not.toContain("never-a-QQ-alias");
});

test("guild members ignore short-page termination, de-duplicate cross-page rows and stop only on empty page",async()=>{
  const paths:string[]=[];const row=(id:string,roles=["1"])=>({user:{id,username:"provider-user",bot:false},nick:"member",roles});
  const result=await readQqBotMembers({kind:"guild",id:"guild"},async path=>{
    paths.push(path);return {status:200,body:paths.length===1?[row("9007199254740993",["4"]),row("other",["5"])]:paths.length===2?[row("other",["5"]),row("last",["2"])]:[]};
  },signal());
  expect(paths).toEqual(["/guilds/guild/members?after=0&limit=400","/guilds/guild/members?after=other&limit=400","/guilds/guild/members?after=last&limit=400"]);
  expect(result.status).toBe("complete");expect(result.pages).toBe(3);expect(result.members.map(member=>[member.id,member.role])).toEqual([["9007199254740993","owner"],["other","member"],["last","admin"]]);
  expect(result.members[1]?.roles).toEqual(["5"]);
});

test("member permissions, invalid pages, loops and read budget never masquerade as a full list",async()=>{
  const denied=await readQqBotMembers({kind:"group",id:"group"},async()=>({status:400,body:{err_code:11253}}),signal());
  expect(denied).toMatchObject({status:"rejected",members:[],pages:0,failure:{reason:"permission",code:11253}});
  let calls=0;const partial=await readQqBotMembers({kind:"group",id:"group"},async()=>++calls===1?{status:200,body:{members:[groupMember("proven")],next_cursor:"next"}}:{status:503,body:{}},signal());
  expect(partial).toMatchObject({status:"partial",pages:1,members:[{id:"proven"}]});
  const loop=await readQqBotMembers({kind:"group",id:"group"},async()=>({status:200,body:{members:[groupMember("proven")],next_cursor:"same"}}),signal());
  expect(loop).toMatchObject({status:"partial",pages:2,failure:{reason:"protocol"}});
  const invalid=await readQqBotMembers({kind:"group",id:"group"},async()=>({status:200,body:{members:[groupMember("valid"),{username:"missing ID"}],next_cursor:""}}),signal());
  expect(invalid).toMatchObject({status:"unknown",members:[],pages:0});
  calls=0;const bounded=await readQqBotMembers({kind:"group",id:"group"},async()=>({status:200,body:{members:[groupMember("member-"+(++calls))],next_cursor:"page-"+calls}}),signal());
  expect(bounded).toMatchObject({status:"partial",pages:100,failure:{reason:"limit"}});expect(bounded.members).toHaveLength(100);
  const c=new AbortController();c.abort();let requests=0;expect(await readQqBotMembers({kind:"group",id:"group"},async()=>{requests++;throw Error("must not request");},c.signal)).toMatchObject({status:"rejected",failure:{reason:"cancelled"}});expect(requests).toBe(0);
});

test("gateway exposes member and management reads only for explicit operator permission and current observed scope",async()=>{
  const config={instance:"directory",appId:"123",appSecret:"synthetic-directory",transport:"webhook" as const,members:true,scopeOperations:["group.info"] as const};
  const paths:string[]=[];const request=(async(input:URL|RequestInfo)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    expect(url.hostname).toBe("api.bot.qq.com");paths.push(url.pathname);
    if(url.pathname.endsWith("/members"))return Response.json({members:[groupMember("actor")],next_cursor:""});
    return Response.json({group_openid:"group",group_name:"Synthetic group",group_member_num:1});
  })as typeof fetch;
  const gateway=createQqBotGateway(config,{request}),c=new AbortController();let message:QqBotMessage|undefined;
  const running=gateway.start(async incoming=>{message=incoming;},c.signal);
  try{
    const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:"GROUP_AT_MESSAGE_CREATE",d:{id:"directory-command",timestamp:new Date().toISOString(),group_openid:"group",author:{member_openid:"actor"},content:"members"}});
    await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
    for(let i=0;i<100&&!message;i++)await Bun.sleep(1);expect(message).toBeDefined();const route={...message!,replyTo:message!.messageId};
    expect(await gateway.listMembers({...route,replyTo:"unknown"},c.signal)).toMatchObject({status:"rejected",members:[]});expect(paths).toHaveLength(0);
    expect(await gateway.listMembers(route,c.signal)).toMatchObject({status:"complete",scope:message!.scope,conversation:message!.conversation,membership:{kind:"group",id:"group"},members:[{id:"actor"}]});
    expect(await gateway.scopeOperation(route,{type:"group.info"},c.signal)).toMatchObject({status:"ok",data:{group_openid:"group",group_name:"Synthetic group"}});
    expect(await gateway.scopeOperation(route,{type:"group.remove-members",members:["actor"]},c.signal)).toEqual({status:"unsupported"});
    expect(await gateway.scopeOperation({...route,scope:{...route.scope,instance:"other"}},{type:"group.info"},c.signal)).toMatchObject({status:"rejected"});
    expect(paths).toEqual(["/v2/groups/group/members","/v2/groups/group/info"]);
    c.abort();expect((await gateway.listMembers(route,c.signal)).status).toBe("rejected");expect((await gateway.scopeOperation(route,{type:"group.info"},c.signal)).status).toBe("rejected");
  }finally{c.abort();await running;}
});

test("guild and DM member enumeration uses only the observed source guild, never a private session ID or claimed other guild",async()=>{
  const config={instance:"guild-directory",appId:"123",appSecret:"synthetic-guild-directory",transport:"webhook" as const,members:true,guild:"public" as const,guildDirect:true};
  const requests:string[]=[];const request=(async(input:URL|RequestInfo)=>{
    const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic-access",expires_in:7200});
    requests.push(url.pathname+url.search);return Response.json([]);
  })as typeof fetch;
  const gateway=createQqBotGateway(config,{request}),c=new AbortController();let message:QqBotMessage|undefined;
  const running=gateway.start(async incoming=>{message=incoming;},c.signal);
  const deliver=async(type:string,d:Record<string,unknown>)=>{
    message=undefined;const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:type,d:{...d,timestamp:new Date().toISOString(),content:"members",author:{id:"opaque-guild-user"}}});
    await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}));
    for(let i=0;i<100&&!message;i++)await Bun.sleep(1);expect(message).toBeDefined();return {...message!,replyTo:message!.messageId};
  };
  try{
    for(const [type,fields]of [["AT_MESSAGE_CREATE",{id:"channel-command",guild_id:"source-guild",channel_id:"text-channel"}],
      ["DIRECT_MESSAGE_CREATE",{id:"dm-command",guild_id:"private-session",src_guild_id:"source-guild"}]]as const){
      const route=await deliver(type,fields);const result=await gateway.listMembers(route,c.signal);
      expect(result).toMatchObject({status:"complete",membership:{kind:"guild",id:"source-guild"},members:[]});
      expect(await gateway.listMembers({...route,conversation:{...route.conversation,parentId:"claimed-other"}},c.signal)).toMatchObject({status:"rejected"});
    }
    const unknownSource=await deliver("DIRECT_MESSAGE_CREATE",{id:"no-source-dm",guild_id:"private-session"});
    expect(await gateway.listMembers(unknownSource,c.signal)).toMatchObject({status:"unsupported"});
    expect(requests).toEqual(["/guilds/source-guild/members?after=0&limit=400","/guilds/source-guild/members?after=0&limit=400"]);
  }finally{c.abort();await running;}
});
