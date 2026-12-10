import {prepareQqBotParts,flattenParts,type QqBotMediaHelpers} from "./outgoing.ts";
import {createQqBotModerationGrants,type QqBotModerationPolicy,type QqBotModerationPolicyOptions,type QqBotModerationGrant,type QqBotModerationActionOptions,type QqBotModerationReadOptions} from "./moderation-grants.ts";
import type {QqBotGuildDiscoveryResult} from "./guild-discovery.ts";
import {createQqBotGuildMuteGrants,type QqBotGuildMuteGrant,type QqBotGuildMuteOptions} from "./guild-mute-grants.ts";
import {parseQqBotNotice,noticeGroup,isQqBotLifecycleNotice,type QqBotNotice} from "./notices.ts";
import type {QqBotScopeOperation,QqBotScopeOperationResult} from "./scope-operations.ts";
import type {QqBotMemberListResult} from "./members.ts";
import { createHmac, timingSafeEqual } from "node:crypto";
import { makeReply, QqBotApi, mediaByteLimit } from "./api.ts";
import { runQqBotGateway, type QqBotSocketFactory } from "./gateway.ts";
import { opaqueId, object, messageRouteKey, parseQqBotMessage, qqBotIntents, replyLifetime, replyLimit, validateConfig,
  type QqBotConfig, type QqBotReadMessageResult, type QqBotReadActorProfileResult, type QqBotTargetReadOperation, type QqBotMessage, type QqBotOutgoingPart, type QqBotReceipt, type QqBotProactiveTarget, type QqBotProactiveReceipt, type QqBotRoute, type QqBotRecallResult, type QqBotBatchReceipt, type QqBotConversation, type QqBotButton, type QqBotInteraction } from "./protocol.ts";

import { createQqBotWebhook } from "./webhook.ts";

interface ObservedMessage {
  readonly message: QqBotMessage;
  readonly expires: number;
  readonly receivedAt:number;
  sequence: number;
  readonly replyEventId?:string;
  readonly replyMessageId?:string;
}

export type QqBotInteractionReply = (parts: readonly QqBotOutgoingPart[]) => Promise<QqBotReceipt>;

export interface QqBotDependencies extends QqBotMediaHelpers {
  readonly request?: typeof fetch;
  readonly connectWebSocket?: QqBotSocketFactory;
  readonly onInteraction?: (event: QqBotInteraction, signal: AbortSignal, reply: QqBotInteractionReply) => Promise<0 | 1 | 2 | 3 | 4 | 5> | 0 | 1 | 2 | 3 | 4 | 5;
  /** Internal persistence only: no notification opt-in or new provider intents are implied. */
  readonly onLifecycle?: (notice: QqBotNotice, signal: AbortSignal) => void | Promise<void>;
  readonly onNotice?: (notice: QqBotNotice, signal: AbortSignal) => void | Promise<void>;
  readonly onReceiveError?: (error: unknown) => void;
}

/** Installs one explicitly configured QQ Bot account without numeric QQ permission aliases. */
export function createQqBotGateway(config: QqBotConfig, dependencies: QqBotDependencies = {}) {
  const account = Object.freeze({ ...config, markdown:config.markdown&&Object.freeze({...config.markdown}), allowedButtonSchemes: config.allowedButtonSchemes && Object.freeze([...config.allowedButtonSchemes]), proactive: config.proactive && Object.freeze([...config.proactive]), noticeGroups: config.noticeGroups && Object.freeze([...config.noticeGroups]), scopeOperations: config.scopeOperations && Object.freeze([...config.scopeOperations]) });
  validateConfig(account);
  const api = new QqBotApi(account, dependencies.request);
  const prepare=(conversation:QqBotConversation,parts:readonly QqBotOutgoingPart[],signal:AbortSignal)=>prepareQqBotParts(account,dependencies,conversation,parts,signal);
  const observed = new Map<string, ObservedMessage>();
  const sent = new Map<string, { conversation: QqBotConversation; expires: number; recall?: Promise<QqBotRecallResult> }>();
  const callbacks = new Map<string, { route: QqBotRoute; button: QqBotButton; expires: number; messageId: string }>();
  const interactions = new Set<string>();
  const moderatedRecalls=new Map<string,Promise<QqBotScopeOperationResult>>();
  const noticeIds = new Set<string>();
  let revocationOverflow=false;
  const blocked = new Map<string,"removed"|"rejected">();
  const destination = (conversation:{transportKind?:string;id:string}) => JSON.stringify([conversation.transportKind,conversation.id]);
  const blockedDestination = (conversation:QqBotConversation) => revocationOverflow || blocked.has(destination(conversation)) ||
    "parentId" in conversation && !!conversation.parentId && blocked.has(JSON.stringify(["guild-parent",conversation.parentId]));
  function applyNotice(notice:QqBotNotice){
    const removed=["GROUP_DEL_ROBOT","FRIEND_DEL","GUILD_DELETE","CHANNEL_DELETE"].includes(notice.type);
    const rejected=["GROUP_MSG_REJECT","C2C_MSG_REJECT"].includes(notice.type);
    const resumed=["GROUP_MSG_RECEIVE","C2C_MSG_RECEIVE"].includes(notice.type);
    const dest=notice.conversation?destination(notice.conversation):notice.type==="GUILD_DELETE"?JSON.stringify(["guild-parent",notice.guildId]):undefined;
    if(dest&&(removed||rejected)){
      blocked.set(dest,rejected?"rejected":"removed");
      if(blocked.size>4096){revocationOverflow=true;blocked.clear();}
      const affected=(conversation:{transportKind?:string;id:string;parentId?:string})=>notice.type==="GUILD_DELETE"?conversation.parentId===notice.guildId:destination(conversation)===dest;
      for(const [key,value]of observed)if(affected(value.message.conversation))observed.delete(key);
      for(const [key,value]of sent)if(affected(value.conversation))sent.delete(key);
      for(const [key,value]of callbacks)if(affected(value.route.conversation))callbacks.delete(key);
    }else if(dest&&resumed)blocked.delete(dest);
  }
  const interactionKey = (route: QqBotRoute, buttonId: string, data: string) => JSON.stringify([messageRouteKey(route), buttonId, data]);
  let lifecycle: AbortSignal | undefined;
  let online = false;
  let receiver: ((message: QqBotMessage) => Promise<void>) | undefined;
  const key = (route: QqBotRoute, messageId: string) => JSON.stringify([messageRouteKey(route), messageId]);
  function dispatch(type: string, body: unknown, outerEventId?: string) {
    const active = lifecycle;
    const receive = receiver;
    if (!active || active.aborted || !receive) return;
    const notice=parseQqBotNotice(type,body,account,outerEventId);
    if(notice){
      if(notice.eventId){if(noticeIds.has(notice.eventId))return;noticeIds.add(notice.eventId);if(noticeIds.size>4096)noticeIds.delete(noticeIds.values().next().value!);}
      applyNotice(notice);
      if(isQqBotLifecycleNotice(notice)&&dependencies.onLifecycle)
        void Promise.resolve().then(()=>{if(!active.aborted)return dependencies.onLifecycle!(notice,active);}).catch(error=>dependencies.onReceiveError?.(error));
      if(account.noticeGroups?.includes(noticeGroup(type)!)&&dependencies.onNotice)
        void Promise.resolve().then(()=>{if(!active.aborted)return dependencies.onNotice!(notice,active);}).catch(error=>dependencies.onReceiveError?.(error));
      return;
    }
    if (type === "INTERACTION_CREATE" && account.interactions === true) {
      void dispatchInteraction(body, active, outerEventId).catch(() => undefined); return;
    }
    const message = parseQqBotMessage(type, body, account);
    if (!message) return;
    const now = Date.now();
    const expires = Math.min(now, Date.parse(message.providerTimestamp)) + replyLifetime(message.conversation);
    if (expires <= now) return;
    const id = key(message, message.messageId);
    if (observed.has(id)) return;
    observed.set(id, { message, expires, receivedAt:now, sequence: 0 });
    if (observed.size > 4096) observed.delete(observed.keys().next().value!);
    void Promise.resolve().then(async () => {
      if (!active.aborted) await receive(message);
    }).catch(error => { dependencies.onReceiveError?.(error); });
  }
  async function dispatchInteraction(input: unknown, signal: AbortSignal, outerEventId?: string) {
    const body = object(input), data = object(body?.data), resolved = object(data?.resolved);
    const eventId = opaqueId(body?.id);
    if (!eventId || eventId.startsWith("INTERACTION_CREATE:") || body?.application_id !== undefined && body.application_id !== account.appId) return;
    const type = body?.type ?? data?.type;
    if (type !== 11 && type !== 12) return;
    // Current official acknowledgement contract permits exactly one reply for each d.id.
    if (interactions.has(eventId)) return;
    interactions.add(eventId); if (interactions.size > 2048) interactions.delete(interactions.values().next().value!);
    if (type === 12) { await api.acknowledgeInteraction(eventId,4,signal); return; }
    const suppliedButtonId = opaqueId(resolved?.button_id);
    const value = typeof resolved?.button_data === "string" && resolved.button_data.length <= 2048 ? resolved.button_data : undefined;
    if (value === undefined) { await api.acknowledgeInteraction(eventId,4,signal); return; }
    const actor = opaqueId(body?.group_member_openid ?? body?.user_openid ?? resolved?.user_id);
    let conversation: QqBotConversation | undefined;
    if ((body?.scene === "group" || body?.chat_type === 1) && account.groupAndPrivate !== false) {
      const id = opaqueId(body.group_openid); if (id) conversation = {kind:"group",transportKind:"group",id};
    } else if ((body?.scene === "c2c" || body?.chat_type === 2) && account.groupAndPrivate !== false && actor) {
      conversation = {kind:"private",transportKind:"c2c",id:actor};
    } else if (body?.scene === "guild" || body?.chat_type === 0) {
      const guildId = opaqueId(body.guild_id), channelId = opaqueId(body.channel_id);
      if (guildId && channelId && account.guild !== "off") conversation = {kind:"channel",transportKind:"guild",id:channelId,parentId:guildId};
      else if (guildId && account.guildDirect) conversation = {kind:"private",transportKind:"dm",id:guildId};
    }
    const scope = {adapter:"qqbot",platform:"qq",instance:account.instance,account:account.appId} as const;
    const route = conversation && {scope,conversation};
    const matching = route && !suppliedButtonId ? [...callbacks.values()].filter(candidate => candidate.expires > Date.now() &&
      messageRouteKey(candidate.route) === messageRouteKey(route) && candidate.button.action.data === value) : [];
    const known = route && (suppliedButtonId ? callbacks.get(interactionKey(route, suppliedButtonId, value)) : matching?.length === 1 ? matching[0] : undefined);
    const buttonId = suppliedButtonId ?? known?.button.id;
    const replyEventId = route && ["c2c","group"].includes(route.conversation.transportKind) ?
      opaqueId(outerEventId) ?? opaqueId("INTERACTION_CREATE:" + eventId) : undefined;
    const permission = known?.button.action.permission ?? {type:"all" as const};
    if(account.callbackCommands&&actor&&route&&known&&buttonId&&known.expires>Date.now()&&receiver&&
      permission.type!=="admin"&&permission.type!=="roles"&&!(permission.type==="users"&&!permission.ids?.includes(actor))){
      const message:QqBotMessage={scope,conversation:route.conversation,actor,messageId:"callback:"+eventId,providerTimestamp:new Date().toISOString(),parts:[{type:"text",text:value}],replyTo:known.messageId};
      observed.set(key(message,message.messageId),{message,expires:Date.now()+replyLifetime(message.conversation),receivedAt:Date.now(),sequence:0,replyEventId,replyMessageId:known.messageId});
      if(observed.size>4096)observed.delete(observed.keys().next().value!);
      const receive=receiver;
      await api.acknowledgeInteraction(eventId,0,signal);
      void Promise.resolve().then(()=>{if(!signal.aborted)return receive(message);}).catch(error=>dependencies.onReceiveError?.(error));
      return;
    }
    let code: 0 | 1 | 2 | 3 | 4 | 5 = 4;
    if (actor && route && known && buttonId && known.expires > Date.now() && dependencies.onInteraction &&
        !(permission.type === "users" && !permission.ids?.includes(actor))) {
      const timeout = new AbortController();
      const active = AbortSignal.any([signal, timeout.signal]);
      const timer = setTimeout(() => timeout.abort(), 2_000);
      let onAbort: (() => void) | undefined;
      let replySequence = 0;
      const reply: QqBotInteractionReply = async parts => {
        if (active.aborted || !lifecycle || lifecycle.aborted || known.expires <= Date.now()) return {status:"rejected"};
        if (!replyEventId) return {status:"unsupported"};
        if (replySequence >= replyLimit(route.conversation)) return {status:"rejected"};
        const prepared=await prepare(route.conversation,parts,active);
        const content = makeReply(route.conversation,prepared,account.allowedButtonSchemes); if (!content) return {status:"unsupported"};
        const receipt = await api.replyEvent(route.conversation,replyEventId,++replySequence,content,active);
        rememberReceipt(route,parts,receipt,active,route.conversation);
        return receipt;
      };
      try {
        const expired = new Promise<1>(resolve => {
          onAbort = () => resolve(1);
          active.addEventListener("abort", onAbort, {once:true});
          if (active.aborted) resolve(1);
        });
        const outcome = await Promise.race([expired, dependencies.onInteraction({scope,conversation:route.conversation,actor,eventId,buttonId,data:value,
          messageId:known.messageId,permission,replyEventId}, active, reply)]);
        code = [0,1,2,3,4,5].includes(outcome) ? outcome : 1;
      } catch { code = 1; }
      finally { clearTimeout(timer); if (onAbort) active.removeEventListener("abort", onAbort); timeout.abort(); }
    }
    if (!signal.aborted) await api.acknowledgeInteraction(eventId, code, signal);
  }
  function proactiveKey(target: Pick<QqBotProactiveTarget, "scope" | "conversation">): string | undefined {
    const scope = object(target?.scope), conversation = object(target?.conversation);
    if (!scope || !conversation || scope.adapter !== "qqbot" || scope.platform !== "qq" || scope.instance !== account.instance || scope.account !== account.appId ||
        !opaqueId(conversation.id)) return;
    const scene = conversation.transportKind;
    if (scene === "group" && conversation.kind !== "group" || scene === "guild" && conversation.kind !== "channel" ||
        ["c2c", "dm"].includes(String(scene)) && conversation.kind !== "private" || !["c2c", "group", "guild", "dm"].includes(String(scene))) return;
    if (scene === "guild" && !opaqueId(conversation.parentId) || conversation.parentId !== undefined && !opaqueId(conversation.parentId) ||
        ["c2c", "group"].includes(String(scene)) && conversation.parentId !== undefined) return;
    return JSON.stringify(["lotus-qqbot-notification-v1",scope.adapter,scope.platform,scope.instance,scope.account,
      conversation.kind,scene,conversation.id,conversation.parentId??null]);
  }
  const signTarget = (key: string) => createHmac("sha256", account.appSecret).update(key).digest("base64url");
  function verifiedProactiveTarget(target: QqBotProactiveTarget): QqBotProactiveTarget | undefined {
    if (!object(target) || !object(target.scope) || !object(target.conversation)) return;
    const bound: QqBotProactiveTarget = {scope:{...target.scope},conversation:{...target.conversation},token:target.token};
    const proof=proactiveKey(bound);
    if (!proof || typeof bound.token!=="string" || !/^[A-Za-z0-9_-]{43}$/u.test(bound.token) ||
        !timingSafeEqual(Buffer.from(bound.token),Buffer.from(signTarget(proof)))) return;
    return bound;
  }
  function rememberReceipt(route: QqBotRoute, parts: readonly QqBotOutgoingPart[], receipt: QqBotReceipt, signal: AbortSignal, conversation: QqBotConversation) {
    if (receipt.status !== "accepted" || !lifecycle || lifecycle.aborted || signal.aborted) return;
    sent.set(key(route, receipt.messageId), { conversation, expires: Date.now() + 120_000 });
    if (sent.size > 4096) sent.delete(sent.keys().next().value!);
    for (const part of flattenParts(parts)) if (part.type === "keyboard" && "rows" in part) {
      for (const row of part.rows) for (const button of row.buttons) if (button.action.type === "callback") {
        callbacks.set(interactionKey(route, button.id, button.action.data), {route,button:structuredClone(button),
          messageId:receipt.messageId,expires:Date.now()+5*60_000});
        if (callbacks.size>2048) callbacks.delete(callbacks.keys().next().value!);
      }
    }
  }
  async function send(route: QqBotRoute, parts: readonly QqBotOutgoingPart[], signal: AbortSignal, alreadyPrepared=false): Promise<QqBotReceipt> {
    if (!lifecycle || lifecycle.aborted || signal.aborted || !online) return { status: "unknown" };
    if (!route.replyTo) return { status: "unsupported" };
    const known = observed.get(key(route, route.replyTo));
    if (!known || known.expires <= Date.now()) return { status: "rejected" };
    const { conversation, messageId } = known.message;
    if (known.sequence >= replyLimit(conversation)) return { status: "rejected" };
    let prepared:QqBotOutgoingPart[];try{prepared=alreadyPrepared?[...parts]:await prepare(conversation,parts,AbortSignal.any([lifecycle,signal]));}catch{return {status:"unsupported"};}
    const content = makeReply(conversation, prepared, account.allowedButtonSchemes);
    if (!content) return { status: "unsupported" };
    const active=AbortSignal.any([lifecycle,signal]);
    if(active.aborted||!online||observed.get(key(route,route.replyTo!))!==known||blockedDestination(conversation)||known.expires<=Date.now()||known.sequence>=replyLimit(conversation))return {status:"rejected"};
    const receipt = known.replyEventId?await api.replyEvent(conversation,known.replyEventId,++known.sequence,content,active):await api.reply(conversation, known.replyMessageId??messageId, ++known.sequence, content,active);
    rememberReceipt(route, parts, receipt, signal, conversation);
    return receipt;
  }
  const moderation=createQqBotModerationGrants(account,(conversation,operation,signal)=>api.scopeOperation(conversation,operation,signal),
    conversation=>!!lifecycle&&!lifecycle.aborted&&online&&!blockedDestination(conversation));
  const muteGrants=createQqBotGuildMuteGrants(account,(conversation,operation,signal)=>api.scopeOperation(conversation,operation,signal),
    conversation=>!!lifecycle&&!lifecycle.aborted&&online&&!blockedDestination(conversation));
  const webhook = createQqBotWebhook(account.appId, account.appSecret, dispatch);
  return {
    async handleWebhook(request: Request): Promise<Response> {
      if (account.transport !== "webhook" || !lifecycle || lifecycle.aborted) return new Response(null, { status: 503 });
      return webhook(request);
    },
    async start(receive: (message: QqBotMessage) => Promise<void>, signal: AbortSignal): Promise<void> {
      if (signal.aborted) return;
      if (lifecycle) throw new Error("QQ 官方 Bot 已经运行。");
      lifecycle = signal;
      receiver = receive;
      try {
        if (account.transport === "webhook") {
          online = true;
          await new Promise<void>(resolve => {
            signal.addEventListener("abort", () => resolve(), { once: true });
            if (signal.aborted) resolve();
          });
          return;
        }
        await runQqBotGateway(api, qqBotIntents(account), {
          online(ready) { online = ready; },
          dispatch,
        }, signal, dependencies.connectWebSocket);
      } finally {
        lifecycle = undefined;
        receiver = undefined;
        online = false;
        observed.clear();
        sent.clear();
        callbacks.clear(); interactions.clear();
      }
    },
    async scopeOperation(route: QqBotRoute, operation: QqBotScopeOperation, signal: AbortSignal): Promise<QqBotScopeOperationResult> {
      const rejected = (): QqBotScopeOperationResult => ({status:"rejected",failure:{stage:"authorization",reason:"scope"}});
      if (!operation || !account.scopeOperations?.includes(operation.type)) return {status:"unsupported"};
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online || !route.replyTo) return rejected();
      const known=observed.get(key(route,route.replyTo)); if (!known || known.expires<=Date.now()) return rejected();
      return api.scopeOperation(known.message.conversation,operation,AbortSignal.any([lifecycle,signal]));
    },
    async listMembers(route: QqBotRoute, signal: AbortSignal): Promise<QqBotMemberListResult> {
      const empty = (status:"rejected"|"unsupported"): QqBotMemberListResult => ({status,members:[],pages:0});
      if (!account.members) return empty("unsupported");
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online || !route.replyTo) return empty("rejected");
      const known = observed.get(key(route,route.replyTo)); if (!known || known.expires <= Date.now()) return empty("rejected");
      const {scope,conversation}=known.message;
      const membership = conversation.transportKind === "group" ? {kind:"group" as const,id:conversation.id} :
        (conversation.transportKind === "guild" || conversation.transportKind === "dm") && conversation.parentId ? {kind:"guild" as const,id:conversation.parentId} : undefined;
      if (!membership) return empty("unsupported");
      const result=await api.members(membership,AbortSignal.any([lifecycle,signal]));
      return {...result,scope,conversation};
    },
    async recallModeratedMessage(policy:QqBotModerationPolicy,route:QqBotRoute,options:{readonly authority:string},signal:AbortSignal):Promise<QqBotScopeOperationResult>{
      const reject=(reason="scope"):QqBotScopeOperationResult=>({status:"rejected",failure:{stage:"authorization",reason}});
      if(!account.moderationRecall)return {status:"unsupported"};
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return reject();
      const known=observed.get(key(route,route.replyTo));if(!known||known.expires<=Date.now())return reject();
      const c=known.message.conversation;if(c.transportKind!=="group"&&c.transportKind!=="guild"||c.transportKind==="guild"&&account.guild!=="private")return {status:"unsupported"};
      const expires=Math.min(known.receivedAt,Date.parse(known.message.providerTimestamp))+120_000;if(expires<=Date.now())return reject("expired");
      const active=AbortSignal.any([lifecycle,signal]),failure=await moderation.authorizeRecall(policy,known.message,options,active);if(failure)return failure;
      if(active.aborted||!online||blockedDestination(c)||expires<=Date.now())return reject("cancelled-or-expired");
      const id=key(known.message,known.message.messageId),existing=moderatedRecalls.get(id);if(existing)return existing;
      if(moderatedRecalls.size>=4096)return reject("journal-limit");
      const pending=api.recallIncoming(c,known.message.messageId,active);moderatedRecalls.set(id,pending);return pending;
    },
    async issueModerationPolicy(route:QqBotRoute,options:QqBotModerationPolicyOptions,signal:AbortSignal):Promise<QqBotModerationPolicy|undefined>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return;
      const known=observed.get(key(route,route.replyTo));if(!known||known.expires<=Date.now())return;
      return moderation.issue(known.message,options,AbortSignal.any([lifecycle,signal]));
    },
    async readModerationPolicy(policy:QqBotModerationPolicy,options:QqBotModerationReadOptions,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online)return {status:"rejected",failure:{stage:"authorization",reason:"cancelled-or-offline"}};
      return moderation.read(policy,options,AbortSignal.any([lifecycle,signal]));
    },
    async deriveModerationGrant(policy:QqBotModerationPolicy,options:QqBotModerationActionOptions,signal:AbortSignal):Promise<QqBotModerationGrant|undefined>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online)return;
      return moderation.derive(policy,options,AbortSignal.any([lifecycle,signal]));
    },
    async executeModerationGrant(grant:QqBotModerationGrant,options:QqBotModerationActionOptions,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online)return {status:"rejected",failure:{stage:"authorization",reason:"cancelled-or-offline"}};
      return moderation.execute(grant,options,AbortSignal.any([lifecycle,signal]));
    },
    async readActorProfile(route:QqBotRoute,actorId:string,signal:AbortSignal):Promise<QqBotReadActorProfileResult>{
      if(!account.userInfo||account.groupAndPrivate===false)return {status:"unsupported"};
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return {status:"rejected"};
      const known=observed.get(key(route,route.replyTo));
      // The user-info endpoint consumes C2C user_openid, never a group member_openid or guild user ID.
      if(!known||known.expires<=Date.now()||known.message.conversation.transportKind!=="c2c"||actorId!==known.message.actor||blockedDestination(known.message.conversation))return {status:"rejected"};
      return api.readActorProfile(actorId,AbortSignal.any([lifecycle,signal]));
    },
    async listJoinedGuilds(route:QqBotRoute,signal:AbortSignal):Promise<QqBotGuildDiscoveryResult>{
      const empty=(status:QqBotGuildDiscoveryResult["status"]):QqBotGuildDiscoveryResult=>({status,guilds:[],pages:0});
      if(!account.guildDiscovery||!account.guild||account.guild==="off")return empty("unsupported");
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return empty("rejected");
      const known=observed.get(key(route,route.replyTo));if(!known||known.expires<=Date.now()||known.message.conversation.transportKind!=="guild")return empty("rejected");
      return api.listJoinedGuilds(AbortSignal.any([lifecycle,signal]));
    },
    async issueGuildMuteGrant(route:QqBotRoute,options:QqBotGuildMuteOptions,signal:AbortSignal):Promise<QqBotGuildMuteGrant|undefined>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return;
      const known=observed.get(key(route,route.replyTo));if(!known||known.expires<=Date.now())return;
      return muteGrants.issue(known.message,options,AbortSignal.any([lifecycle,signal]));
    },
    async executeGuildMuteGrant(grant:QqBotGuildMuteGrant,options:QqBotGuildMuteOptions,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
      if(!lifecycle||lifecycle.aborted||!online||signal.aborted)return {status:"rejected",failure:{stage:"authorization",reason:"cancelled-or-offline"}};
      return muteGrants.execute(grant,options,AbortSignal.any([lifecycle,signal]));
    },
    async readMessage(route:QqBotRoute,messageId:string,signal:AbortSignal):Promise<QqBotReadMessageResult>{
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo||!opaqueId(messageId))return {status:"rejected"};
      const known=observed.get(key(route,route.replyTo));
      if(!known||known.expires<=Date.now()||known.message.replyTo!==messageId)return {status:"rejected"};
      const cached=observed.get(key(known.message,messageId));
      if(cached&&cached.expires>Date.now())return {status:"ok",message:structuredClone(cached.message)};
      if(known.message.conversation.transportKind!=="guild")return {status:"unsupported"};
      return api.readMessage(known.message.conversation,messageId,AbortSignal.any([lifecycle,signal]));
    },
    /** Call only from the host's explicit subscription flow, never merely because a message arrived. */
    createProactiveTarget(route: QqBotRoute): QqBotProactiveTarget | undefined {
      if (!lifecycle || lifecycle.aborted || !online || !route.replyTo) return;
      const known = observed.get(key(route, route.replyTo));
      if (!known || known.expires <= Date.now() || !account.proactive?.includes(known.message.conversation.transportKind)) return;
      const scope = Object.freeze({...known.message.scope}), conversation = Object.freeze({...known.message.conversation});
      // A fresh explicit subscription can restore a removed destination, never override a recipient's reject event.
      if(blocked.get(destination(conversation))==="removed")blocked.delete(destination(conversation));
      if("parentId" in conversation&&conversation.parentId&&blocked.get(JSON.stringify(["guild-parent",conversation.parentId]))==="removed")blocked.delete(JSON.stringify(["guild-parent",conversation.parentId]));
      if(blockedDestination(conversation))return;
      const proof = proactiveKey({scope,conversation}); if (!proof) return;
      return Object.freeze({scope,conversation,token:signTarget(proof)});
    },
    async listMembersFromTarget(target:QqBotProactiveTarget,signal:AbortSignal):Promise<QqBotMemberListResult>{
      const empty=(status:"rejected"|"unsupported"):QqBotMemberListResult=>({status,members:[],pages:0});
      if(!account.members)return empty("unsupported");
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online)return empty("rejected");
      const bound=verifiedProactiveTarget(target);if(!bound||blockedDestination(bound.conversation))return empty("rejected");
      const {scope,conversation}=bound;if(!account.proactive?.includes(conversation.transportKind))return empty("unsupported");
      const membership=conversation.transportKind==="group"?{kind:"group" as const,id:conversation.id}:
        (conversation.transportKind==="guild"||conversation.transportKind==="dm")&&conversation.parentId?{kind:"guild" as const,id:conversation.parentId}:undefined;
      if(!membership)return empty("unsupported");
      return {...await api.members(membership,AbortSignal.any([lifecycle,signal])),scope,conversation};
    },
    async readTargetScope(target:QqBotProactiveTarget,operation:QqBotTargetReadOperation,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
      const reject=():QqBotScopeOperationResult=>({status:"rejected",failure:{stage:"authorization",reason:"scope"}});
      if(!lifecycle||lifecycle.aborted||signal.aborted||!online)return reject();
      const bound=verifiedProactiveTarget(target);if(!bound||blockedDestination(bound.conversation))return reject();
      if(!account.proactive?.includes(bound.conversation.transportKind))return {status:"unsupported"};
      const input=object(operation),type=input?.type;
      const allowed=["group.bot-state","group.member","guild.self","guild.channel-info","guild.member","guild.channel-permissions"];
      if(typeof type!=="string"||!allowed.includes(type)||!account.scopeOperations?.some(name=>name===type))return {status:"unsupported"};
      const c=bound.conversation;
      if(type.startsWith("group.")&&c.transportKind!=="group"||type.startsWith("guild.")&&!["guild","dm"].includes(c.transportKind))return reject();
      return api.scopeOperation(c,structuredClone(operation),AbortSignal.any([lifecycle,signal]));
    },
    /** Revalidate a durable task actor from an existing signed target; this capability never accepts writes. */
    async readMemberFromTarget(target: QqBotProactiveTarget, memberId: string, signal: AbortSignal): Promise<QqBotScopeOperationResult> {
      const reject = (): QqBotScopeOperationResult => ({status:"rejected",failure:{stage:"authorization",reason:"scope"}});
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online || !opaqueId(memberId)) return reject();
      const bound=verifiedProactiveTarget(target);if(!bound||blockedDestination(bound.conversation))return reject();
      if (!account.proactive?.includes(bound.conversation.transportKind)) return {status:"unsupported"};
      const type=bound.conversation.transportKind==="group"?"group.member":
        (bound.conversation.transportKind==="guild"||bound.conversation.transportKind==="dm")&&bound.conversation.parentId?"guild.member":undefined;
      if (!type || !account.scopeOperations?.includes(type)) return {status:"unsupported"};
      return api.scopeOperation(bound.conversation,{type,memberId},AbortSignal.any([lifecycle,signal]));
    },
    async sendProactive(target: QqBotProactiveTarget, parts: readonly QqBotOutgoingPart[], signal: AbortSignal): Promise<QqBotProactiveReceipt> {
      const reject = (): QqBotProactiveReceipt => ({status:"rejected",failure:{stage:"authorization",reason:"permission"}});
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online) return reject();
      const bound=verifiedProactiveTarget(target);if(!bound||blockedDestination(bound.conversation))return reject();
      if (!account.proactive?.includes(bound.conversation.transportKind)) return {status:"unsupported"};
      let prepared:QqBotOutgoingPart[];try{prepared=await prepare(bound.conversation,parts,AbortSignal.any([lifecycle,signal]));}catch{return {status:"unsupported"};}
      const content = makeReply(bound.conversation, prepared, account.allowedButtonSchemes);
      if (!content) return {status:"unsupported"};
      const active = AbortSignal.any([lifecycle,signal]);
      if(active.aborted||!online||blockedDestination(bound.conversation))return reject();
      const receipt = await api.proactive(bound.conversation, content, active);
      rememberReceipt(bound,parts,receipt,active,bound.conversation);
      return receipt;
    },
    async openGuildDirect(route:QqBotRoute,memberId:string,signal:AbortSignal):Promise<QqBotProactiveTarget|undefined>{
      if(!account.guildDirect||!lifecycle||lifecycle.aborted||signal.aborted||!online||!route.replyTo)return;
      const known=observed.get(key(route,route.replyTo));
      if(!known||known.expires<=Date.now()||known.message.conversation.transportKind!=="guild"||blockedDestination(known.message.conversation))return;
      const conversation=await api.createDirectSession(known.message.conversation.parentId,memberId,AbortSignal.any([lifecycle,signal]));
      if(!conversation)return;
      const scope=known.message.scope,proof=proactiveKey({scope,conversation});
      if(proof)return {scope,conversation,token:signTarget(proof)};
    },
    send:(route:QqBotRoute,parts:readonly QqBotOutgoingPart[],signal:AbortSignal)=>send(route,parts,signal),
    async sendMany(route: QqBotRoute, messages: readonly (readonly QqBotOutgoingPart[])[], signal: AbortSignal): Promise<QqBotBatchReceipt> {
      let total = Array.isArray(messages) ? messages.length : 0;
      const receipts: QqBotReceipt[] = [];
      let completed = 0;
      const result = (status: QqBotBatchReceipt["status"]): QqBotBatchReceipt => ({ status, receipts, completed, remaining: total - receipts.length });
      if (!Array.isArray(messages) || total < 1 || total > 100) return result("unsupported");
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online || !route.replyTo) return result("rejected");
      const known = observed.get(key(route, route.replyTo));
      if (!known || known.expires <= Date.now()) return result("rejected");
      let bytes = 0;
      try{for(const parts of messages)for(const part of flattenParts(parts))if("bytes" in part){
        if(!(part.bytes instanceof Uint8Array))return result("unsupported");bytes+=part.bytes.byteLength;
        if(bytes>mediaByteLimit)return result("unsupported");
      }}catch{return result("unsupported");}
      bytes=0;
      const preparedMessages:QqBotOutgoingPart[][]=[];
      for (const parts of messages) {
        if (!Array.isArray(parts) || !parts.length || parts.length > 128) return result("unsupported");
        let prepared:QqBotOutgoingPart[];
        try{prepared=await prepare(known.message.conversation,parts,AbortSignal.any([lifecycle,signal]));}catch{return result("unsupported");}
        let segment:QqBotOutgoingPart[]=[];let hasMedia=false;
        for(const part of prepared){
          if("bytes" in part){bytes+=part.bytes.byteLength;if(hasMedia){preparedMessages.push(segment);segment=[];}hasMedia=true;}
          segment.push(part);
        }
        if(segment.length)preparedMessages.push(segment);
        if (bytes > mediaByteLimit) return result("unsupported");
      }
      if(!preparedMessages.length||preparedMessages.length>100||preparedMessages.some(parts=>!makeReply(known.message.conversation,parts,account.allowedButtonSchemes)))return result("unsupported");
      total=preparedMessages.length;
      const active = AbortSignal.any([lifecycle, signal]);
      for (const parts of preparedMessages) {
        if (active.aborted || known.expires <= Date.now() || known.sequence >= replyLimit(known.message.conversation)) return result(completed ? "partial" : "rejected");
        // Official channel API is limited to five messages per second. This batch stays below that ceiling.
        if (completed && known.message.conversation.transportKind === "guild") {
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); active.removeEventListener("abort", done); resolve(); };
            const timer = setTimeout(done, 250); active.addEventListener("abort", done, { once:true });
            if (active.aborted) done();
          });
          if (active.aborted) return result("partial");
        }
        const receipt = await send(route, parts, active,true);
        receipts.push(receipt);
        if (receipt.status !== "accepted") return result(receipt.status === "unknown" ? "unknown" : completed ? "partial" : receipt.status);
        completed++;
      }
      return result("complete");
    },
    async recall(route: QqBotRoute, messageId: string, signal: AbortSignal): Promise<QqBotRecallResult> {
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online) return "rejected";
      const own = sent.get(key(route, messageId));
      if (!own) return "unsupported";
      if (own.expires <= Date.now()) return "rejected";
      return own.recall ??= api.recall(own.conversation, messageId, AbortSignal.any([lifecycle, signal]));
    },
  };
}
