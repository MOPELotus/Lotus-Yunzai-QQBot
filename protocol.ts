import { renderedAttachments } from "./rendered-attachments.ts";
import {noticeGroupNames,type QqBotNoticeGroup} from "./notices.ts";
import {opaqueId,object} from "./protocol-values.ts";
import {scopeOperationNames,type QqBotScopeOperationName} from "./scope-operations.ts";
// QQ Open Platform event formats, documented at Tencent bot-docs 645787a.
export interface QqBotConfig {
  readonly instance: string;
  readonly transport?: "ws" | "webhook";
  readonly appId: string;
  readonly appSecret: string;
  readonly sandbox?: boolean;
  readonly markdown?: {readonly mode: "raw" | "template" | "inline" | "legacy"; readonly templateId?: string; readonly textKey?: string};
  readonly imageMaxBytes?: number;
  readonly callbackCommands?: boolean;
  readonly urlToQr?: boolean;
  readonly groupAndPrivate?: boolean;
  readonly interactions?: boolean;
  readonly members?: boolean;
  readonly guildDiscovery?:boolean;
  readonly userInfo?:boolean;
  readonly moderationRecall?:boolean;
  readonly noticeGroups?: readonly QqBotNoticeGroup[];
  readonly scopeOperations?: readonly QqBotScopeOperationName[];
  readonly allowedButtonSchemes?: readonly string[];
  readonly proactive?: readonly QqBotConversation["transportKind"][];
  readonly guild?: "public" | "private" | "off";
  readonly guildDirect?: boolean;
}

export type QqBotConversation =
  | { readonly kind: "private"; readonly transportKind: "c2c"; readonly id: string }
  | { readonly kind: "group"; readonly transportKind: "group"; readonly id: string }
  | { readonly kind: "channel"; readonly transportKind: "guild"; readonly id: string; readonly parentId: string }
  | { readonly kind: "private"; readonly transportKind: "dm"; readonly id: string; readonly parentId?: string };

export interface QqBotScope {
  readonly adapter: "qqbot";
  readonly instance: string;
  readonly platform: "qq";
  readonly account: string;
}
export type QqBotMedia = "image" | "audio" | "video" | "file";
type TextPart = { readonly type: "text"; readonly text: string };
type Mention = { readonly type: "mention"; readonly id: string };
export type QqBotIncomingPart = TextPart | Mention |
  { readonly type: QqBotMedia; readonly id: string; readonly name?: string };
export interface QqBotButton {
  readonly id: string;
  readonly label: string;
  readonly visitedLabel?: string;
  readonly style?: 0 | 1 | 3 | 4;
  readonly groupId?: string;
  readonly action: {
    readonly type: "url" | "callback" | "command";
    readonly data: string;
    readonly permission?: { readonly type: "all" | "admin" | "users" | "roles"; readonly ids?: readonly string[] };
    readonly enter?: boolean;
    readonly anchor?: 1;
    readonly confirmation?: { readonly content: string; readonly confirmText?: string; readonly cancelText?: string };
    readonly reply?: boolean;
  };
}
export interface QqBotLinkCardPart {
  readonly type: "link-card";
  readonly title: string;
  readonly description: string;
  readonly url: string;
  readonly imageUrl: string;
}
export type QqBotMarkdownPart = { readonly type: "markdown"; readonly content: string } |
  { readonly type: "markdown"; readonly templateId: string; readonly params: readonly { readonly key: string; readonly values: readonly string[] }[] };
export type QqBotKeyboardPart = { readonly type: "keyboard"; readonly id: string } |
  { readonly type: "keyboard"; readonly rows: readonly { readonly buttons: readonly QqBotButton[] }[] };
export type QqBotRecallResult = "confirmed" | "rejected" | "unknown" | "unsupported";
export type QqBotOutgoingPart = TextPart | Mention | QqBotMarkdownPart | QqBotKeyboardPart | QqBotLinkCardPart |
  { readonly type: QqBotMedia; readonly bytes: Uint8Array; readonly name: string } |
  {readonly type:"node";readonly messages:readonly (readonly QqBotOutgoingPart[])[]} |
  {readonly type:"face";readonly id:string} |
  {readonly type:"ark"|"embed";readonly data:Readonly<Record<string,unknown>>} |
  {readonly type:"raw";readonly parts:readonly QqBotOutgoingPart[]};
export interface QqBotInteraction {
  readonly scope: QqBotScope;
  readonly conversation: QqBotConversation;
  readonly actor: string;
  readonly eventId: string;
  readonly replyEventId?: string;
  readonly buttonId: string;
  readonly data: string;
  readonly messageId?: string;
  readonly permission: QqBotButton["action"]["permission"];
}
export interface QqBotMessage {
  readonly scope: QqBotScope;
  readonly conversation: QqBotConversation;
  readonly actor: string;
  readonly actorProfile?: QqBotActorProfile;
  readonly messageId: string;
  readonly parts: readonly QqBotIncomingPart[];
  readonly providerTimestamp: string;
  readonly replyTo?: string;
}
export interface QqBotRoute {
  readonly scope: { readonly adapter: string; readonly instance: string; readonly platform?: string; readonly account: string };
  readonly conversation: { readonly kind: string; readonly transportKind?: string; readonly id: string; readonly parentId?: string };
  readonly replyTo?: string;
}
export type QqBotReceipt = { readonly status: "accepted"; readonly messageId: string; readonly timestamp?: string | number } |
  { readonly status: "rejected" | "unsupported" | "unknown" };

export interface QqBotProactiveTarget {
  readonly scope: QqBotScope;
  readonly conversation: QqBotConversation;
  /** A local consent capability, bound to this application, instance and conversation. */
  readonly token: string;
}
export interface QqBotDeliveryFailure {
  readonly stage: "authorization" | "authentication" | "upload" | "send";
  readonly reason: "permission" | "authentication" | "rate-limit" | "network" | "server" | "protocol" | "cancelled" | "pending-audit" | "unknown";
  readonly httpStatus?: number;
  readonly code?: number;
}
export type QqBotProactiveReceipt = QqBotReceipt & { readonly failure?: QqBotDeliveryFailure };

export interface QqBotBatchReceipt {
  readonly status: "complete" | "partial" | "rejected" | "unknown" | "unsupported";
  /** In order, including any final non-accepted attempt. IDs always belong to real individual receipts. */
  readonly receipts: readonly QqBotReceipt[];
  readonly completed: number;
  /** Messages not attempted; an unknown attempt is not included and must not be replayed. */
  readonly remaining: number;
}

const identifier = /^[a-z][a-z0-9-]{0,47}$/u;
export {opaqueId,object} from "./protocol-values.ts";

export function qqBotIntents(config: Pick<QqBotConfig, "groupAndPrivate" | "guild" | "guildDirect" | "interactions" | "noticeGroups">): number {
  return (config.groupAndPrivate !== false ? 1 << 25 : 0) |
    (config.guild === "public" ? 1 << 30 : config.guild === "private" ? 1 << 9 : 0) |
    (config.guildDirect ? 1 << 12 : 0) | (config.interactions ? 1 << 26 : 0) |
    (config.noticeGroups?.includes("group-members") ? 1 << 24 : 0) |
    (config.noticeGroups?.includes("guild-lifecycle") ? 1 : 0) |
    (config.noticeGroups?.includes("guild-members") ? 1 << 1 : 0) |
    (config.noticeGroups?.some(group => group === "group-lifecycle" || group === "c2c-lifecycle") ? 1 << 25 : 0);
}

const blockedButtonSchemes = new Set(["http", "https", "javascript", "data", "file", "vbscript", "about", "blob", "filesystem", "chrome", "resource", "view-source"]);
export const isCustomButtonScheme = (scheme: unknown): scheme is string => typeof scheme === "string" &&
  /^[a-z][a-z0-9+.-]{1,31}$/u.test(scheme) && !blockedButtonSchemes.has(scheme);

export function validateConfig(config: QqBotConfig): void {
  if (typeof config.instance !== "string" || !identifier.test(config.instance) ||
      typeof config.appId !== "string" || !/^\d{1,32}$/u.test(config.appId) ||
      !opaqueId(config.appSecret) || config.appSecret.length > 256 ||
      (config.transport !== undefined && config.transport !== "ws" && config.transport !== "webhook") ||
      [config.callbackCommands, config.urlToQr, config.sandbox, config.groupAndPrivate, config.guildDirect, config.interactions, config.members, config.guildDiscovery, config.userInfo, config.moderationRecall].some(value => value !== undefined && typeof value !== "boolean") ||
      (config.noticeGroups !== undefined && (!Array.isArray(config.noticeGroups) || config.noticeGroups.length > noticeGroupNames.length ||
        !config.noticeGroups.every(name => noticeGroupNames.includes(name)) || new Set(config.noticeGroups).size !== config.noticeGroups.length)) ||
      (config.scopeOperations !== undefined && (!Array.isArray(config.scopeOperations) || config.scopeOperations.length > scopeOperationNames.length ||
        !config.scopeOperations.every(name => scopeOperationNames.includes(name)) || new Set(config.scopeOperations).size !== config.scopeOperations.length)) ||
      (config.proactive !== undefined && (!Array.isArray(config.proactive) || config.proactive.length > 4 ||
        !config.proactive.every(scene => ["c2c", "group", "guild", "dm"].includes(scene)) || new Set(config.proactive).size !== config.proactive.length)) ||
      (config.allowedButtonSchemes !== undefined && (!Array.isArray(config.allowedButtonSchemes) || config.allowedButtonSchemes.length > 16 ||
        !config.allowedButtonSchemes.every(isCustomButtonScheme) || new Set(config.allowedButtonSchemes).size !== config.allowedButtonSchemes.length)) ||
      (config.imageMaxBytes !== undefined && (!Number.isSafeInteger(config.imageMaxBytes) || config.imageMaxBytes < 1024 || config.imageMaxBytes > 64*1024*1024)) ||
      (config.markdown !== undefined && (!object(config.markdown) || !["raw","template","inline","legacy"].includes(config.markdown.mode) ||
        config.markdown.mode === "template" && !opaqueId(config.markdown.templateId) ||
        config.markdown.textKey !== undefined && (typeof config.markdown.textKey !== "string" || !/^[a-zA-Z0-9_]{1,128}$/u.test(config.markdown.textKey)))) ||
      (config.guild !== undefined && !["public", "private", "off"].includes(config.guild)) || !qqBotIntents(config)) {
    throw new Error("QQ 官方 Bot 配置无效。");
  }
}

export interface QqBotLegacyConfig {
  readonly botId: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly transport: "ws" | "webhook";
  readonly groupAndPrivate: boolean;
  readonly guild: "public" | "private";
  readonly guildDirect: true;
}
/** The old static token segment has no use in the installed SDK's token exchange. */
export function decodeQqBotLegacyConfig(entry: unknown): QqBotLegacyConfig | undefined {
  if (typeof entry !== "string") return;
  const [botId, appId, legacyToken, appSecret, mode, domain, ...rest] = entry.trim().split(":");
  if (!botId || !appId || !/^\d{1,32}$/u.test(botId) || !/^\d{1,32}$/u.test(appId) || !opaqueId(legacyToken) ||
      !appSecret || !opaqueId(appSecret) || appSecret.length > 256 || rest.length) return;
  if (mode === "2" && domain === undefined) {
    return { botId, appId, appSecret, transport: "webhook", groupAndPrivate: true, guild: "public", guildDirect: true };
  }
  if ((mode === "0" || mode === "1") && (domain === "0" || domain === "1")) {
    return { botId, appId, appSecret, transport: "ws", groupAndPrivate: mode === "1",
      guild: domain === "1" ? "private" : "public", guildDirect: true };
  }
}

export function messageRouteKey({ scope, conversation }: QqBotRoute): string {
  return JSON.stringify([scope.adapter, scope.instance, scope.platform ?? null, scope.account,
    conversation.kind, conversation.transportKind ?? null, conversation.parentId ?? null, conversation.id]);
}
export function pathFor(conversation: QqBotConversation): string {
  const id = encodeURIComponent(conversation.id);
  switch (conversation.transportKind) {
    case "c2c": return "/v2/users/" + id + "/messages";
    case "group": return "/v2/groups/" + id + "/messages";
    case "guild": return "/channels/" + id + "/messages";
    case "dm": return "/dms/" + id + "/messages";
  }
}
export function replyLifetime(conversation: QqBotConversation): number {
  return ["c2c", "group"].includes(conversation.transportKind) ? 60 * 60_000 : 5 * 60_000;
}

export function replyLimit(conversation: QqBotConversation): number {
  return conversation.transportKind === "c2c" ? 4 : conversation.transportKind === "group" ? 5 : Infinity;
}

function inboundParts(body: Readonly<Record<string, unknown>>, kind: QqBotConversation["transportKind"]) {
  const content = typeof body.content === "string" ? body.content.trimStart() : "";
  const parts: QqBotIncomingPart[] = [];
  let pos = 0;
  for (const match of content.matchAll(/<@!?(\d{1,32})>/gu)) {
    if (kind !== "guild" && kind !== "dm") break;
    const id = match[1]!;
    if (match.index > pos) parts.push({ type: "text", text: content.slice(pos, match.index) });
    parts.push({ type: "mention", id });
    pos = match.index + match[0].length;
  }
  if (content.length > pos) parts.push({ type: "text", text: content.slice(pos) });
  if (kind === "group" && Array.isArray(body.mentions)) {
    const seen = new Set<string>();
    for (const mention of body.mentions) {
      const row = object(mention);
      const id = opaqueId(row?.member_openid ?? row?.id);
      if (row?.scope === "all" || !id || seen.has(id)) continue;
      seen.add(id);
      parts.push({ type: "mention", id });
    }
  }
  for (const asset of Array.isArray(body.attachments) ? body.attachments : []) {
    const attachment = object(asset);
    const source = typeof attachment?.url === "string" && attachment.url.length <= 8192 && !/[\p{Cc}\p{Cf}]/u.test(attachment.url) ? attachment.url : undefined;
    const url = source && URL.parse(source.startsWith("//") ? "https:" + source : source);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 8192) continue;
    const mime = typeof attachment?.content_type === "string" ? attachment.content_type.toLowerCase() : "";
    const category = mime.startsWith("image/") ? "image" : mime.startsWith("audio/") || mime === "voice" ? "audio"
      : mime.startsWith("video/") ? "video" : "file";
    parts.push({ type: category, id: url.href, name: opaqueId(attachment?.filename) });
  }
  for (const part of renderedAttachments(body)) {
    if (!parts.some(existing => existing.type === part.type && "id" in existing && existing.id === part.id)) parts.push(part);
  }
  return parts;
}

export function parseQqBotMessage(type: string, payload: unknown, config: QqBotConfig, options: {readonly allowBot?:boolean} = {}): QqBotMessage | undefined {
  const body = object(payload);
  const author = object(body?.author);
  if (!body || !author || author.bot === true && !options.allowBot) return;
  const messageId = opaqueId(body.id);
  const timestamp = opaqueId(body.timestamp);
  if (!messageId || !timestamp || !Number.isFinite(Date.parse(timestamp))) return;
  let conversation: QqBotConversation | undefined;
  let actor: string | undefined;
  if (type === "C2C_MESSAGE_CREATE" && config.groupAndPrivate !== false) {
    actor = opaqueId(author.user_openid);
    if (actor) conversation = { kind: "private", transportKind: "c2c", id: actor };
  } else if ((type === "GROUP_AT_MESSAGE_CREATE" || type === "GROUP_MESSAGE_CREATE") && config.groupAndPrivate !== false) {
    actor = opaqueId(author.member_openid);
    const id = opaqueId(body.group_openid);
    if (id) conversation = { kind: "group", transportKind: "group", id };
  } else if ((type === "AT_MESSAGE_CREATE" && config.guild === "public") ||
             (type === "MESSAGE_CREATE" && config.guild === "private")) {
    actor = opaqueId(author.id);
    const id = opaqueId(body.channel_id), parentId = opaqueId(body.guild_id);
    if (id && parentId) conversation = { kind: "channel", transportKind: "guild", id, parentId };
  } else if (type === "DIRECT_MESSAGE_CREATE" && config.guildDirect) {
    actor = opaqueId(author.id);
    const id = opaqueId(body.guild_id);
    if (id) conversation = { kind: "private", transportKind: "dm", id, parentId: opaqueId(body.src_guild_id) };
  }
  if (!conversation || !actor) return;
  const parts = inboundParts(body, conversation.transportKind);
  if (!parts.length || parts.length > 128 || parts.some(part => part.type === "text" && part.text.length > 65_536)) return;
  const scope = { adapter: "qqbot", platform: "qq", instance: config.instance, account: config.appId } as const;
  const actorProfile=parseQqBotActorProfile(author);
  return { scope, conversation, actor, messageId, parts, providerTimestamp: timestamp,...(actorProfile&&{actorProfile}),
    replyTo: (conversation.transportKind === "guild" || conversation.transportKind === "dm")
      ? opaqueId(object(body.message_reference)?.message_id) : undefined };
}

/** Copies only the explicitly supported account configuration fields. */
export function parseQqBotConfig(value: unknown): QqBotConfig {
  const input = object(value);
  const config = {
    instance: input?.instance, transport: input?.transport, appId: input?.appId, appSecret: input?.appSecret,
    sandbox: input?.sandbox, groupAndPrivate: input?.groupAndPrivate, interactions: input?.interactions, members: input?.members, guildDiscovery: input?.guildDiscovery, userInfo: input?.userInfo, moderationRecall: input?.moderationRecall, noticeGroups: input?.noticeGroups, scopeOperations: input?.scopeOperations, allowedButtonSchemes: input?.allowedButtonSchemes, proactive: input?.proactive,
    guild: input?.guild, guildDirect: input?.guildDirect, markdown:input?.markdown, imageMaxBytes:input?.imageMaxBytes, callbackCommands:input?.callbackCommands, urlToQr:input?.urlToQr,
  } as QqBotConfig;
  validateConfig(config);
  return Object.freeze(config);
}

export type QqBotReadMessageResult={readonly status:"ok";readonly message:QqBotMessage}|{readonly status:"unsupported"|"rejected"|"unknown"};

export interface QqBotActorProfile {readonly avatar?:string;readonly username?:string;readonly bot?:boolean}
export type QqBotReadActorProfileResult={readonly status:"ok";readonly actorProfile:QqBotActorProfile}|
 {readonly status:"unsupported"|"rejected"|"unknown";readonly code?:number;readonly failure?:{readonly reason:"not-friend"|"permission"|"rate-limit"|"network"|"server"|"protocol"|"cancelled";readonly httpStatus?:number}};
export function parseQqBotActorProfile(input:unknown):QqBotActorProfile|undefined{
 const author=object(input);if(!author)return;
 const avatarUrl=typeof author.avatar === "string" && author.avatar.length<=2048 ? URL.parse(author.avatar) : null;
 const avatar=avatarUrl && avatarUrl.protocol==="https:" && !avatarUrl.username && !avatarUrl.password && !avatarUrl.hash && !avatarUrl.port ? avatarUrl.href : undefined;
 const username=typeof author.username === "string" && author.username.length<=256 && !/\p{Cc}/u.test(author.username) ? author.username : undefined;
 return avatar!==undefined||username!==undefined||typeof author.bot==="boolean" ? {avatar,username,...(typeof author.bot==="boolean"&&{bot:author.bot})} : undefined;
}

/** Read-only state from a previously consented signed target; this never accepts a management mutation. */
export type QqBotTargetReadOperation={readonly type:"group.bot-state"}|{readonly type:"group.member";readonly memberId:string}|
 {readonly type:"guild.self"}|{readonly type:"guild.channel-info"}|{readonly type:"guild.member"|"guild.channel-permissions";readonly memberId:string};
