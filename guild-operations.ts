import {object,opaqueId} from "./protocol-values.ts";

type MuteTime = {readonly seconds:number;readonly until?:never}|{readonly until:number;readonly seconds?:never};
export type QqBotGuildOperation =
  | {readonly type:"guild.info"}
  | {readonly type:"guild.self"}
  | {readonly type:"guild.channel-info"}
  | {readonly type:"guild.rename-channel";readonly name:string}
  | {readonly type:"guild.channels"}
  | {readonly type:"guild.member";readonly memberId:string}
  | {readonly type:"guild.channel-permissions";readonly memberId:string}
  | {readonly type:"guild.roles"}
  | ({readonly type:"guild.mute-member";readonly memberId:string}&MuteTime)
  | ({readonly type:"guild.mute-all"}&MuteTime)
  | ({readonly type:"guild.mute-members";readonly memberIds:readonly string[]}&MuteTime)
  | {readonly type:"guild.remove-member";readonly memberId:string;readonly blacklist?:boolean;readonly deleteHistoryDays?:0|3|7|15|30|-1}
  | {readonly type:"guild.set-member-role";readonly memberId:string;readonly roleId:string;readonly enabled:boolean}
  | {readonly type:"guild.pins"}
  | {readonly type:"guild.pin";readonly messageId:string}
  | {readonly type:"guild.unpin";readonly messageId:string;readonly all?:never}
  | {readonly type:"guild.unpin";readonly all:true;readonly messageId?:never}
  | {readonly type:"guild.announce";readonly messageId:string}
  | {readonly type:"guild.remove-announce";readonly messageId:string;readonly all?:never}
  | {readonly type:"guild.remove-announce";readonly all:true;readonly messageId?:never};
export const guildOperationNames = Object.freeze([
  "guild.info","guild.self","guild.channel-info","guild.rename-channel","guild.channels","guild.member","guild.channel-permissions","guild.roles","guild.mute-member","guild.mute-all","guild.mute-members",
  "guild.remove-member","guild.set-member-role","guild.pins","guild.pin","guild.unpin","guild.announce","guild.remove-announce",
] as const);
export interface QqBotGuildOperationFailure {
  readonly stage:"authorization"|"authentication"|"operation";
  readonly reason:string;
  readonly httpStatus?:number;
  readonly code?:number;
}
export type QqBotGuildOperationResult = {readonly status:"ok"|"partial";readonly data:unknown}|
  {readonly status:"rejected"|"unknown"|"unsupported";readonly failure?:QqBotGuildOperationFailure};
export type QqBotGuildOperationRequest = (path:string,method:"GET"|"POST"|"PATCH"|"PUT"|"DELETE",signal:AbortSignal,
  body?:Readonly<Record<string,unknown>>)=>Promise<{readonly status:number;readonly body:unknown}>;
const numeric=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const ids=(value:unknown,max=400):value is readonly string[]=>Array.isArray(value)&&value.length<=max&&value.every(opaqueId)&&new Set(value).size===value.length;
const exact=(input:Readonly<Record<string,unknown>>,allowed:readonly string[])=>Object.keys(input).every(key=>allowed.includes(key));
const denied=(reason="invalid-parameters"):QqBotGuildOperationResult=>({status:"rejected",failure:{stage:"authorization",reason}});
const unknown=(reason="invalid-response",httpStatus?:number):QqBotGuildOperationResult=>({status:"unknown",failure:{stage:"operation",reason,...(httpStatus!==undefined&&{httpStatus})}});
function muteBody(input:Readonly<Record<string,unknown>>):Readonly<Record<string,unknown>>|undefined {
  if(input.seconds!==undefined&&input.until!==undefined)return;
  if(input.seconds!==undefined)return numeric(input.seconds)?{mute_seconds:String(input.seconds)}:undefined;
  if(input.until!==undefined)return numeric(input.until)?{mute_end_timestamp:String(input.until)}:undefined;
}
function responseFailure(status:number,body:unknown):QqBotGuildOperationResult|undefined {
  const data=object(body),raw=data?.code??data?.err_code;
  const code=raw===undefined?undefined:typeof raw==="number"&&Number.isSafeInteger(raw)?raw:undefined;
  if(raw!==undefined&&code===undefined)return unknown("invalid-provider-code",status);
  if(status>=200&&status<300&&(code===undefined||code===0))return;
  const reason=status===401?"authentication":status===403||code===40034105?"permission":status===429?"rate-limit":status===408?"timeout":status>=500?"server":"provider-rejected";
  return {status:status===408||status>=500||status<100?"unknown":"rejected",failure:{stage:status===401?"authentication":"operation",reason,httpStatus:status,...(code!==undefined&&{code})}};
}

/** Scope/actor/operator authorization belongs to the caller; this module only implements fixed guild contracts. */
export async function runGuildOperation(guildId:string,channelId:string|undefined,input:QqBotGuildOperation,
  request:QqBotGuildOperationRequest,signal:AbortSignal):Promise<QqBotGuildOperationResult> {
  if(signal.aborted)return denied("cancelled");
  if(!opaqueId(guildId)||channelId!==undefined&&!opaqueId(channelId))return denied("invalid-scope");
  const value=object(input),type=value?.type;
  if(!value||!guildOperationNames.includes(type as never))return {status:"unsupported"};
  const guild="/guilds/"+encodeURIComponent(guildId),channel=channelId===undefined?undefined:"/channels/"+encodeURIComponent(channelId);
  let path:string,method:"GET"|"POST"|"PATCH"|"PUT"|"DELETE"="GET",body:Readonly<Record<string,unknown>>|undefined;
  let expected:"guild"|"self"|"channel"|"renamed-channel"|"channels"|"member"|"channel-permissions"|"roles"|"empty"|"mute-many"|"pins"|"announce";
  switch(type){
    case "guild.info":if(!exact(value,["type"]))return denied();path=guild;expected="guild";break;
    case "guild.self":if(!exact(value,["type"]))return denied();path="/users/@me";expected="self";break;
    case "guild.channel-info":if(!channel)return {status:"unsupported"};if(!exact(value,["type"]))return denied();path=channel;expected="channel";break;
    case "guild.rename-channel":
      if(!channel)return {status:"unsupported"};
      // The official page does not specify a name limit; 256 is this adapter's local bound.
      if(!exact(value,["type","name"])||typeof value.name!=="string"||!value.name.trim()||value.name.trim()!==value.name||value.name.length>256||/[\p{Cc}]/u.test(value.name))return denied();
      path=channel;method="PATCH";body={name:value.name};expected="renamed-channel";break;
    case "guild.channels":if(!exact(value,["type"]))return denied();path=guild+"/channels";expected="channels";break;
    case "guild.channel-permissions":
      if(!channel)return {status:"unsupported"};if(!exact(value,["type","memberId"])||!opaqueId(value.memberId))return denied();
      path=channel+"/members/"+encodeURIComponent(value.memberId as string)+"/permissions";expected="channel-permissions";break;
    case "guild.member":
      if(!exact(value,["type","memberId"])||!opaqueId(value.memberId))return denied();
      path=guild+"/members/"+encodeURIComponent(value.memberId as string);expected="member";break;
    case "guild.roles":if(!exact(value,["type"]))return denied();path=guild+"/roles";expected="roles";break;
    case "guild.mute-member":
      if(!exact(value,["type","memberId","seconds","until"])||!opaqueId(value.memberId)||!(body=muteBody(value)))return denied();
      path=guild+"/members/"+encodeURIComponent(value.memberId as string)+"/mute";method="PATCH";expected="empty";break;
    case "guild.mute-all":
      if(!exact(value,["type","seconds","until"])||!(body=muteBody(value)))return denied();
      path=guild+"/mute";method="PATCH";expected="empty";break;
    case "guild.mute-members":
      if(!exact(value,["type","memberIds","seconds","until"])||!ids(value.memberIds)||!value.memberIds.length||!(body=muteBody(value)))return denied();
      body={...body,user_ids:[...value.memberIds]};path=guild+"/mute";method="PATCH";expected="mute-many";break;
    case "guild.remove-member":
      if(!exact(value,["type","memberId","blacklist","deleteHistoryDays"])||!opaqueId(value.memberId)||
        value.blacklist!==undefined&&typeof value.blacklist!=="boolean"||value.deleteHistoryDays!==undefined&&![0,3,7,15,30,-1].includes(value.deleteHistoryDays as number))return denied();
      path=guild+"/members/"+encodeURIComponent(value.memberId as string);method="DELETE";expected="empty";
      if(value.blacklist!==undefined||value.deleteHistoryDays!==undefined)body={...(value.blacklist!==undefined&&{add_blacklist:value.blacklist}),...(value.deleteHistoryDays!==undefined&&{delete_history_msg_days:value.deleteHistoryDays})};
      break;
    case "guild.set-member-role":
      if(!exact(value,["type","memberId","roleId","enabled"])||!opaqueId(value.memberId)||!opaqueId(value.roleId)||typeof value.enabled!=="boolean")return denied();
      if(value.roleId==="5"){if(!channelId)return {status:"unsupported"};body={channel:{id:channelId}};}
      path=guild+"/members/"+encodeURIComponent(value.memberId as string)+"/roles/"+encodeURIComponent(value.roleId as string);method=value.enabled?"PUT":"DELETE";expected="empty";break;
    case "guild.pins":if(!channel)return {status:"unsupported"};if(!exact(value,["type"]))return denied();path=channel+"/pins";expected="pins";break;
    case "guild.pin":
      if(!channel)return {status:"unsupported"};if(!exact(value,["type","messageId"])||!opaqueId(value.messageId)||value.messageId==="all")return denied();
      path=channel+"/pins/"+encodeURIComponent(value.messageId as string);method="PUT";expected="pins";break;
    case "guild.unpin":case "guild.remove-announce":{
      if(!exact(value,["type","messageId","all"]))return denied();
      let messageId:string;
      if(value.all===true){if(value.messageId!==undefined)return denied();messageId="all";}
      else {if(value.all!==undefined||!opaqueId(value.messageId)||value.messageId==="all")return denied();messageId=value.messageId as string;}
      if(type==="guild.unpin"&&!channel)return {status:"unsupported"};
      path=(type==="guild.unpin"?channel+"/pins/":guild+"/announces/")+encodeURIComponent(messageId);method="DELETE";expected="empty";break;
    }
    case "guild.announce":
      if(!channelId)return {status:"unsupported"};if(!exact(value,["type","messageId"])||!opaqueId(value.messageId)||value.messageId==="all")return denied();
      path=guild+"/announces";method="POST";body={channel_id:channelId,message_id:value.messageId};expected="announce";break;
    default:return {status:"unsupported"};
  }
  try{
    const result=await request(path,method,signal,body);
    if(signal.aborted)return unknown("cancelled");
    const failure=responseFailure(result.status,result.body);if(failure)return failure;
    const data=object(result.body);
    if(expected==="empty")return result.status===204?{status:"ok",data:null}:unknown("invalid-success-status",result.status);
    if(expected==="guild")return data?.id===guildId?{status:"ok",data:result.body}:unknown();
    if(expected==="self"){
      if(!data||!opaqueId(data.id)||data.bot!==true)return unknown();
      return {status:"ok",data:{id:data.id,bot:true,...(typeof data.username==="string"&&data.username.length<=256&&{username:data.username}),
        ...(typeof data.avatar==="string"&&data.avatar.length<=8192&&{avatar:data.avatar})}};
    }
    if(expected==="channel"||expected==="renamed-channel"){
      if(!data||data.id!==channelId||data.guild_id!==guildId||expected==="renamed-channel"&&data.name!==value.name)return unknown();
      return {status:"ok",data:result.body};
    }
    if(expected==="channels"){
      const channels=Array.isArray(result.body)?result.body:data?.channels;
      if(!Array.isArray(channels)||channels.length>4000||channels.some(entry=>{const c=object(entry);return !c||!opaqueId(c.id)||c.guild_id!==guildId;}))return unknown();
      return {status:"ok",data:channels};
    }
    if(expected==="channel-permissions")return data&&data.channel_id===channelId&&data.user_id===value.memberId&&typeof data.permissions==="string"&&/^(0|[1-9][0-9]{0,39})$/u.test(data.permissions)?
      {status:"ok",data:{channel_id:data.channel_id,user_id:data.user_id,permissions:data.permissions}}:unknown();
    if(expected==="member")return data&&object(data.user)?.id===value.memberId&&(data.roles===undefined||ids(data.roles))?{status:"ok",data:result.body}:unknown();
    if(expected==="roles")return data&&data.guild_id===guildId&&Array.isArray(data.roles)&&data.roles.length<=4000&&data.roles.every(entry=>opaqueId(object(entry)?.id))?{status:"ok",data:result.body}:unknown();
    if(expected==="mute-many"){
      const success=data?.user_ids,requested=value.memberIds as readonly string[];
      if(result.status!==200||!ids(success)||success.some(id=>!requested.includes(id)))return unknown();
      return {status:success.length===requested.length?"ok":"partial",data:{user_ids:[...success]}};
    }
    if(expected==="pins")return data&&data.guild_id===guildId&&data.channel_id===channelId&&ids(data.message_ids,20)&&
      (type!=="guild.pin"||data.message_ids.includes(value.messageId as string))?{status:"ok",data:result.body}:unknown();
    if(expected==="announce")return data&&data.guild_id===guildId&&data.channel_id===channelId&&data.message_id===value.messageId?{status:"ok",data:result.body}:unknown();
    return unknown();
  }catch(error){
    const failure=object(error);
    if(failure?.kind==="authentication")return {status:"rejected",failure:{stage:"authentication",reason:"authentication",...(numeric(failure.httpStatus)&&{httpStatus:failure.httpStatus})}};
    return unknown(signal.aborted?"cancelled":"network");
  }
}
