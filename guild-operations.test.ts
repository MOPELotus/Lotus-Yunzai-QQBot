import {expect,test}from"bun:test";
import {runGuildOperation,guildOperationNames,type QqBotGuildOperation,type QqBotGuildOperationRequest}from"./guild-operations.ts";
const signal=()=>new AbortController().signal;
const execute=async(input:QqBotGuildOperation,response:{status:number;body:unknown}={status:204,body:undefined},channel:string|undefined|null="channel")=>{
  const calls:{path:string;method:string;body:unknown}[]=[];
  const request:QqBotGuildOperationRequest=async(path,method,_signal,body)=>{calls.push({path,method,body});return response;};
  return{result:await runGuildOperation("guild",channel??undefined,input,request,signal()),calls};
};
test("guild read contracts preserve opaque IDs and validate provider scope",async()=>{
  const cases:[QqBotGuildOperation,unknown,string][]=[
    [{type:"guild.info"},{id:"guild",member_count:12},"/guilds/guild"],
    [{type:"guild.channels"},[{id:"channel",guild_id:"guild"}],"/guilds/guild/channels"],
    [{type:"guild.member",memberId:"opaque-member"},{user:{id:"opaque-member"},roles:["2"]},"/guilds/guild/members/opaque-member"],
    [{type:"guild.roles"},{guild_id:"guild",roles:[{id:"2",name:"admin"}]},"/guilds/guild/roles"],
    [{type:"guild.pins"},{guild_id:"guild",channel_id:"channel",message_ids:["message"]},"/channels/channel/pins"],
  ];
  for(const[input,data,path]of cases){const r=await execute(input,{status:200,body:data});expect(r.result).toEqual({status:"ok",data});expect(r.calls).toEqual([{path,method:"GET",body:undefined}]);}
  expect((await execute({type:"guild.member",memberId:"one"},{status:200,body:{user:{id:"other"},roles:["2"]}})).result.status).toBe("unknown");
  expect((await execute({type:"guild.channels"},{status:200,body:[{id:"channel",guild_id:"other"}]})).result.status).toBe("unknown");
  expect(guildOperationNames).toHaveLength(18);
});
test("mute operations send one exact write and batch results preserve actual successful subset",async()=>{
  for(const[input,path,body]of[
    [{type:"guild.mute-member",memberId:"member",seconds:120},"/guilds/guild/members/member/mute",{mute_seconds:"120"}],
    [{type:"guild.mute-all",until:0},"/guilds/guild/mute",{mute_end_timestamp:"0"}],
  ]as const){const r=await execute(input);expect(r.result).toEqual({status:"ok",data:null});expect(r.calls).toEqual([{path,method:"PATCH",body}]);}
  for(const success of[["one","two"],["one"],[]]){
    const r=await execute({type:"guild.mute-members",memberIds:["one","two"],seconds:0},{status:200,body:{user_ids:success}});
    expect(r.result).toEqual({status:success.length===2?"ok":"partial",data:{user_ids:success}});
    expect(r.calls).toEqual([{path:"/guilds/guild/mute",method:"PATCH",body:{mute_seconds:"0",user_ids:["one","two"]}}]);
  }
  for(const user_ids of[["foreign"],["one","one"],"one"])
    expect((await execute({type:"guild.mute-members",memberIds:["one","two"],seconds:5},{status:200,body:{user_ids}})).result.status).toBe("unknown");
});
test("member removal has safe defaults and role 5 is bound only to the current channel",async()=>{
  expect((await execute({type:"guild.remove-member",memberId:"member"})).calls).toEqual([{path:"/guilds/guild/members/member",method:"DELETE",body:undefined}]);
  expect((await execute({type:"guild.remove-member",memberId:"member",blacklist:true,deleteHistoryDays:7})).calls[0]?.body).toEqual({add_blacklist:true,delete_history_msg_days:7});
  for(const enabled of[true,false])expect((await execute({type:"guild.set-member-role",memberId:"member",roleId:"5",enabled})).calls).toEqual([{path:"/guilds/guild/members/member/roles/5",method:enabled?"PUT":"DELETE",body:{channel:{id:"channel"}}}]);
  expect((await execute({type:"guild.set-member-role",memberId:"member",roleId:"5",enabled:true},undefined,null)).result.status).toBe("unsupported");
  const normal=await execute({type:"guild.set-member-role",memberId:"member",roleId:"2",enabled:true});expect(normal.calls[0]?.body).toBeUndefined();
});
test("pins and announcement operations require explicit all and use current channel scope",async()=>{
  const pins={guild_id:"guild",channel_id:"channel",message_ids:["message"]};
  expect((await execute({type:"guild.pin",messageId:"message"},{status:200,body:pins})).result).toEqual({status:"ok",data:pins});
  expect((await execute({type:"guild.unpin",all:true})).calls[0]).toEqual({path:"/channels/channel/pins/all",method:"DELETE",body:undefined});
  expect((await execute({type:"guild.remove-announce",all:true})).calls[0]?.path).toBe("/guilds/guild/announces/all");
  const announce={guild_id:"guild",channel_id:"channel",message_id:"message"};const posted=await execute({type:"guild.announce",messageId:"message"},{status:200,body:announce});
  expect(posted.result).toEqual({status:"ok",data:announce});expect(posted.calls).toEqual([{path:"/guilds/guild/announces",method:"POST",body:{channel_id:"channel",message_id:"message"}}]);
  for(const input of[{type:"guild.unpin",messageId:"all"},{type:"guild.remove-announce",messageId:"all"},{type:"guild.pin",messageId:"all"},
    {type:"guild.remove-member",memberId:"member",deleteHistoryDays:1},{type:"guild.mute-all",seconds:0,until:0},{type:"guild.mute-members",memberIds:["member","member"],seconds:1},
    {type:"guild.set-member-role",memberId:"member",roleId:"5",enabled:true,channelId:"foreign"}]){
    const r=await execute(input as QqBotGuildOperation);expect(r.result.status).toBe("rejected");expect(r.calls).toHaveLength(0);
  }
});
test("provider rejection, uncertainty and cancellation never retry or report partial writes as complete",async()=>{
  for(const[response,status,reason]of[
    [{status:401,body:{code:401}},"rejected","authentication"],
    [{status:403,body:{}},"rejected","permission"],
    [{status:429,body:{}},"rejected","rate-limit"],
    [{status:503,body:{}},"unknown","server"],
    [{status:200,body:{code:40034105}},"rejected","permission"],
    [{status:200,body:{}},"unknown","invalid-success-status"],
  ]as const){const r=await execute({type:"guild.mute-all",seconds:10},response);expect(r.result).toMatchObject({status,failure:{reason}});expect(r.calls).toHaveLength(1);}
  const c=new AbortController();let writes=0;const request:QqBotGuildOperationRequest=async()=>{writes++;c.abort();return{status:204,body:null};};
  expect((await runGuildOperation("guild","channel",{type:"guild.mute-all",seconds:1},request,c.signal)).status).toBe("unknown");expect(writes).toBe(1);
  expect((await runGuildOperation("guild","channel",{type:"guild.mute-all",seconds:1},request,c.signal)).status).toBe("rejected");expect(writes).toBe(1);
  expect(await runGuildOperation("guild","channel",{type:"guild.mute-all",seconds:1},async()=>{throw Error("private-network-details");},signal())).toMatchObject({status:"unknown",failure:{reason:"network"}});
});


test("channel rename is distinct from guild rename and validates the current channel guild identity",async()=>{
  const channel={id:"channel",guild_id:"guild",name:"New channel name"};
  const read=await execute({type:"guild.channel-info"},{status:200,body:channel});expect(read.result).toEqual({status:"ok",data:channel});
  expect(read.calls).toEqual([{path:"/channels/channel",method:"GET",body:undefined}]);
  const rename=await execute({type:"guild.rename-channel",name:"New channel name"},{status:200,body:channel});
  expect(rename.result).toEqual({status:"ok",data:channel});expect(rename.calls).toEqual([{path:"/channels/channel",method:"PATCH",body:{name:"New channel name"}}]);
  for(const body of[{...channel,guild_id:"foreign"},{...channel,id:"other-channel"},{...channel,name:"Not requested"}])
    expect((await execute({type:"guild.rename-channel",name:"New channel name"},{status:200,body})).result.status).toBe("unknown");
  expect((await execute({type:"guild.rename-channel",name:"New channel name"},undefined,null)).result.status).toBe("unsupported");
  for(const input of[{type:"guild.rename-channel",name:""},{type:"guild.rename-channel",name:" name "},{type:"guild.rename-channel",name:"line\nbreak"},
    {type:"guild.rename-channel",name:"x".repeat(257)},{type:"guild.rename-channel",name:"name",channelId:"other"},{type:"guild.rename",name:"name"}]){
    const r=await execute(input as QqBotGuildOperation);expect(["rejected","unsupported"]).toContain(r.result.status);expect(r.calls).toHaveLength(0);
  }
});

test("bot identity is read from users/@me without guessing AppID or exposing special union-account fields",async()=>{
  const provider={id:"actual-bot-user-id",bot:true,username:"Bot name",avatar:"https://example.com/avatar",union_user_account:"private-account",union_openid:"special-id"};
  const r=await execute({type:"guild.self"},{status:200,body:provider});
  expect(r.calls).toEqual([{path:"/users/@me",method:"GET",body:undefined}]);expect(r.result).toEqual({status:"ok",data:{id:provider.id,bot:true,username:provider.username,avatar:provider.avatar}});
  for(const body of[{id:123,bot:true},{id:"user",bot:false},{}])expect((await execute({type:"guild.self"},{status:200,body})).result.status).toBe("unknown");
});

 test("channel permission reads retain exact user/channel and decimal bitset without claiming Bot visibility as actor authority",async()=>{
  const op={type:"guild.channel-permissions",memberId:"actor"} as const,data={channel_id:"channel",user_id:"actor",permissions:"5",union_openid:"private"};
  const r=await execute(op,{status:200,body:data});expect(r.calls[0]).toEqual({path:"/channels/channel/members/actor/permissions",method:"GET",body:undefined});
  expect(r.result).toEqual({status:"ok",data:{channel_id:"channel",user_id:"actor",permissions:"5"}});
  for(const body of [{...data,user_id:"other"},{...data,channel_id:"other"},{...data,permissions:"0x5"},{...data,permissions:-1}])
    expect((await execute(op,{status:200,body})).result.status).toBe("unknown");
  expect((await execute(op,undefined,null)).result.status).toBe("unsupported");
 });
