import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {object,opaqueId} from "./protocol-values.ts";
import type {QqBotConfig,QqBotConversation,QqBotMessage,QqBotScope} from "./protocol.ts";
import type {QqBotScopeOperation,QqBotScopeOperationResult} from "./scope-operations.ts";
export type QqBotModerationAction={readonly type:"mute";readonly seconds:number}|{readonly type:"remove"};
type Conversation=Extract<QqBotConversation,{transportKind:"group"|"guild"}>;
export interface QqBotModerationPolicyOptions{readonly actions:readonly QqBotModerationAction[];readonly authority:string;readonly expiresAt:number}
export interface QqBotModerationPolicy extends QqBotModerationPolicyOptions{
 readonly scope:QqBotScope;readonly conversation:Conversation;readonly issuer:string;readonly issuedAt:number;readonly nonce:string;readonly token:string;
}
export interface QqBotModerationActionOptions{
 readonly subject:string;readonly deadline:number;readonly requestKey:string;readonly action:QqBotModerationAction;readonly authority:string;
}
export interface QqBotModerationGrant extends QqBotModerationActionOptions{
 readonly policy:QqBotModerationPolicy;readonly issuedAt:number;readonly expiresAt:number;readonly nonce:string;readonly token:string;
}
const day=86400_000,maxPolicy=31*day,maxGrant=5*60_000;
const exact=(input:Readonly<Record<string,unknown>>,keys:readonly string[])=>Object.keys(input).every(key=>keys.includes(key));
const authority=(value:unknown)=>typeof value==="string"&&value.length>=1&&value.length<=512&&!/\p{Cc}/u.test(value);
const integer=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const nonce=(value:unknown)=>typeof value==="string"&&/^[A-Za-z0-9_-]{22}$/u.test(value);
const token=(value:unknown)=>typeof value==="string"&&/^[A-Za-z0-9_-]{43}$/u.test(value);
const actionKey=(action:QqBotModerationAction)=>JSON.stringify([action.type,action.type==="mute"?action.seconds:null]);
function validAction(value:unknown):value is QqBotModerationAction{
 const a=object(value);return !!a&&(a.type==="remove"&&exact(a,["type"])||a.type==="mute"&&exact(a,["type","seconds"])&&integer(a.seconds)&&a.seconds>=1&&a.seconds<=30*86400);
}
const denied=(reason="permission"):QqBotScopeOperationResult=>({status:"rejected",failure:{stage:"authorization",reason}});
const unknown=():QqBotScopeOperationResult=>({status:"unknown",failure:{stage:"operation",reason:"invalid-response"}});
/** A trusted host validates actual observed policy triggers, current settings and a durable one-shot request journal. */
export function createQqBotModerationGrants(config:QqBotConfig,operation:(conversation:QqBotConversation,op:QqBotScopeOperation,signal:AbortSignal)=>Promise<QqBotScopeOperationResult>,available:(conversation:QqBotConversation)=>boolean){
 const mac=(domain:string,parts:readonly unknown[])=>createHmac("sha256",config.appSecret).update(JSON.stringify([domain,...parts])).digest("base64url");
 const realm=(p:QqBotModerationPolicy)=>[p.scope.adapter,p.scope.platform,p.scope.instance,p.scope.account,p.conversation.kind,p.conversation.transportKind,p.conversation.id,"parentId"in p.conversation?p.conversation.parentId:null];
 const policyMac=(p:QqBotModerationPolicy)=>mac("lotus-qqbot-moderation-policy-v1",[...realm(p),p.issuer,p.authority,p.actions.map(actionKey),p.issuedAt,p.expiresAt,p.nonce]);
 const grantMac=(g:QqBotModerationGrant)=>mac("lotus-qqbot-moderation-action-v1",[g.policy.token,g.subject,g.deadline,g.requestKey,actionKey(g.action),g.authority,g.issuedAt,g.expiresAt,g.nonce]);
 const same=(a:string,b:string)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
 function enabled(p:QqBotModerationPolicy){
  const guild=p.conversation.transportKind==="guild";
  if(guild?config.guild===undefined||config.guild==="off":config.groupAndPrivate===false)return false;
  const names=guild?["guild.self","guild.member"]:["group.bot-state","group.member"];
  for(const a of p.actions)names.push(guild?a.type==="mute"?"guild.mute-member":"guild.remove-member":a.type==="mute"?"group.mute-members":"group.remove-members");
  return names.every(name=>config.scopeOperations?.some(value=>value===name));
 }
 function validPolicy(p:QqBotModerationPolicy){
  const value=object(p),s=object(value?.scope),c=object(value?.conversation);if(!value||!s||!c||!exact(value,["scope","conversation","issuer","authority","actions","issuedAt","expiresAt","nonce","token"])||
   !exact(s,["adapter","platform","instance","account"])||s.adapter!=="qqbot"||s.platform!=="qq"||s.instance!==config.instance||s.account!==config.appId||
   !exact(c,["kind","transportKind","id","parentId"])||!opaqueId(c.id)||!(c.transportKind==="group"&&c.kind==="group"&&c.parentId===undefined||c.transportKind==="guild"&&c.kind==="channel"&&opaqueId(c.parentId))||
   !opaqueId(p.issuer)||!authority(p.authority)||!Array.isArray(p.actions)||!p.actions.length||p.actions.length>2||!p.actions.every(validAction)||new Set(p.actions.map(a=>a.type)).size!==p.actions.length||
   !integer(p.issuedAt)||!integer(p.expiresAt)||p.expiresAt<=Date.now()||p.issuedAt>Date.now()||p.expiresAt<=p.issuedAt||p.expiresAt-p.issuedAt>maxPolicy||!nonce(p.nonce)||!token(p.token))return false;
  return enabled(p)&&same(policyMac(p),p.token);
 }
 function validOptions(o:QqBotModerationActionOptions,p:QqBotModerationPolicy){
  const row=object(o);return row&&exact(row,["subject","deadline","requestKey","action","authority"])&&opaqueId(o.subject)&&o.subject!==p.issuer&&
   integer(o.deadline)&&o.deadline>=p.issuedAt&&o.deadline<=Date.now()&&o.deadline<=p.expiresAt&&typeof o.requestKey==="string"&&o.requestKey.length>=1&&o.requestKey.length<=256&&!/\p{Cc}/u.test(o.requestKey)&&
   authority(o.authority)&&o.authority===p.authority&&validAction(o.action)&&p.actions.some(a=>actionKey(a)===actionKey(o.action));
 }
 async function permission(p:QqBotModerationPolicy,subject:string|undefined,signal:AbortSignal):Promise<QqBotScopeOperationResult|undefined>{
  const c=p.conversation;if(signal.aborted||!available(c))return denied("cancelled-or-revoked");
  if(c.transportKind==="group"){
   const bot=await operation(c,{type:"group.bot-state"},signal);if(bot.status!=="ok")return bot;const b=object(bot.data);if(!opaqueId(b?.member_openid))return unknown();
   if(b?.member_role!=="admin"&&b?.member_role!=="owner")return denied("native-admin-required");
   const issuer=await operation(c,{type:"group.member",memberId:p.issuer},signal);if(issuer.status!=="ok")return issuer;const i=object(issuer.data);
   if(i?.member_role!=="admin"&&i?.member_role!=="owner")return denied("native-admin-required");
   if(subject){if(subject===b.member_openid)return denied("protected-target");const target=await operation(c,{type:"group.member",memberId:subject},signal);if(target.status!=="ok")return target;
    const t=object(target.data);if(t?.member_role!=="member"||t?.bot===true)return denied("protected-target");}
  }else{
   const self=await operation(c,{type:"guild.self"},signal);if(self.status!=="ok")return self;const bot=opaqueId(object(self.data)?.id);if(!bot)return unknown();
   for(const memberId of new Set([p.issuer,bot])){const member=await operation(c,{type:"guild.member",memberId},signal);if(member.status!=="ok")return member;const roles=object(member.data)?.roles;
    if(!Array.isArray(roles)||!roles.every(r=>typeof r==="string"))return unknown();if(!roles.some(r=>r==="2"||r==="4"))return denied("native-admin-required");}
   if(subject){if(subject===bot)return denied("protected-target");const target=await operation(c,{type:"guild.member",memberId:subject},signal);if(target.status!=="ok")return target;const t=object(target.data),roles=t?.roles;
    if(!Array.isArray(roles)||!roles.every(r=>typeof r==="string"))return unknown();if(roles.some(r=>["2","4","5"].includes(r))||object(t?.user)?.bot===true)return denied("protected-target");}
  }
  if(signal.aborted||!available(c))return denied("cancelled-or-revoked");
 }
 // Bounded process-local guard supplements the host's required persistent request journal.
 const attempted=new Set<string>();let overflow=false;
 return {
  async issue(message:QqBotMessage,options:QqBotModerationPolicyOptions,signal:AbortSignal):Promise<QqBotModerationPolicy|undefined>{
   const now=Date.now(),o=object(options);if(!o||!exact(o,["actions","authority","expiresAt"])||!authority(options.authority)||!integer(options.expiresAt)||options.expiresAt<=now||options.expiresAt>now+maxPolicy||
    !Array.isArray(options.actions)||!options.actions.length||options.actions.length>2||!options.actions.every(validAction)||new Set(options.actions.map(a=>a.type)).size!==options.actions.length||!["group","guild"].includes(message.conversation.transportKind))return;
   const p:QqBotModerationPolicy={scope:{...message.scope},conversation:{...message.conversation}as Conversation,issuer:message.actor,...structuredClone(options),issuedAt:now,nonce:randomBytes(16).toString("base64url"),token:""};
   const signed={...p,token:policyMac(p)};if(!validPolicy(signed)||await permission(signed,undefined,signal)||!validPolicy(signed)||signal.aborted)return;return structuredClone(signed);
  },
  async derive(input:QqBotModerationPolicy,options:QqBotModerationActionOptions,signal:AbortSignal):Promise<QqBotModerationGrant|undefined>{
   const p=structuredClone(input);if(!validPolicy(p)||!validOptions(options,p)||await permission(p,options.subject,signal)||!validPolicy(p)||signal.aborted)return;
   const now=Date.now(),g:QqBotModerationGrant={policy:p,...structuredClone(options),issuedAt:now,expiresAt:Math.min(now+maxGrant,p.expiresAt),nonce:randomBytes(16).toString("base64url"),token:""};
   return structuredClone({...g,token:grantMac(g)});
  },
  async execute(input:QqBotModerationGrant,options:QqBotModerationActionOptions,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
   const row=object(input);if(!row||!exact(row,["policy","subject","deadline","requestKey","action","authority","issuedAt","expiresAt","nonce","token"]))return denied();
   const g=structuredClone(input),p=g.policy;if(!validPolicy(p)||!validOptions(options,p)||!validOptions({subject:g.subject,deadline:g.deadline,requestKey:g.requestKey,action:g.action,authority:g.authority},p)||
    options.subject!==g.subject||options.deadline!==g.deadline||options.requestKey!==g.requestKey||options.authority!==g.authority||actionKey(options.action)!==actionKey(g.action)||
    !integer(g.issuedAt)||!integer(g.expiresAt)||g.issuedAt>Date.now()||g.expiresAt<=Date.now()||g.expiresAt<=g.issuedAt||g.expiresAt-g.issuedAt>maxGrant||g.expiresAt>p.expiresAt||!nonce(g.nonce)||!token(g.token)||!same(grantMac(g),g.token))return denied();
   const journal=JSON.stringify([p.token,g.requestKey]);if(overflow||attempted.has(journal))return denied("already-attempted");
   const failure=await permission(p,g.subject,signal);if(failure)return failure;if(attempted.has(journal)||signal.aborted||!available(p.conversation))return denied("cancelled-or-revoked");
   attempted.add(journal);if(attempted.size>4096){overflow=true;return denied("journal-limit");}
   const c=p.conversation;
   const op:QqBotScopeOperation=g.action.type==="remove"?c.transportKind==="group"?{type:"group.remove-members",members:[g.subject]}:{type:"guild.remove-member",memberId:g.subject}:
    c.transportKind==="group"?{type:"group.mute-members",members:[{op:"add",memberId:g.subject,expiresAt:new Date(Date.now()+g.action.seconds*1000).toISOString()}]}:{type:"guild.mute-member",memberId:g.subject,seconds:g.action.seconds};
   return operation(c,op,signal);
  }
 };
}
