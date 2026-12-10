import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {object,opaqueId} from "./protocol-values.ts";
import type {QqBotConfig,QqBotConversation,QqBotMessage,QqBotScope} from "./protocol.ts";
import type {QqBotScopeOperation,QqBotScopeOperationResult} from "./scope-operations.ts";
export interface QqBotGuildMuteOptions {readonly seconds:86400|0;readonly authority:string}
export interface QqBotGuildMuteGrant extends QqBotGuildMuteOptions{
 readonly scope:QqBotScope;readonly conversation:Extract<QqBotConversation,{transportKind:"guild"}>;
 readonly actor:string;readonly nonce:string;readonly token:string;
}
const denied=(reason="permission"):QqBotScopeOperationResult=>({status:"rejected",failure:{stage:"authorization",reason}});
const validOptions=(value:QqBotGuildMuteOptions)=>object(value)&&Object.keys(value).every(key=>["seconds","authority"].includes(key))&&
 (value.seconds===0||value.seconds===86400)&&typeof value.authority==="string"&&value.authority.length>=1&&value.authority.length<=512&&!/\p{Cc}/u.test(value.authority);
/** The host separately validates its current operator capability/revision and journals each scheduled occurrence. */
export function createQqBotGuildMuteGrants(config:QqBotConfig,operation:(conversation:QqBotConversation,operation:QqBotScopeOperation,signal:AbortSignal)=>Promise<QqBotScopeOperationResult>,
 available:(conversation:QqBotConversation)=>boolean){
 const enabled=()=>config.guild!==undefined&&config.guild!=="off"&&["guild.self","guild.member","guild.mute-all"].every(name=>config.scopeOperations?.some(value=>value===name));
 const proof=(grant:Omit<QqBotGuildMuteGrant,"token">)=>JSON.stringify(["lotus-qqbot-guild-mute-schedule-v1",grant.scope.adapter,grant.scope.platform,grant.scope.instance,grant.scope.account,
  grant.conversation.kind,grant.conversation.transportKind,grant.conversation.parentId,grant.conversation.id,grant.actor,grant.authority,grant.seconds,grant.nonce]);
 const sign=(grant:Omit<QqBotGuildMuteGrant,"token">)=>createHmac("sha256",config.appSecret).update(proof(grant)).digest("base64url");
 function validScope(grant:QqBotGuildMuteGrant){
  const scope=object(grant?.scope),c=object(grant?.conversation);
  return scope&&c&&Object.keys(scope).every(key=>["adapter","platform","instance","account"].includes(key))&&
   scope.adapter==="qqbot"&&scope.platform==="qq"&&scope.instance===config.instance&&scope.account===config.appId&&
   Object.keys(c).every(key=>["kind","transportKind","parentId","id"].includes(key))&&c.kind==="channel"&&c.transportKind==="guild"&&opaqueId(c.parentId)&&opaqueId(c.id)&&opaqueId(grant.actor);
 }
 async function permission(conversation:QqBotConversation,actor:string,signal:AbortSignal):Promise<QqBotScopeOperationResult|undefined>{
  if(signal.aborted||!available(conversation))return denied("cancelled-or-revoked");
  const self=await operation(conversation,{type:"guild.self"},signal);if(self.status!=="ok")return self;
  const bot=opaqueId(object(self.data)?.id);if(!bot)return {status:"unknown",failure:{stage:"operation",reason:"invalid-response"}};
  for(const memberId of new Set([actor,bot])){
   if(signal.aborted||!available(conversation))return denied("cancelled-or-revoked");
   const member=await operation(conversation,{type:"guild.member",memberId},signal);if(member.status!=="ok")return member;
   const data=object(member.data);if(!Array.isArray(data?.roles)||!data.roles.every(value=>typeof value==="string"))return {status:"unknown",failure:{stage:"operation",reason:"invalid-response"}};
   if(!data.roles.some(role=>role==="2"||role==="4"))return denied("native-admin-required");
  }
 }
 return {
  async issue(message:QqBotMessage,options:QqBotGuildMuteOptions,signal:AbortSignal):Promise<QqBotGuildMuteGrant|undefined>{
   if(!enabled()||!validOptions(options)||message.conversation.transportKind!=="guild")return;
   const grant={scope:{...message.scope},conversation:{...message.conversation},actor:message.actor,...options,nonce:randomBytes(16).toString("base64url")};
   if(!validScope({...grant,token:""})||await permission(grant.conversation,grant.actor,signal)||signal.aborted)return;
   return Object.freeze({...grant,scope:Object.freeze(grant.scope),conversation:Object.freeze(grant.conversation),token:sign(grant)});
  },
  async execute(input:QqBotGuildMuteGrant,options:QqBotGuildMuteOptions,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
   if(!enabled())return {status:"unsupported"};
   if(!object(input)||!validOptions(options)||Object.keys(input).some(key=>!["scope","conversation","actor","seconds","authority","nonce","token"].includes(key)))return denied();
   const grant=structuredClone(input);
   if(!validScope(grant)||grant.seconds!==options.seconds||grant.authority!==options.authority||typeof grant.nonce!=="string"||!/^[A-Za-z0-9_-]{22}$/u.test(grant.nonce)||
      typeof grant.token!=="string"||!/^[A-Za-z0-9_-]{43}$/u.test(grant.token)||!timingSafeEqual(Buffer.from(sign(grant)),Buffer.from(grant.token)))return denied();
   const failure=await permission(grant.conversation,grant.actor,signal);if(failure)return failure;
   if(signal.aborted||!available(grant.conversation))return denied("cancelled-or-revoked");
   return operation(grant.conversation,{type:"guild.mute-all",seconds:grant.seconds},signal);
  }
 };
}
