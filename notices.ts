import {object,opaqueId} from "./protocol-values.ts";
import type {QqBotConfig,QqBotConversation,QqBotScope} from "./protocol.ts";

export const noticeGroupNames=["group-members","group-lifecycle","c2c-lifecycle","guild-lifecycle","guild-members"] as const;
export type QqBotNoticeGroup=typeof noticeGroupNames[number];
const groups={
  GROUP_MEMBER_ADD:"group-members",GROUP_MEMBER_REMOVE:"group-members",GROUP_JOIN_REQUEST:"group-members",
  GROUP_ADD_ROBOT:"group-lifecycle",GROUP_DEL_ROBOT:"group-lifecycle",GROUP_MSG_RECEIVE:"group-lifecycle",GROUP_MSG_REJECT:"group-lifecycle",
  FRIEND_ADD:"c2c-lifecycle",FRIEND_DEL:"c2c-lifecycle",C2C_MSG_RECEIVE:"c2c-lifecycle",C2C_MSG_REJECT:"c2c-lifecycle",
  GUILD_CREATE:"guild-lifecycle",GUILD_UPDATE:"guild-lifecycle",GUILD_DELETE:"guild-lifecycle",
  CHANNEL_CREATE:"guild-lifecycle",CHANNEL_UPDATE:"guild-lifecycle",CHANNEL_DELETE:"guild-lifecycle",
  GUILD_MEMBER_ADD:"guild-members",GUILD_MEMBER_UPDATE:"guild-members",GUILD_MEMBER_REMOVE:"guild-members",
} as const;
export type QqBotNoticeType=keyof typeof groups;
export interface QqBotNotice {
  readonly scope:QqBotScope;readonly type:QqBotNoticeType;readonly eventId?:string;
  readonly conversation?:QqBotConversation;readonly guildId?:string;readonly subjectId?:string;readonly operatorId?:string;
  readonly timestamp?:number|string;readonly name?:string;readonly roles?:readonly string[];
  readonly request?:{readonly id:string;readonly username?:string;readonly appliedAt?:string;readonly source?:string;
    readonly invitedBy?:string;readonly riskTips?:string;readonly verification?:{readonly method?:string;readonly message?:string;
      readonly questions?:readonly {readonly question:string;readonly answer:string}[]};readonly autoApproved?:{readonly strategyId:string}};
}
export function noticeGroup(type:string):QqBotNoticeGroup|undefined{return Object.hasOwn(groups,type)?groups[type as QqBotNoticeType]:undefined;}
const text=(value:unknown,max=2048)=>typeof value==="string"&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)?value:undefined;
/** Only documented native fields are projected; union IDs and arbitrary payloads never cross the boundary. */
export function parseQqBotNotice(type:string,input:unknown,config:QqBotConfig,eventId?:string):QqBotNotice|undefined{
  const group=noticeGroup(type),body=object(input);if(!group||!body||body.application_id!==undefined&&body.application_id!==config.appId)return;
  const n:{-readonly[K in keyof QqBotNotice]:QqBotNotice[K]}={type:type as QqBotNoticeType,
    scope:{adapter:"qqbot",platform:"qq",instance:config.instance,account:config.appId}};
  const actualEventId=opaqueId(eventId);if(actualEventId)n.eventId=actualEventId;
  if(typeof body.timestamp==="number"&&Number.isSafeInteger(body.timestamp)&&body.timestamp>=0)n.timestamp=body.timestamp;
  else if(typeof body.timestamp==="string"&&body.timestamp.length<=64&&Number.isFinite(Date.parse(body.timestamp)))n.timestamp=body.timestamp;
  const operator=opaqueId(body.op_member_openid??body.op_user_id);if(operator)n.operatorId=operator;
  if(group==="group-members"||group==="group-lifecycle"){
    if(config.groupAndPrivate===false)return;const id=opaqueId(body.group_openid);if(!id)return;
    n.conversation={kind:"group",transportKind:"group",id};
    if(group==="group-members"){const actor=opaqueId(body.member_openid);if(!actor)return;n.subjectId=actor;}
    if(type==="GROUP_JOIN_REQUEST"){
      const id=opaqueId(body.join_request_id);if(!id)return;
      const verify=object(body.verify_info),approved=object(body.auto_approved),strategyId=opaqueId(approved?.strategy_id);
      const questions=Array.isArray(verify?.review_qa_list)&&verify.review_qa_list.length<=20?verify.review_qa_list.flatMap(item=>{
        const q=object(item),question=text(q?.question),answer=text(q?.answer);return question!==undefined&&answer!==undefined?[{question,answer}]:[];
      }):undefined;
      n.request={id,username:text(body.username,256),appliedAt:text(body.apply_at,64),source:text(body.apply_source,64),
        invitedBy:opaqueId(body.invited_by),riskTips:text(body.risk_tips),
        ...(verify&&{verification:{method:text(verify.method,64),message:text(verify.verify_message),questions}}),
        ...(strategyId&&{autoApproved:{strategyId}})};
    }
  }else if(group==="c2c-lifecycle"){
    if(config.groupAndPrivate===false)return;const id=opaqueId(body.openid);if(!id)return;
    n.subjectId=id;n.conversation={kind:"private",transportKind:"c2c",id};
  }else{
    if(config.guild===undefined||config.guild==="off")return;
    const guildId=opaqueId(type.startsWith("GUILD_MEMBER_")||type.startsWith("CHANNEL_")?body.guild_id:body.id);if(!guildId)return;n.guildId=guildId;
    if(type.startsWith("GUILD_MEMBER_")){
      const user=object(body.user),id=opaqueId(user?.id);if(!id)return;n.subjectId=id;n.name=text(body.nick,256)??text(user?.username,256);
      if(Array.isArray(body.roles)&&body.roles.length<=100&&body.roles.every(value=>opaqueId(value)))n.roles=Object.freeze([...body.roles] as string[]);
    }else if(type.startsWith("CHANNEL_")){
      const id=opaqueId(body.id);if(!id)return;n.subjectId=id;n.name=text(body.name,256);
      if(body.type===0)n.conversation={kind:"channel",transportKind:"guild",id,parentId:guildId};
    }else n.name=text(body.name,256);
  }
  return n;
}

/** Internal revocation/state events; receiving one never grants permission to notify users. */
export function isQqBotLifecycleNotice(notice:QqBotNotice):boolean{
  return ["GROUP_DEL_ROBOT","GROUP_MSG_REJECT","GROUP_MSG_RECEIVE","FRIEND_DEL","C2C_MSG_REJECT","C2C_MSG_RECEIVE",
    "GUILD_DELETE","CHANNEL_DELETE","GROUP_MEMBER_REMOVE","GUILD_MEMBER_REMOVE","GUILD_MEMBER_UPDATE"].includes(notice.type);
}
