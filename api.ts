import {flattenParts} from "./outgoing.ts";
import {readJoinedGuilds,type QqBotGuildDiscoveryResult} from "./guild-discovery.ts";
import {runScopeOperation,type QqBotScopeOperation,type QqBotScopeOperationResult} from "./scope-operations.ts";
import {readQqBotMembers,type QqBotMemberListResult} from "./members.ts";
// QQ Open Platform API contract, documented at Tencent bot-docs 645787a.
import { createHash } from "node:crypto";
import { markdown, keyboard, linkCard, type WireLinkCard, type WireMarkdown, type WireKeyboard } from "./rich-content.ts";
import { parseQqBotActorProfile,type QqBotReadActorProfileResult, parseQqBotMessage, type QqBotReadMessageResult, opaqueId, object, pathFor, type QqBotConfig, type QqBotConversation,
  type QqBotOutgoingPart, type QqBotReceipt, type QqBotProactiveReceipt, type QqBotDeliveryFailure, type QqBotRecallResult } from "./protocol.ts";

const tokenUrl = "https://api.bot.qq.com/app/getAppAccessToken";
const production = "api.bot.qq.com";
const legacyProduction = "api.sgroup.qq.com";
const sandbox = "sandbox.api.sgroup.qq.com";
export const inlineMediaLimit = 5 * 1024 * 1024;
export const mediaByteLimit = 64 * 1024 * 1024;
const auditCodes = new Set([304023, 304024]);

type WireBody = Readonly<Record<string, unknown>> | FormData;
export interface ReplyMedia { readonly bytes: Uint8Array; readonly mime: string; readonly kind: "image" | "audio" | "video" | "file"; readonly name: string }
export type ReplyContent = { readonly text: string; readonly image?: { readonly bytes: Uint8Array; readonly mime: string };
  readonly media?: ReplyMedia; readonly card?: WireLinkCard; readonly markdown?: WireMarkdown; readonly keyboard?: WireKeyboard; readonly ark?:Readonly<Record<string,unknown>>;readonly embed?:Readonly<Record<string,unknown>> };

export function gatewayLocation(value: unknown, useSandbox = false): URL | undefined {
  const raw = opaqueId(value);
  const url = raw ? URL.parse(raw) : null;
  const host = useSandbox ? sandbox : production;
  if (url && url.protocol === "wss:" && (url.hostname === host || !useSandbox && url.hostname === legacyProduction) && !url.username && !url.password &&
      !url.port && !url.hash && /^\/websocket\/?$/u.test(url.pathname)) return url;
}

export function sendReceipt(status: number, payload: unknown): QqBotReceipt {
  if (status === 408 || status >= 500) return { status: "unknown" };
  const body = object(payload);
  const code = Number(body?.err_code ?? body?.code);
  if (auditCodes.has(code)) return { status: "unknown" };
  if (status >= 400 || (Number.isFinite(code) && code !== 0)) return { status: "rejected" };
  const messageId = opaqueId(body?.id);
  const time = body?.timestamp;
  if (!messageId || status < 200 || status >= 300) return { status: "unknown" };
  return { status: "accepted", messageId, ...(typeof time === "number" && Number.isFinite(time) ||
    opaqueId(time) !== undefined ? { timestamp: time as number | string } : {}) };
}

function mediaType(kind: ReplyMedia["kind"], bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > mediaByteLimit) return;
  const head = Buffer.from(bytes.subarray(0, 16));
  if (kind === "file") return "application/octet-stream";
  if (kind === "image") {
    if (head.length >= 9 && head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
    if (head.length >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255) return "image/jpeg";
    if (head.length >= 13 && ["GIF87a","GIF89a"].includes(head.subarray(0,6).toString())) return "image/gif";
    if (head.length >= 16 && head.subarray(0,4).toString()==="RIFF" && head.subarray(8,12).toString()==="WEBP") return "image/webp";
    if (head.length >= 14 && head.subarray(0,2).toString()==="BM") return "image/bmp";
  } else if (kind === "video" && head.length >= 12 && head.subarray(4, 8).toString() === "ftyp") return "video/mp4";
  else if (kind === "audio") {
    if (head.toString().startsWith("#!SILK_V3") || head.subarray(1).toString().startsWith("#!SILK_V3")) return "audio/silk";
    if (head.subarray(0, 4).toString() === "RIFF" && head.subarray(8, 12).toString() === "WAVE") return "audio/wav";
    if (head.subarray(0, 3).toString() === "ID3" || head[0] === 255 && (head[1]! & 0xe0) === 0xe0 && (head[1]! & 6) === 2 && (head[1]! & 0x18) !== 8) return "audio/mpeg";
    if (head.subarray(0, 4).toString() === "fLaC") return "audio/flac";
    if (head.subarray(0, 4).toString() === "OggS") return "audio/ogg";
  }
}
function fileName(name: unknown) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && !/[\/\\\p{Cc}]/u.test(name) && name !== "." && name !== "..";
}
export function makeReply(conversation: QqBotConversation, parts: readonly QqBotOutgoingPart[], allowedButtonSchemes: readonly string[] = []): ReplyContent | undefined {
  let text = ""; let media: ReplyMedia | undefined; let md: WireMarkdown | undefined; let keys: WireKeyboard | undefined; let card: WireLinkCard | undefined; let special:{ark?:Readonly<Record<string,unknown>>;embed?:Readonly<Record<string,unknown>>}={};
  const guild = conversation.transportKind === "guild" || conversation.transportKind === "dm";
  let flat:QqBotOutgoingPart[];try{flat=flattenParts(parts);}catch{return;}
  for (const part of flat) {
    switch (part.type) {
      case "face":
        if(!guild||!/^\d{1,10}$/u.test(part.id))return;
        text+="<emoji:"+part.id+">";break;
      case "ark":case "embed": {
        if(!guild||special.ark||special.embed||!object(part.data))return;
        const allowed=part.type==="ark"?["template_id","kv"]:["title","prompt","thumbnail","fields"];
        if(Object.keys(part.data).some(key=>!allowed.includes(key)))return;
        let json:string;try{json=JSON.stringify(part.data);}catch{return;}
        if(json.length>16384||json.includes("\\u0000"))return;
        if(part.type==="ark"&&(!Number.isSafeInteger(part.data.template_id)||!Array.isArray(part.data.kv)))return;
        if(part.type==="embed"&&(typeof part.data.title!=="string"||part.data.title.length>256))return;
        special={...special,[part.type]:JSON.parse(json)};break;
      }
      case "text":
        if (typeof part.text !== "string") return;
        text += guild || conversation.transportKind === "group" ? part.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
          .replaceAll("@everyone", "@\u200beveryone") : part.text;
        break;
      case "mention":
        if(part.id === "all") {
          // Guild format explicitly documents @everyone; incoming group <@all> is not an outgoing contract.
          if(conversation.transportKind !== "guild")return;
          text += "@everyone";break;
        }
        if (conversation.transportKind === "group") {
          if (!opaqueId(part.id)) return;
          const id = part.id.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("'", "&#39;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
          text += '<qqbot-at-user id="' + id + '" />';
        } else {
          if (!guild || !/^\d{1,32}$/u.test(part.id)) return;
          text += "<@!" + part.id + ">";
        }
        break;
      case "image": case "audio": case "video": case "file": {
        if (!(part.bytes instanceof Uint8Array) || !fileName(part.name) || media || guild && part.type !== "image") return;
        const mime = mediaType(part.type, part.bytes); if (!mime) return;
        media = { kind: part.type, bytes: part.bytes, mime, name: part.name }; break;
      }
      case "link-card": if (guild || card || !(card = linkCard(part))) return; break;
      case "markdown": if (md || !(md = markdown(part))) return; break;
      case "keyboard": if (keys || !(keys = keyboard(part, conversation, allowedButtonSchemes))) return; break;
      default: return;
    }
  }
  if (text.length > 2_000 || (!text.trim() && !media && !md && !card && !special.ark && !special.embed) || media && (md || keys || card) || keys && !md || md && text.trim() || card && (md || text.trim())) return;
  if((special.ark||special.embed)&&(media||md||keys||card))return;
  if (media?.kind === "image") return { text, image: { bytes: media.bytes, mime: media.mime } };
  return { text, image: undefined, ...special, ...(media && { media }), ...(card && { card }), ...(md && { markdown: md }), ...(keys && { keyboard: keys }) };
}

type ApiReply = { readonly status: number; readonly body: unknown };
export class QqBotApiError extends Error {
  constructor(readonly kind: "authentication" | "unavailable" | "protocol", readonly httpStatus?: number, readonly stage?: QqBotDeliveryFailure["stage"]) {
    super({ authentication: "QQ 官方 Bot 鉴权失败。", unavailable: "QQ 官方 Bot 接口暂未响应。",
      protocol: "QQ 官方 Bot 返回了无法识别的响应。" }[kind]);
  }
}

export class QqBotApi {
  readonly #base: URL;
  readonly #config:QqBotConfig;
  readonly #appId: string;
  readonly #secret: string;
  readonly #sandbox: boolean;
  #cache?: { readonly token: string; readonly expires: number };
  #refresh?: Promise<string>;
  readonly #memberReadTimes: number[] = [];
  readonly #userInfoReadTimes:number[]=[];
  readonly #groupReadTimes=new Map<string,number[]>();

  constructor(config: QqBotConfig, readonly request: typeof fetch = fetch) {
    this.#config=Object.freeze({...config});
    this.#sandbox = config.sandbox === true;
    this.#base = new URL("https://" + (this.#sandbox ? sandbox : production));
    this.#appId = config.appId;
    this.#secret = config.appSecret;
  }

  async #fetch(url: URL | string, signal: AbortSignal, request: RequestInit): Promise<ApiReply> {
    const response = await this.request(url, { ...request, redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }

  #token(signal: AbortSignal): Promise<string> {
    if (this.#cache && Date.now() + 60_000 < this.#cache.expires) return Promise.resolve(this.#cache.token);
    if (this.#refresh) return this.#refresh;
    const refresh = this.#fetch(tokenUrl, signal, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: this.#appId, clientSecret: this.#secret }),
    }).then(({ status, body }) => {
      const data = object(body);
      const token = opaqueId(data?.access_token);
      const seconds = Number(data?.expires_in);
      if (status >= 500 || status === 429) throw new QqBotApiError("unavailable", status, "authentication");
      if (status < 200 || status >= 300 || !token || !Number.isFinite(seconds) || seconds <= 0) {
        throw new QqBotApiError("authentication", status, "authentication");
      }
      this.#cache = { token, expires: Date.now() + seconds * 1000 };
      return token;
    }).catch(error => {
      if (error instanceof QqBotApiError) throw error;
      throw new QqBotApiError("unavailable", undefined, "authentication");
    }).finally(() => { if (this.#refresh === refresh) this.#refresh = undefined; });
    this.#refresh = refresh;
    return refresh;
  }

  async #open(path: string, method: string, signal: AbortSignal, request?: WireBody): Promise<ApiReply> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.#token(signal);
      const multipart = request instanceof FormData;
      const headers = { Authorization: "QQBot " + token,
        ...(multipart ? {} : { "Content-Type": "application/json" }) };
      const result = await this.#fetch(new URL(path, this.#base), signal, {
        method, headers, body: multipart ? request : request === undefined ? undefined : JSON.stringify(request),
      });
      if (result.status !== 401 || attempt !== 0 || signal.aborted) return result;
      // Retrying after an explicit authentication denial cannot duplicate a sent message.
      if (this.#cache?.token === token) this.#cache = undefined;
    }
  }

  async connectInfo(signal: AbortSignal): Promise<{ readonly url: URL; readonly token: string }> {
    const result = await this.#open("/gateway", "GET", signal);
    if (result.status === 401 || result.status === 403) throw new QqBotApiError("authentication");
    if (result.status < 200 || result.status >= 300) throw new QqBotApiError("unavailable");
    const url = gatewayLocation(object(result.body)?.url, this.#sandbox);
    if (!url) throw new QqBotApiError("protocol");
    return { url, token: await this.#token(signal) };
  }

  async #upload(conversation: QqBotConversation, media: ReplyMedia, signal: AbortSignal): Promise<ApiReply> {
    const base = pathFor(conversation).replace(/\/messages$/u, "");
    const type = { image: 1, video: 2, audio: 3, file: 4 }[media.kind];
    if (media.bytes.byteLength <= inlineMediaLimit) return this.#open(base + "/files", "POST", signal, {
      file_type: type, file_data: Buffer.from(media.bytes).toString("base64"), srv_send_msg: false,
      ...(media.kind === "file" && { file_name: media.name }),
    });
    // Current official Node SDK's upload_prepare -> presigned PUT -> upload_part_finish -> files contract.
    const hash = (algorithm: string, bytes = media.bytes) => createHash(algorithm).update(bytes).digest("hex");
    const prepared = await this.#open(base + "/upload_prepare", "POST", signal, {
      file_type: type, file_name: media.name, file_size: media.bytes.byteLength, md5: hash("md5"), sha1: hash("sha1"),
      md5_10m: hash("md5", media.bytes.subarray(0, 10_002_432)),
    });
    if (prepared.status < 200 || prepared.status >= 300) return prepared;
    const source = object(prepared.body); const uploadId = opaqueId(source?.upload_id);
    const block = source?.block_size, parts = source?.parts;
    if (!uploadId || typeof block !== "number" || !Number.isSafeInteger(block) || block < 1 || block > mediaByteLimit ||
        !Array.isArray(parts) || parts.length !== Math.ceil(media.bytes.byteLength / block) || parts.length > 1024) throw new QqBotApiError("protocol");
    const uploads: { index: number; url: URL }[] = [];
    for (let index = 0; index < parts.length; index++) {
      const part = object(parts[index]); const url = typeof part?.presigned_url === "string" ? URL.parse(part.presigned_url) : null;
      if (part?.index !== index + 1 || !url || url.protocol !== "https:" || url.username || url.password || url.port ||
          !url.hostname.endsWith(".myqcloud.com") || url.hash) throw new QqBotApiError("protocol");
      uploads.push({ index: index + 1, url });
    }
    for (const part of uploads) {
      signal.throwIfAborted();
      const bytes = media.bytes.subarray((part.index - 1) * block, Math.min(part.index * block, media.bytes.byteLength));
      const uploaded = await this.request(part.url, { method: "PUT", body: new Uint8Array(bytes), redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), headers: { "Content-Length": String(bytes.length) } });
      if (!uploaded.ok) return { status: uploaded.status, body: undefined };
      const finished = await this.#open(base + "/upload_part_finish", "POST", signal,
        { upload_id: uploadId, part_index: part.index, block_size: bytes.length, md5: hash("md5", bytes) });
      if (finished.status < 200 || finished.status >= 300) return finished;
    }
    return this.#open(base + "/files", "POST", signal, { upload_id: uploadId });
  }

  async acknowledgeInteraction(eventId: string, code: 0 | 1 | 2 | 3 | 4 | 5, signal: AbortSignal): Promise<QqBotRecallResult> {
    if (!opaqueId(eventId)) return "unsupported";
    try {
      const result = await this.#open("/interactions/" + encodeURIComponent(eventId), "PUT", signal, { code });
      if (result.status === 408 || result.status >= 500) return "unknown";
      const failure = Number(object(result.body)?.code);
      return result.status >= 200 && result.status < 300 && (!Number.isFinite(failure) || failure === 0) ? "confirmed" : "rejected";
    } catch { return "unknown"; }
  }

  /** Moderation only: ordinary own-receipt recall remains a separate capability. */
  async recallIncoming(conversation:QqBotConversation,messageId:string,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
    if(!opaqueId(messageId)||!["group","guild"].includes(conversation.transportKind))return {status:"unsupported"};
    if(signal.aborted)return {status:"rejected",failure:{stage:"authorization",reason:"cancelled"}};
    const path=conversation.transportKind==="group"?"/v2/groups/"+encodeURIComponent(conversation.id)+"/messages/"+encodeURIComponent(messageId):"/channels/"+encodeURIComponent(conversation.id)+"/messages/"+encodeURIComponent(messageId)+"?hidetip=false";
    try{
      const r=await this.#open(path,"DELETE",signal),b=object(r.body),raw=b?.err_code??b?.code,code=raw===undefined?undefined:Number(raw);
      if(signal.aborted)return {status:"unknown",failure:{stage:"operation",reason:"cancelled"}};
      if(code!==undefined&&!Number.isSafeInteger(code))return {status:"unknown",failure:{stage:"operation",reason:"protocol",httpStatus:r.status}};
      const reason=code===40064004?"expired":code===40064009||code===40064010?"already-recalled":r.status===429?"rate-limit":r.status===401||r.status===403||code===40062003?"permission":r.status===408||r.status>=500?"server":"provider-rejected";
      if(r.status===408||r.status>=500)return {status:"unknown",failure:{stage:"operation",reason,httpStatus:r.status,...(code!==undefined&&{code})}};
      if(r.status!==200||code!==undefined&&code!==0)return {status:r.status>=200&&r.status<300&&r.status!==200?"unknown":"rejected",failure:{stage:"operation",reason,httpStatus:r.status,...(code!==undefined&&{code})}};
      return {status:"ok",data:null};
    }catch(error){return {status:error instanceof QqBotApiError&&error.kind==="authentication"?"rejected":"unknown",failure:{stage:error instanceof QqBotApiError&&error.kind==="authentication"?"authentication":"operation",reason:signal.aborted?"cancelled":error instanceof QqBotApiError&&error.kind==="authentication"?"authentication":"network"}};}
  }

  async recall(conversation: QqBotConversation, messageId: string, signal: AbortSignal): Promise<QqBotRecallResult> {
    if (!opaqueId(messageId)) return "unsupported";
    try {
      const path = pathFor(conversation) + "/" + encodeURIComponent(messageId) +
        (conversation.transportKind === "guild" || conversation.transportKind === "dm" ? "?hidetip=false" : "");
      const result = await this.#open(path, "DELETE", signal);
      if (result.status === 408 || result.status >= 500) return "unknown";
      const code = Number(object(result.body)?.code);
      return result.status >= 200 && result.status < 300 && (!Number.isFinite(code) || code === 0) ? "confirmed" : "rejected";
    } catch { return "unknown"; }
  }

  /** Only the gateway's verified current-channel reference reader invokes this fixed GET. */
  async readMessage(conversation:QqBotConversation,messageId:string,signal:AbortSignal):Promise<QqBotReadMessageResult>{
    if(conversation.transportKind!=="guild"||!opaqueId(messageId))return {status:"unsupported"};
    if(signal.aborted)return {status:"rejected"};
    try{
      const response=await this.#open("/channels/"+encodeURIComponent(conversation.id)+"/messages/"+encodeURIComponent(messageId),"GET",signal);
      const body=object(response.body),code=Number(body?.err_code??body?.code);
      if(response.status===408||response.status>=500)return {status:"unknown"};
      if(response.status<200||response.status>=300||Number.isFinite(code)&&code!==0)return {status:"rejected"};
      const data=object(body?.message)??body;
      if(data?.id!==messageId||data?.channel_id!==conversation.id||data?.guild_id!==conversation.parentId)return {status:"unknown"};
      const message=parseQqBotMessage(this.#config.guild==="private"?"MESSAGE_CREATE":"AT_MESSAGE_CREATE",data,this.#config,{allowBot:true});
      return message?{status:"ok",message}:{status:"unknown"};
    }catch(error){return {status:signal.aborted||error instanceof QqBotApiError&&error.kind==="authentication"?"rejected":"unknown"};}
  }

  async createDirectSession(guildId:string,memberId:string,signal:AbortSignal):Promise<QqBotConversation|undefined>{
    if(!opaqueId(guildId)||!opaqueId(memberId)||signal.aborted)return;
    const result=await this.#open("/users/@me/dms","POST",signal,{recipient_id:memberId,source_guild_id:guildId});
    const body=object(result.body),id=opaqueId(body?.guild_id),channel=opaqueId(body?.channel_id);
    if(result.status>=200&&result.status<300&&id&&channel)return {kind:"private",transportKind:"dm",id,parentId:guildId};
  }

  async readActorProfile(actorId:string,signal:AbortSignal):Promise<QqBotReadActorProfileResult>{
    if(!opaqueId(actorId))return {status:"rejected",failure:{reason:"permission"}};
    try{
      while(true){
        signal.throwIfAborted();const now=Date.now();while(this.#userInfoReadTimes.length&&this.#userInfoReadTimes[0]!<=now-1000)this.#userInfoReadTimes.shift();
        if(this.#userInfoReadTimes.length<10){this.#userInfoReadTimes.push(now);break;}
        await new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(signal.reason);};const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},Math.max(1,this.#userInfoReadTimes[0]!+1001-now));signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();});
      }
      const response=await this.#open("/v2/users/"+encodeURIComponent(actorId)+"/info","GET",signal),body=object(response.body),code=Number(body?.err_code??body?.code);
      if(signal.aborted)return {status:"rejected",failure:{reason:"cancelled"}};
      if(code===40184001)return {status:"rejected",code,failure:{reason:"not-friend",httpStatus:response.status}};
      if(response.status<200||response.status>=300||Number.isFinite(code)&&code!==0)return {status:response.status===408||response.status>=500?"unknown":"rejected",...(Number.isFinite(code)&&{code}),failure:{reason:response.status===429?"rate-limit":response.status>=500||response.status===408?"server":"permission",httpStatus:response.status}};
      const actorProfile=parseQqBotActorProfile({avatar:body?.avatar,username:body?.username});return actorProfile?{status:"ok",actorProfile}:{status:"unknown",failure:{reason:"protocol"}};
    }catch(error){return {status:signal.aborted||error instanceof QqBotApiError&&error.kind==="authentication"?"rejected":"unknown",failure:{reason:signal.aborted?"cancelled":error instanceof QqBotApiError&&error.kind==="authentication"?"permission":"network"}};}
  }

  async listJoinedGuilds(signal:AbortSignal):Promise<QqBotGuildDiscoveryResult>{
    return readJoinedGuilds((path,active)=>this.#open(path,"GET",active),signal);
  }

  async scopeOperation(conversation: QqBotConversation, operation: QqBotScopeOperation, signal: AbortSignal): Promise<QqBotScopeOperationResult> {
    if(conversation.transportKind==="group"&&!signal.aborted&&["group.bot-state","group.member","group.mute-status","group.join-requests"].includes(operation.type)){
      const now=Date.now(),times=this.#groupReadTimes.get(operation.type)??[];
      while(times.length&&times[0]!<=now-60_000)times.shift();
      if(times.length>=30)return {status:"rejected",failure:{stage:"operation",reason:"rate-limit"}};
      times.push(now);this.#groupReadTimes.set(operation.type,times);
    }
    return runScopeOperation(conversation,operation,(path,method,active,body)=>this.#open(path,method,active,body),signal);
  }

  async members(membership: {kind:"group"|"guild";id:string}, signal: AbortSignal): Promise<QqBotMemberListResult> {
    return readQqBotMembers(membership,async(path,active)=>{
      if (membership.kind === "group") while (true) {
        active.throwIfAborted();const now=Date.now();
        while (this.#memberReadTimes.length && this.#memberReadTimes[0]! <= now-60_000) this.#memberReadTimes.shift();
        if (this.#memberReadTimes.length<60) {this.#memberReadTimes.push(now);break;}
        await new Promise<void>((resolve,reject)=>{
          const cleanup=()=>active.removeEventListener("abort",abort);
          const timer=setTimeout(()=>{cleanup();resolve();},Math.max(1,this.#memberReadTimes[0]!+60_001-now));
          const abort=()=>{clearTimeout(timer);cleanup();reject(active.reason);};
          active.addEventListener("abort",abort,{once:true});if(active.aborted)abort();
        });
      }
      return this.#open(path,"GET",active);
    },signal);
  }

  async proactive(conversation: QqBotConversation, content: ReplyContent, signal: AbortSignal): Promise<QqBotProactiveReceipt> {
    return this.#message(conversation, undefined, undefined, content, signal, true);
  }

  async replyEvent(conversation: QqBotConversation, eventId: string, sequence: number, content: ReplyContent,
    signal: AbortSignal): Promise<QqBotReceipt> {
    if (!["c2c", "group"].includes(conversation.transportKind) || !opaqueId(eventId)) return {status:"unsupported"};
    return this.#message(conversation, undefined, sequence, content, signal, false, eventId);
  }

  async reply(conversation: QqBotConversation, trigger: string, sequence: number, content: ReplyContent,
    signal: AbortSignal): Promise<QqBotReceipt> {
    return this.#message(conversation, trigger, sequence, content, signal, false);
  }

  async #message(conversation: QqBotConversation, trigger: string | undefined, sequence: number | undefined, content: ReplyContent,
    signal: AbortSignal, diagnose: boolean, eventId?: string): Promise<QqBotProactiveReceipt> {
    const path = pathFor(conversation);
    const v2 = conversation.transportKind === "c2c" || conversation.transportKind === "group";
    const media = content.media ?? (content.image ? { ...content.image, kind: "image" as const, name: "image." + ({"image/png":"png","image/jpeg":"jpg","image/gif":"gif","image/webp":"webp","image/bmp":"bmp"}[content.image.mime]??"bin") } : undefined);
    let body: WireBody;
    let stage: QqBotDeliveryFailure["stage"] = "send";
    const failure = (status: number, payload: unknown): QqBotDeliveryFailure => {
      const data = object(payload); const rawCode = Number(data?.err_code ?? data?.code);
      const code = Number.isSafeInteger(rawCode) && rawCode >= 0 ? rawCode : undefined;
      const reason = status === 429 || [22009, 40034100, 40034122].includes(code ?? -1) ? "rate-limit" : status === 401 ? "authentication"
        : status === 403 || [304004, 304036, 304064, 40034105, 40034127, 40054013].includes(code ?? -1) ? "permission"
        : auditCodes.has(code ?? -1) ? "pending-audit" : status >= 500 ? "server" : status === 408 ? "network" : "protocol";
      return { stage, reason, httpStatus: status, ...(code !== undefined && {code}) };
    };
    try {
      if (v2) {
        if (media) {
          stage = "upload";
          const uploaded = await this.#upload(conversation, media, signal);
          const rawFile = object(uploaded.body)?.file_info;
          const file = typeof rawFile === "string" && rawFile.length > 0 && rawFile.length <= 65_536 && !/[\p{Cc}]/u.test(rawFile) ? rawFile : undefined;
          const code = Number(object(uploaded.body)?.code);
          if (uploaded.status < 200 || uploaded.status >= 300 || !file || Number.isFinite(code) && code !== 0) {
            return { status: uploaded.status >= 500 || uploaded.status === 408 ? "unknown" : "rejected",
              ...(diagnose && { failure: failure(uploaded.status, uploaded.body) }) };
          }
          body = { content: content.text || " ", msg_type: 7, media: { file_info: file }, ...(trigger !== undefined ? {msg_id: trigger, msg_seq: sequence} : eventId !== undefined ? {event_id: eventId, msg_seq: sequence} : {}) };
        } else body = { ...(content.card ? {card:content.card,msg_type:8} : content.markdown ? { markdown: content.markdown, ...(content.keyboard && { keyboard: content.keyboard }), msg_type: 2 } : { content: content.text, msg_type: 0 }),
          ...(trigger !== undefined ? {msg_id: trigger, msg_seq: sequence} : eventId !== undefined ? {event_id: eventId, msg_seq: sequence} : {}) };
      } else if (media?.kind === "image") {
        body = new FormData(); if (trigger !== undefined) body.set("msg_id", trigger);
        if (content.text) body.set("content", content.text);
        body.set("file_image", new Blob([new Uint8Array(media.bytes)], { type: media.mime }), media.name);
      } else if (media || content.card) return { status: "unsupported" };
      else body = { ...(content.markdown ? { markdown: content.markdown, ...(content.keyboard && { keyboard: content.keyboard }) } : { content: content.text,...(content.ark&&{ark:content.ark}),...(content.embed&&{embed:content.embed}) }), ...(trigger !== undefined && {msg_id: trigger}) };
      stage = "send";
      const result = await this.#open(path, "POST", signal, body);
      const receipt = sendReceipt(result.status, result.body);
      return { ...receipt, ...(diagnose && receipt.status !== "accepted" && { failure: failure(result.status, result.body) }) };
    } catch (error) {
      const auth = error instanceof QqBotApiError && error.kind === "authentication";
      const rate = error instanceof QqBotApiError && error.httpStatus === 429;
      const diagnostic: QqBotDeliveryFailure = { stage: error instanceof QqBotApiError && error.stage ? error.stage : stage,
        reason: signal.aborted ? "cancelled" : auth ? "authentication" : rate ? "rate-limit" : error instanceof QqBotApiError && error.kind === "protocol" ? "protocol"
          : error instanceof QqBotApiError && (error.httpStatus ?? 0) >= 500 ? "server" : "network",
        ...(error instanceof QqBotApiError && error.httpStatus !== undefined && {httpStatus:error.httpStatus}) };
      return { status: auth || rate ? "rejected" : "unknown", ...(diagnose && {failure:diagnostic}) };
    }
  }
}
