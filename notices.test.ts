import {expect,test} from "bun:test";
import {sign} from "node:crypto";
import {parseQqBotNotice,noticeGroupNames} from "./notices.ts";
import {parseQqBotConfig,qqBotIntents,type QqBotMessage} from "./protocol.ts";
import {createQqBotGateway} from "./host.ts";
import {webhookKeys} from "./webhook.ts";
const config={instance:"notice",appId:"123",appSecret:"synthetic-notices",transport:"webhook" as const,guild:"public" as const,
 noticeGroups:noticeGroupNames,proactive:["group" as const]};
test("typed notices preserve actual scope without union IDs, fictitious channel or event time",()=>{
 const member=parseQqBotNotice("GUILD_MEMBER_UPDATE",{guild_id:"g",user:{id:"u",username:"name",union_openid:"secret"},nick:"nick",roles:["2"],joined_at:"2020-01-01"},config,"wire-id")!;
 expect(member).toMatchObject({type:"GUILD_MEMBER_UPDATE",guildId:"g",subjectId:"u",name:"nick",roles:["2"],eventId:"wire-id"});
 expect(member.timestamp).toBeUndefined();expect(member.conversation).toBeUndefined();expect(JSON.stringify(member)).not.toContain("secret");
 expect(parseQqBotNotice("GUILD_DELETE",{id:"g",name:"gone",joined_at:"2020"},config)?.conversation).toBeUndefined();
 expect(parseQqBotNotice("CHANNEL_DELETE",{id:"voice",guild_id:"g",type:2},config)?.conversation).toBeUndefined();
 expect(parseQqBotNotice("CHANNEL_CREATE",{id:"text",guild_id:"g",type:0},config)?.conversation).toEqual({kind:"channel",transportKind:"guild",id:"text",parentId:"g"});
 const leave=parseQqBotNotice("GROUP_MEMBER_REMOVE",{group_openid:"g",member_openid:"u",user_openid:"not-an-operator",timestamp:100},config)!;
 expect(leave.subjectId).toBe("u");expect(leave.operatorId).toBeUndefined();expect(leave.eventId).toBeUndefined();
 expect(parseQqBotNotice("FRIEND_ADD",{openid:"u",timestamp:100,author:{union_openid:"secret"}},config)?.conversation).toEqual({kind:"private",transportKind:"c2c",id:"u"});
 expect(parseQqBotNotice("GROUP_MEMBER_ADD",{application_id:"other",group_openid:"g",member_openid:"u"},config)).toBeUndefined();
 expect(parseQqBotNotice("REACTION_ADD",{},config)).toBeUndefined();
});
test("join applications keep already-approved strategy and verification separate from pending state",()=>{
 const n=parseQqBotNotice("GROUP_JOIN_REQUEST",{group_openid:"g",member_openid:"u",join_request_id:"r",apply_at:"2026-12-10T12:00:00Z",username:"name",apply_source:"invited",invited_by:"inviter",risk_tips:"risk",verify_info:{method:"admin_review_qa",review_qa_list:[{question:"q",answer:"a"}]},auto_approved:{strategy_id:"strategy"},union_openid:"secret"},config)!;
 expect(n.request).toMatchObject({id:"r",appliedAt:"2026-12-10T12:00:00Z",autoApproved:{strategyId:"strategy"},verification:{method:"admin_review_qa",questions:[{question:"q",answer:"a"}]}});
 expect(n.timestamp).toBeUndefined();expect(JSON.stringify(n)).not.toContain("secret");
 expect(parseQqBotNotice("GROUP_JOIN_REQUEST",{group_openid:"g",member_openid:"u"},config)).toBeUndefined();
});
test("notice intent categories are explicit, validated and add native subscription bits",()=>{
 expect(qqBotIntents({...config,groupAndPrivate:false,guild:"off",noticeGroups:["group-members"]})).toBe(1<<24);
 expect(qqBotIntents({...config,groupAndPrivate:false,guild:"off",noticeGroups:["guild-lifecycle","guild-members"]})).toBe(3);
 for(const noticeGroups of [["unknown"],["group-members","group-members"],"group-members"])
  expect(()=>parseQqBotConfig({...config,noticeGroups})).toThrow();
});

test("signed webhook notices are deduplicated, opt-in, and immediately revoke old reply/proactive capabilities",async()=>{
 const notices:unknown[]=[],posts:string[]=[],messages:QqBotMessage[]=[];
 const request=(async(input:URL|RequestInfo)=>{const url=new URL(String(input));if(url.pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});posts.push(url.pathname);return Response.json({id:"receipt"});}) as typeof fetch;
 const gateway=createQqBotGateway(config,{request,onNotice:n=>{notices.push(n);}}),controller=new AbortController();const running=gateway.start(async m=>{messages.push(m);},controller.signal);
 const emit=async(type:string,d:unknown,id?:string)=>{const ts=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({op:0,t:type,d,...(id&&{id})});expect((await gateway.handleWebhook(new Request("http://localhost/",{method:"POST",body:raw,headers:{"x-bot-appid":config.appId,"x-signature-timestamp":ts,"x-signature-ed25519":sign(null,Buffer.from(ts+raw),webhookKeys(config.appSecret).privateKey).toString("hex")}}))).status).toBe(200);await Bun.sleep(1);};
 const message=(id:string)=>({id,timestamp:new Date().toISOString(),group_openid:"g",author:{member_openid:"u"},content:"subscribe"});
 try{
  await emit("GROUP_AT_MESSAGE_CREATE",message("m"));const route={...messages[0]!,replyTo:"m"},target=gateway.createProactiveTarget(route)!;expect(target).toBeDefined();
  await emit("GROUP_MEMBER_ADD",{group_openid:"g",member_openid:"u",timestamp:100},"outer");await emit("GROUP_MEMBER_ADD",{group_openid:"g",member_openid:"u",timestamp:100},"outer");expect(notices).toHaveLength(1);
  await emit("GROUP_MSG_REJECT",{group_openid:"g",op_member_openid:"u",timestamp:101},"reject");
  expect((await gateway.sendProactive(target,[{type:"text",text:"no"}],controller.signal)).status).toBe("rejected");expect((await gateway.send(route,[{type:"text",text:"stale"}],controller.signal)).status).toBe("rejected");
  await emit("GROUP_AT_MESSAGE_CREATE",message("new"));expect(gateway.createProactiveTarget({...messages[1]!,replyTo:"new"})).toBeUndefined();
  await emit("GROUP_MSG_RECEIVE",{group_openid:"g",op_member_openid:"u",timestamp:102},"receive");expect((await gateway.sendProactive(target,[{type:"text",text:"existing-consent"}],controller.signal)).status).toBe("accepted");
  await emit("GROUP_DEL_ROBOT",{group_openid:"g",op_member_openid:"u",timestamp:103},"delete");expect((await gateway.sendProactive(target,[{type:"text",text:"gone"}],controller.signal)).status).toBe("rejected");expect(posts).toHaveLength(1);
 }finally{controller.abort();await running;}
 const off=createQqBotGateway({...config,noticeGroups:[]},{onNotice:n=>{notices.push(n);}}),stop=new AbortController();const run=off.start(async()=>{},stop.signal);
 try{expect(notices).toHaveLength(4);}finally{stop.abort();await run;}
});
