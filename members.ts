import {opaqueId,object,type QqBotScope,type QqBotConversation} from "./protocol.ts";

export interface QqBotMember {
  readonly id: string;
  readonly name?: string;
  readonly role?: "member"|"owner"|"admin";
  readonly roles?: readonly string[];
  readonly bot?: boolean;
}
export interface QqBotMemberListResult {
  readonly status: "complete"|"partial"|"rejected"|"unknown"|"unsupported";
  readonly members: readonly QqBotMember[];
  readonly pages: number;
  readonly membership?: {readonly kind:"group"|"guild";readonly id:string};
  readonly scope?: QqBotScope;
  readonly conversation?: QqBotConversation;
  readonly cursor?: string;
  readonly failure?: {readonly reason:"permission"|"rate-limit"|"network"|"server"|"protocol"|"limit"|"cancelled";readonly httpStatus?:number;readonly code?:number};
}
export type QqBotMemberRequest=(path:string,signal:AbortSignal)=>Promise<{readonly status:number;readonly body:unknown}>;
const pageLimit=100,memberLimit=10_000;
function label(value:unknown):string|undefined{return typeof value==="string"&&value.length<=256&&!value.includes("\0")?value:undefined;}
function member(input:unknown,group:boolean):QqBotMember|undefined{
  const body=object(input),user=group?body:object(body?.user),id=opaqueId(group?body?.member_openid:user?.id);
  if(!body||!user||!id)return;
  if(group&&body.member_role!==undefined&&!["member","owner","admin"].includes(String(body.member_role)))return;
  const rawRoles=body.roles;
  if(!group&&rawRoles!==undefined&&(!Array.isArray(rawRoles)||rawRoles.length>128||!rawRoles.every(value=>opaqueId(value))))return;
  const roles=!group&&Array.isArray(rawRoles)?[...new Set(rawRoles as string[])]:undefined;
  const role=group?body.member_role as QqBotMember["role"]:roles?.includes("4")?"owner":roles?.includes("2")?"admin":roles?"member":undefined;
  const bot=group?body.bot:user.bot;if(bot!==undefined&&typeof bot!=="boolean")return;
  const name=label(group?body.username:body.nick??user.username);
  return {id,...(name!==undefined&&{name}),...(role&&{role}),...(roles&&{roles}),...(typeof bot==="boolean"&&{bot})};
}

/** Enumerate only the provider domain named by membership; guild rows are not a text-channel access roster. */
export async function readQqBotMembers(membership:{kind:"group"|"guild";id:string},request:QqBotMemberRequest,signal:AbortSignal):Promise<QqBotMemberListResult>{
  const members:QqBotMember[]=[],seenMembers=new Set<string>(),seenCursors=new Set<string>();let pages=0,cursor=membership.kind==="guild"?"0":"";
  const finish=(status:QqBotMemberListResult["status"],failure?:QqBotMemberListResult["failure"]):QqBotMemberListResult=>({status,membership,members,pages,...(cursor&&{cursor}),...(failure&&{failure})});
  if(!opaqueId(membership.id))return finish("rejected",{reason:"protocol"});
  for(;pages<pageLimit;){
    if(signal.aborted)return finish(members.length?"partial":"rejected",{reason:"cancelled"});
    if(seenCursors.has(cursor))return finish("partial",{reason:"protocol"});seenCursors.add(cursor);
    const group=membership.kind==="group",path=group?`/v2/groups/${encodeURIComponent(membership.id)}/members`:`/guilds/${encodeURIComponent(membership.id)}/members`;
    const query=group?new URLSearchParams(cursor?{cursor}:{}):new URLSearchParams({after:cursor,limit:"400"});
    let result:{readonly status:number;readonly body:unknown};
    try{result=await request(path+(query.size?"?"+query.toString():""),signal);}catch{return finish(members.length?"partial":"unknown",{reason:signal.aborted?"cancelled":"network"});}
    if(signal.aborted)return finish(members.length?"partial":"rejected",{reason:"cancelled"});
    const body=object(result.body),code=Number(body?.err_code??body?.code);
    if(result.status<200||result.status>=300||Number.isFinite(code)&&code!==0){
      const permission=result.status===401||result.status===403||code===11253;
      const reason=permission?"permission":result.status===429?"rate-limit":result.status>=500?"server":"protocol";
      return finish(members.length?"partial":result.status>=400&&result.status<500||Number.isFinite(code)&&code!==0?"rejected":"unknown",{reason,httpStatus:result.status,...(Number.isSafeInteger(code)&&{code})});
    }
    const rows=group?body?.members:result.body;
    if(!Array.isArray(rows)||rows.length>(group?30:400))return finish(members.length?"partial":"unknown",{reason:"protocol"});
    const parsed=rows.map(value=>member(value,group));if(parsed.some(value=>!value))return finish(members.length?"partial":"unknown",{reason:"protocol"});
    let next:string;
    if(group){if(typeof body?.next_cursor!=="string"||body.next_cursor.length>4096||/[\p{Cc}\p{Cf}]/u.test(body.next_cursor))return finish(members.length?"partial":"unknown",{reason:"protocol"});next=body.next_cursor;}
    else next=parsed.length?parsed.at(-1)!.id:"";
    pages++;
    for(const item of parsed as QqBotMember[])if(!seenMembers.has(item.id)){
      if(members.length>=memberLimit)return finish("partial",{reason:"limit"});
      seenMembers.add(item.id);members.push(item);
    }
    cursor=next;
    if(!next)return finish("complete");
  }
  return finish("partial",{reason:"limit"});
}
