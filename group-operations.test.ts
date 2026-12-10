import {expect,test} from "bun:test";
import {groupOperationNames,runGroupOperation,type QqBotGroupOperation,type QqBotGroupOperationRequest} from "./group-operations.ts";
const signal=()=>new AbortController().signal;
const at=(seconds:number)=>new Date(Date.now()+seconds*1000).toISOString();
const pageUser={member_openid:"member",username:"Synthetic member"};
function fake(body:unknown={},status=200){
 const calls:{path:string;method:string;body?:Readonly<Record<string,unknown>>}[]=[];
 const request:QqBotGroupOperationRequest=async(path,method,_signal,input)=>{calls.push({path,method,...(input!==undefined&&{body:input})});return {status,body};};
 return {calls,request};
}

test("explicit group read operations use exact documented routes, bounded query parameters and opaque member IDs",async()=>{
 const cases:[QqBotGroupOperation,unknown,string][]=[
  [{type:"group.info"},{group_openid:"group",group_name:"Synthetic group",group_member_num:3},"/v2/groups/group/info"],
  [{type:"group.bot-state"},{member_openid:"bot",member_role:"admin",allow_proactive_msg:false,joined_at:at(-60)},"/v2/groups/group/bot_state"],
  [{type:"group.member",memberId:"opaque/member"},{member_openid:"opaque/member",member_role:"member",username:"Synthetic",bot:false},"/v2/groups/group/members/opaque%2Fmember"],
  [{type:"group.mute-status"},{global_rule:{mode:"none"},members:[]},"/v2/groups/group/restrict_chat_setting"],
  [{type:"group.join-requests",cursor:"cursor/+=",limit:50},{list:[{...pageUser,join_request_id:"request"}],next_cursor:"next"},"/v2/groups/group/join_request_list?cursor=cursor%2F%2B%3D&limit=50"],
  [{type:"group.blacklist",cursor:"",limit:100},{users:[pageUser],next_cursor:""},"/v2/groups/group/member_blacklist?cursor=&limit=100"],
 ];
 for(const [operation,body,path] of cases){const f=fake(body);expect(await runGroupOperation("group",operation,f.request,signal())).toEqual({status:"ok",data:body});expect(f.calls).toEqual([{path,method:"GET"}]);}
 expect(groupOperationNames).toHaveLength(10);
});

test("mute and approval writes map only explicit fields with no extra blacklist, history deletion or whole-group mutation",async()=>{
 const first=at(3600),second=at(7200);const cases:[QqBotGroupOperation,string,Readonly<Record<string,unknown>>][]=[
  [{type:"group.mute-members",members:[{op:"add",memberId:"one",expiresAt:first},{op:"update",memberId:"two",expiresAt:second},{op:"del",memberId:"three",expiresAt:""}]},
   "/v2/groups/group/restrict_chat_setting",{members:[{op:"add",member_openid:"one",mute_expire_at:first},{op:"update",member_openid:"two",mute_expire_at:second},{op:"del",member_openid:"three",mute_expire_at:""}]}],
  [{type:"group.approve-join",memberId:"member",action:"approve",requestId:"observed-request"},"/v2/groups/group/approval_join_request/member",{op:"approve",join_request_id:"observed-request"}],
  [{type:"group.approve-join",memberId:"member",action:"decline",requestId:"observed-request",reason:"Synthetic decline",addToBlacklist:true},"/v2/groups/group/approval_join_request/member",{op:"decline",join_request_id:"observed-request",reject_reason:"Synthetic decline",add_to_member_blacklist:true}],
 ];
 for(const [operation,path,body]of cases){const f=fake({});expect(await runGroupOperation("group",operation,f.request,signal())).toEqual({status:"ok",data:{}});expect(f.calls).toEqual([{path,method:"POST",body}]);}
 const f=fake(undefined,204);expect((await runGroupOperation("group",{type:"group.approve-join",memberId:"member",action:"approve"},f.request,signal())).status).toBe("ok");
 expect(f.calls[0]?.body).toEqual({op:"approve"});
});

test("blacklist and removal require explicit server results and preserve target-level partial failures",async()=>{
 const blacklist:QqBotGroupOperation={type:"group.set-blacklist",action:"del",members:["one","two"]};
 const complete=fake({fail_openids:[]});expect(await runGroupOperation("group",blacklist,complete.request,signal())).toEqual({status:"ok",data:{fail_openids:[]}});
 expect(complete.calls).toEqual([{path:"/v2/groups/group/member_blacklist",method:"POST",body:{op:"del",member_openids:["one","two"]}}]);
 const partial=fake({fail_openids:["two"]});expect(await runGroupOperation("group",blacklist,partial.request,signal())).toEqual({status:"partial",data:{fail_openids:["two"]}});
 expect((await runGroupOperation("group",blacklist,fake({fail_openids:["one","two"]}).request,signal())).status).toBe("rejected");
 expect((await runGroupOperation("group",blacklist,fake({}).request,signal())).status).toBe("unknown");
 expect((await runGroupOperation("group",blacklist,fake({fail_openids:["other"]}).request,signal())).status).toBe("unknown");
 const remove:QqBotGroupOperation={type:"group.remove-members",members:["one","two"]};const removed=fake({remove_members_result:"success"});
 expect((await runGroupOperation("group",remove,removed.request,signal())).status).toBe("ok");expect(removed.calls).toEqual([{path:"/v2/groups/group/batch_remove_members",method:"POST",body:{member_openids:["one","two"]}}]);
 expect(await runGroupOperation("group",remove,fake({remove_members_result:"success",fail_openids:["two"]}).request,signal())).toEqual({status:"partial",data:{remove_members_result:"success",fail_openids:["two"]}});
 for(const body of [{},{remove_members_result:"failed"},{remove_members_result:"success",fail_openids:["other"]}])expect((await runGroupOperation("group",remove,fake(body).request,signal())).status).toBe("unknown");
});

test("invalid fields, duplicate recipients, oversized batches and invalid or excessive mute expiry produce no requests",async()=>{
 const f=fake();const invalid:unknown[]=[
  {type:"unknown"},{type:"group.info",other:true},{type:"group.member",memberId:".."},{type:"group.join-requests",limit:51},{type:"group.blacklist",limit:101},
  {type:"group.join-requests",cursor:"bad\nvalue"},{type:"group.set-blacklist",action:"add",members:[]},{type:"group.remove-members",members:["one","one"]},
  {type:"group.remove-members",members:Array.from({length:21},(_,i)=>"member"+i)},{type:"group.remove-members",members:["one"],delete_history:true},
  {type:"group.mute-members",members:[{op:"add",memberId:"one"}]},{type:"group.mute-members",members:[{op:"update",memberId:"one",expiresAt:at(31*86400)}]},
  {type:"group.mute-members",members:[{op:"add",memberId:"one",expiresAt:at(-1)}]},{type:"group.mute-members",members:[{op:"add",memberId:"one",expiresAt:"2026-12-10"}]},
  {type:"group.mute-members",members:[{op:"del",memberId:"one",expiresAt:at(60)}]},{type:"group.mute-members",members:[{op:"del",memberId:"one"},{op:"del",memberId:"one"}]},
  {type:"group.mute-members",members:[{op:"del",memberId:"one"}],global_rule:{mode:"always"}},
  {type:"group.approve-join",memberId:"one",action:"approve",addToBlacklist:false},{type:"group.approve-join",memberId:"one",action:"approve",reason:"ignored"},
  {type:"group.approve-join",memberId:"one",action:"decline",requestId:"request\ninvalid"},
 ];
 for(const operation of invalid)expect((await runGroupOperation("group",operation as QqBotGroupOperation,f.request,signal())).status).toBe("unsupported");
 expect((await runGroupOperation("..",{type:"group.info"},f.request,signal())).status).toBe("unsupported");expect(f.calls).toHaveLength(0);
 const max=fake({remove_members_result:"success"});expect((await runGroupOperation("group",{type:"group.remove-members",members:Array.from({length:20},(_,i)=>"member"+i)},max.request,signal())).status).toBe("ok");
});

test("malformed or cross-target read data never becomes a successful scoped operation",async()=>{
 for(const [operation,body]of [
  [{type:"group.info"},{group_openid:"other",group_name:"name",group_member_num:1}],
  [{type:"group.member",memberId:"one"},{member_openid:"other",member_role:"admin",username:"other"}],
  [{type:"group.member",memberId:"one"},{member_openid:"one",member_role:"owner",username:"one",bot:"yes"}],
  [{type:"group.bot-state"},{member_openid:"bot",member_role:"admin"}],
  [{type:"group.join-requests"},{list:[{...pageUser}],next_cursor:""}],
  [{type:"group.blacklist"},{users:[pageUser],next_cursor:{}}],
  [{type:"group.mute-status"},{global_rule:{mode:"none"},members:[{member_openid:"one",mute_expire_at:"bad"}]}],
 ]as const)expect((await runGroupOperation("group",operation,fake(body).request,signal())).status).toBe("unknown");
 expect((await runGroupOperation("group",{type:"group.approve-join",memberId:"one",action:"approve"},fake({unexpected:"not acknowledgement"}).request,signal())).status).toBe("unknown");
});

test("permission, authentication, provider errors, limits and uncertain failures retain classifications without retry",async()=>{
 for(const [status,body,expected,reason]of [[200,{err_code:11253},"rejected","permission"],[403,{},"rejected","permission"],
  [401,{},"rejected","authentication"],[429,{},"rejected","rate-limit"],[200,{err_code:40103012},"rejected","permission"],
  [200,{err_code:40011028},"rejected","provider"],[503,{},"unknown","server"],[408,{},"unknown","timeout"],
  [202,{},"unknown","pending"]]as const){const f=fake(body,status);const result=await runGroupOperation("group",{type:"group.remove-members",members:["one"]},f.request,signal());
  expect(result.status).toBe(expected);expect("failure" in result&&result.failure?.reason).toBe(reason);expect(f.calls).toHaveLength(1);}
 let calls=0;const result=await runGroupOperation("group",{type:"group.info"},async()=>{calls++;throw Error("sensitive-provider-detail");},signal());
 expect(result).toMatchObject({status:"unknown",failure:{reason:"network"}});expect(calls).toBe(1);expect(JSON.stringify(result)).not.toContain("sensitive-provider-detail");
});

test("abort before a write rejects without calling and abort after request start returns unknown promptly with no replay",async()=>{
 const before=new AbortController();before.abort();const f=fake({remove_members_result:"success"});
 expect((await runGroupOperation("group",{type:"group.remove-members",members:["one"]},f.request,before.signal)).status).toBe("rejected");expect(f.calls).toHaveLength(0);
 const after=new AbortController();let calls=0,resolve:(value:{status:number;body:unknown})=>void=()=>{};
 const pending=new Promise<{status:number;body:unknown}>(done=>{resolve=done;});
 const operation=runGroupOperation("group",{type:"group.remove-members",members:["one"]},async()=>{calls++;return pending;},after.signal);
 after.abort();expect(await operation).toEqual({status:"unknown",failure:{stage:"operation",reason:"cancelled"}});resolve({status:200,body:{remove_members_result:"success"}});expect(calls).toBe(1);
});

test("scoped group read API limits stop the thirty-first per-endpoint call without network or any write",async()=>{
 const {QqBotApi}=await import("./api.ts");let reads=0;
 const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
  if(new URL(String(input)).pathname.includes("getAppAccessToken"))return Response.json({access_token:"synthetic",expires_in:7200});reads++;expect(init?.method).toBe("GET");return Response.json({member_openid:"issuer",member_role:"admin"});
 })as typeof fetch;
 const api=new QqBotApi({instance:"limit",appId:"123",appSecret:"synthetic"},request),c={kind:"group",transportKind:"group",id:"g"}as const;
 for(let i=0;i<30;i++)expect((await api.scopeOperation(c,{type:"group.member",memberId:"issuer"},new AbortController().signal)).status).toBe("ok");
 expect(await api.scopeOperation(c,{type:"group.member",memberId:"issuer"},new AbortController().signal)).toEqual({status:"rejected",failure:{stage:"operation",reason:"rate-limit"}});expect(reads).toBe(30);
});
