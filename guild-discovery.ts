import {object,opaqueId} from "./protocol-values.ts";
export interface QqBotJoinedGuild {readonly id:string;readonly name?:string}
export interface QqBotGuildDiscoveryResult {
 readonly status:"complete"|"partial"|"rejected"|"unknown"|"unsupported";
 readonly guilds:readonly QqBotJoinedGuild[];readonly pages:number;readonly cursor?:string;
 readonly failure?:{readonly reason:"permission"|"rate-limit"|"provider"|"network"|"protocol"|"cancelled"|"limit";readonly httpStatus?:number;readonly code?:number};
}
/** This is the Bot's roster, not the originating actor's accessible-channel list. */
export async function readJoinedGuilds(request:(path:string,signal:AbortSignal)=>Promise<{status:number;body:unknown}>,signal:AbortSignal):Promise<QqBotGuildDiscoveryResult>{
 const guilds:QqBotJoinedGuild[]=[],seen=new Set<string>();let pages=0,cursor:string|undefined;
 const failed=(status:"rejected"|"unknown",reason:NonNullable<QqBotGuildDiscoveryResult["failure"]>["reason"],httpStatus?:number,code?:number):QqBotGuildDiscoveryResult=>
  ({status:guilds.length?"partial":status,guilds,pages,...(cursor&&{cursor}),failure:{reason,...(httpStatus!==undefined&&{httpStatus}),...(code!==undefined&&{code})}});
 while(pages<100&&guilds.length<10_000){
  if(signal.aborted)return failed("rejected","cancelled");
  try{
   const response=await request("/users/@me/guilds?limit=100"+(cursor?"&after="+encodeURIComponent(cursor):""),signal);pages++;
   if(signal.aborted)return failed("rejected","cancelled");
   const body=object(response.body),code=Number(body?.err_code??body?.code);
   if(response.status<200||response.status>=300||Number.isFinite(code)&&code!==0)return failed(response.status===408||response.status>=500?"unknown":"rejected",response.status===401||response.status===403?"permission":response.status===429?"rate-limit":"provider",response.status,Number.isFinite(code)?code:undefined);
   const rows=Array.isArray(response.body)?response.body:body?.guilds;
   if(!Array.isArray(rows)||rows.length>100)return failed("unknown","protocol");
   if(!rows.length)return {status:"complete",guilds,pages};
   const validated:QqBotJoinedGuild[]=[];
   for(const row of rows){const value=object(row),id=opaqueId(value?.id);if(!id)return failed("unknown","protocol");
    const name=typeof value?.name==="string"&&value.name.length<=256&&!/\p{Cc}/u.test(value.name)?value.name:undefined;validated.push({id,...(name!==undefined&&{name})});}
   const next=validated.at(-1)!.id;if(next===cursor||seen.has(next))return failed("unknown","protocol");
   for(const row of validated)if(!seen.has(row.id)){seen.add(row.id);guilds.push(row);}
   cursor=next;
  }catch{return failed(signal.aborted?"rejected":"unknown",signal.aborted?"cancelled":"network");}
 }
 return failed("unknown","limit");
}
