// QQ Open Platform API contract, documented at Tencent bot-docs 645787a.
import { opaqueId, object, pathFor, type QqBotConfig, type QqBotConversation,
  type QqBotOutgoingPart, type QqBotReceipt } from "./protocol.ts";

const tokenUrl = "https://bots.qq.com/app/getAppAccessToken";
const production = "api.sgroup.qq.com";
const sandbox = "sandbox.api.sgroup.qq.com";
const limitBytes = 5 * 1024 * 1024;
const auditCodes = new Set([304023, 304024]);

type WireBody = Readonly<Record<string, unknown>> | FormData;
export type ReplyContent = { readonly text: string; readonly image?: { readonly bytes: Uint8Array; readonly mime: string } };

export function gatewayLocation(value: unknown, useSandbox = false): URL | undefined {
  const raw = opaqueId(value);
  const url = raw ? URL.parse(raw) : null;
  const host = useSandbox ? sandbox : production;
  if (url && url.protocol === "wss:" && (url.hostname === host || !useSandbox && url.hostname === "api.bot.qq.com") && !url.username && !url.password &&
      !url.port && !url.hash && /^\/websocket\/?$/u.test(url.pathname)) return url;
}

export function sendReceipt(status: number, payload: unknown): QqBotReceipt {
  if (status === 408 || status >= 500) return { status: "unknown" };
  const body = object(payload);
  const code = Number(body?.code);
  if (auditCodes.has(code)) return { status: "unknown" };
  if (status >= 400 || (Number.isFinite(code) && code !== 0)) return { status: "rejected" };
  const messageId = opaqueId(body?.id);
  const time = body?.timestamp;
  if (!messageId || status < 200 || status >= 300) return { status: "unknown" };
  return { status: "accepted", messageId, ...(typeof time === "number" && Number.isFinite(time) ||
    opaqueId(time) !== undefined ? { timestamp: time as number | string } : {}) };
}

function imageType(bytes: Uint8Array): string | undefined {
  if (bytes.length < 9 || bytes.length > limitBytes) return;
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (head[0] === 255 && head[1] === 216 && head[2] === 255) return "image/jpeg";
}

export function makeReply(conversation: QqBotConversation, parts: readonly QqBotOutgoingPart[]): ReplyContent | undefined {
  let text = "";
  let image: ReplyContent["image"];
  const guild = conversation.transportKind === "guild" || conversation.transportKind === "dm";
  for (const part of parts) {
    switch (part.type) {
      case "text":
        text += guild ? part.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
          .replaceAll("@everyone", "@\u200beveryone") : part.text;
        break;
      case "mention":
        if (!guild || !/^\d{1,32}$/u.test(part.id)) return;
        text += "<@!" + part.id + ">";
        break;
      case "image": {
        const mime = imageType(part.bytes);
        if (image || !mime || conversation.transportKind === "dm") return;
        image = { bytes: part.bytes, mime };
        break;
      }
      default: return;
    }
  }
  if (text.length > 2_000 || (!text.trim() && !image)) return;
  return { text, image };
}

type ApiReply = { readonly status: number; readonly body: unknown };
export class QqBotApiError extends Error {
  constructor(readonly kind: "authentication" | "unavailable" | "protocol") {
    super({ authentication: "QQ 官方 Bot 鉴权失败。", unavailable: "QQ 官方 Bot 接口暂未响应。",
      protocol: "QQ 官方 Bot 返回了无法识别的响应。" }[kind]);
  }
}

export class QqBotApi {
  readonly #base: URL;
  readonly #appId: string;
  readonly #secret: string;
  readonly #sandbox: boolean;
  #cache?: { readonly token: string; readonly expires: number };
  #refresh?: Promise<string>;

  constructor(config: QqBotConfig, readonly request: typeof fetch = fetch) {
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
      if (status >= 500 || status === 429) throw new QqBotApiError("unavailable");
      if (status < 200 || status >= 300 || !token || !Number.isFinite(seconds) || seconds <= 0) {
        throw new QqBotApiError("authentication");
      }
      this.#cache = { token, expires: Date.now() + seconds * 1000 };
      return token;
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

  async reply(conversation: QqBotConversation, trigger: string, sequence: number, content: ReplyContent,
    signal: AbortSignal): Promise<QqBotReceipt> {
    const path = pathFor(conversation);
    const v2 = conversation.transportKind === "c2c" || conversation.transportKind === "group";
    let body: WireBody;
    try {
      if (v2) {
        if (content.image) {
          // The pinned Tencent Node SDK implements small inline images via file_data.
          const media = await this.#open(path.replace(/\/messages$/u, "/files"), "POST", signal,
            { file_type: 1, file_data: Buffer.from(content.image.bytes).toString("base64"), srv_send_msg: false });
          const file = object(media.body)?.file_info;
          if (media.status < 200 || media.status >= 300 || typeof file !== "string" || !file) {
            return { status: media.status >= 500 || media.status === 408 ? "unknown" : "rejected" };
          }
          body = { content: content.text || " ", msg_type: 7, media: { file_info: file }, msg_id: trigger, msg_seq: sequence };
        } else body = { content: content.text, msg_type: 0, msg_id: trigger, msg_seq: sequence };
      } else if (content.image && conversation.transportKind === "guild") {
        body = new FormData();
        body.set("msg_id", trigger);
        if (content.text) body.set("content", content.text);
        const bytes = new Uint8Array(content.image.bytes);
        body.set("file_image", new Blob([bytes], { type: content.image.mime }),
          content.image.mime === "image/png" ? "image.png" : "image.jpg");
      } else if (content.image) return { status: "unsupported" };
      else body = { content: content.text, msg_id: trigger };
      const result = await this.#open(path, "POST", signal, body);
      return sendReceipt(result.status, result.body);
    } catch (error) {
      return { status: error instanceof QqBotApiError && error.kind === "authentication" ? "rejected" : "unknown" };
    }
  }
}
