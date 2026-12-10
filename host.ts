import { makeReply, QqBotApi, mediaByteLimit } from "./api.ts";
import { runQqBotGateway, type QqBotSocketFactory } from "./gateway.ts";
import { opaqueId, object, messageRouteKey, parseQqBotMessage, qqBotIntents, replyLifetime, validateConfig,
  type QqBotConfig, type QqBotMessage, type QqBotOutgoingPart, type QqBotReceipt, type QqBotRoute, type QqBotRecallResult, type QqBotBatchReceipt, type QqBotConversation, type QqBotButton, type QqBotInteraction } from "./protocol.ts";

import { createQqBotWebhook } from "./webhook.ts";

interface ObservedMessage {
  readonly message: QqBotMessage;
  readonly expires: number;
  sequence: number;
}

export interface QqBotDependencies {
  readonly request?: typeof fetch;
  readonly connectWebSocket?: QqBotSocketFactory;
  readonly onInteraction?: (event: QqBotInteraction, signal: AbortSignal) => Promise<0 | 1 | 2 | 3 | 4 | 5> | 0 | 1 | 2 | 3 | 4 | 5;
  readonly onReceiveError?: (error: unknown) => void;
}

/** Installs one explicitly configured QQ Bot account without numeric QQ permission aliases. */
export function createQqBotGateway(config: QqBotConfig, dependencies: QqBotDependencies = {}) {
  const account = Object.freeze({ ...config, allowedButtonSchemes: config.allowedButtonSchemes && Object.freeze([...config.allowedButtonSchemes]) });
  validateConfig(account);
  const api = new QqBotApi(account, dependencies.request);
  const observed = new Map<string, ObservedMessage>();
  const sent = new Map<string, { conversation: QqBotConversation; expires: number; recall?: Promise<QqBotRecallResult> }>();
  const callbacks = new Map<string, { route: QqBotRoute; button: QqBotButton; expires: number; messageId: string }>();
  const interactions = new Set<string>();
  const interactionKey = (route: QqBotRoute, buttonId: string, data: string) => JSON.stringify([messageRouteKey(route), buttonId, data]);
  let lifecycle: AbortSignal | undefined;
  let online = false;
  let receiver: ((message: QqBotMessage) => Promise<void>) | undefined;
  const key = (route: QqBotRoute, messageId: string) => JSON.stringify([messageRouteKey(route), messageId]);
  function dispatch(type: string, body: unknown) {
    const active = lifecycle;
    const receive = receiver;
    if (!active || active.aborted || !receive) return;
    if (type === "INTERACTION_CREATE" && account.interactions === true) {
      void dispatchInteraction(body, active).catch(() => undefined); return;
    }
    const message = parseQqBotMessage(type, body, account);
    if (!message) return;
    const now = Date.now();
    const expires = Math.min(now, Date.parse(message.providerTimestamp)) + replyLifetime(message.conversation);
    if (expires <= now) return;
    const id = key(message, message.messageId);
    if (observed.has(id)) return;
    observed.set(id, { message, expires, sequence: 0 });
    if (observed.size > 4096) observed.delete(observed.keys().next().value!);
    void Promise.resolve().then(async () => {
      if (!active.aborted) await receive(message);
    }).catch(error => { dependencies.onReceiveError?.(error); });
  }
  async function dispatchInteraction(input: unknown, signal: AbortSignal) {
    const body = object(input), data = object(body?.data), resolved = object(data?.resolved);
    const eventId = opaqueId(body?.id), buttonId = opaqueId(resolved?.button_id);
    const value = typeof resolved?.button_data === "string" && resolved.button_data.length <= 2048 ? resolved.button_data : undefined;
    if (!eventId || !buttonId || value === undefined || (body?.type !== 11 && data?.type !== 11)) return;
    if (interactions.has(eventId)) { await api.acknowledgeInteraction(eventId, 3, signal); return; }
    interactions.add(eventId); if (interactions.size > 2048) interactions.delete(interactions.values().next().value!);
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
    const known = route && callbacks.get(interactionKey(route, buttonId, value));
    const permission = known?.button.action.permission ?? {type:"all" as const};
    let code: 0 | 1 | 2 | 3 | 4 | 5 = 4;
    if (actor && route && known && known.expires > Date.now() && dependencies.onInteraction &&
        !(permission.type === "users" && !permission.ids?.includes(actor))) {
      const timeout = new AbortController();
      const active = AbortSignal.any([signal, timeout.signal]);
      const timer = setTimeout(() => timeout.abort(), 2_000);
      let onAbort: (() => void) | undefined;
      try {
        const expired = new Promise<1>(resolve => {
          onAbort = () => resolve(1);
          active.addEventListener("abort", onAbort, {once:true});
          if (active.aborted) resolve(1);
        });
        const reply = await Promise.race([expired, dependencies.onInteraction({scope,conversation:route.conversation,actor,eventId,buttonId,data:value,
          messageId:known.messageId,permission}, active)]);
        code = [0,1,2,3,4,5].includes(reply) ? reply : 1;
      } catch { code = 1; }
      finally { clearTimeout(timer); if (onAbort) active.removeEventListener("abort", onAbort); }
    }
    if (!signal.aborted) await api.acknowledgeInteraction(eventId, code, signal);
  }
  async function send(route: QqBotRoute, parts: readonly QqBotOutgoingPart[], signal: AbortSignal): Promise<QqBotReceipt> {
    if (!lifecycle || lifecycle.aborted || signal.aborted || !online) return { status: "unknown" };
    if (!route.replyTo) return { status: "unsupported" };
    const known = observed.get(key(route, route.replyTo));
    if (!known || known.expires <= Date.now()) return { status: "rejected" };
    const { conversation, messageId } = known.message;
    const v2 = conversation.transportKind === "c2c" || conversation.transportKind === "group";
    if (v2 && known.sequence >= 5) return { status: "rejected" };
    const content = makeReply(conversation, parts, account.allowedButtonSchemes);
    if (!content) return { status: "unsupported" };
    const receipt = await api.reply(conversation, messageId, ++known.sequence, content,
      AbortSignal.any([lifecycle, signal]));
    if (receipt.status === "accepted" && lifecycle && !lifecycle.aborted && !signal.aborted) {
      sent.set(key(route, receipt.messageId), { conversation, expires: Date.now() + (v2 ? 120_000 : 24 * 60 * 60_000) });
      if (sent.size > 4096) sent.delete(sent.keys().next().value!);
      for (const part of parts) if (part.type === "keyboard" && "rows" in part) {
        for (const row of part.rows) for (const button of row.buttons) if (button.action.type === "callback") {
          callbacks.set(interactionKey(route, button.id, button.action.data), {route,button:structuredClone(button),
            messageId:receipt.messageId,expires:Date.now()+5*60_000});
          if (callbacks.size>2048) callbacks.delete(callbacks.keys().next().value!);
        }
      }
    }
    return receipt;
  }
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
    send,
    async sendMany(route: QqBotRoute, messages: readonly (readonly QqBotOutgoingPart[])[], signal: AbortSignal): Promise<QqBotBatchReceipt> {
      const total = Array.isArray(messages) ? messages.length : 0;
      const receipts: QqBotReceipt[] = [];
      let completed = 0;
      const result = (status: QqBotBatchReceipt["status"]): QqBotBatchReceipt => ({ status, receipts, completed, remaining: total - receipts.length });
      if (!Array.isArray(messages) || total < 1 || total > 100) return result("unsupported");
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online || !route.replyTo) return result("rejected");
      const known = observed.get(key(route, route.replyTo));
      if (!known || known.expires <= Date.now()) return result("rejected");
      let bytes = 0;
      for (const parts of messages) {
        if (!Array.isArray(parts) || !parts.length || parts.length > 128 || !makeReply(known.message.conversation, parts, account.allowedButtonSchemes)) return result("unsupported");
        for (const part of parts) if ("bytes" in part) bytes += part.bytes.byteLength;
        if (bytes > mediaByteLimit) return result("unsupported");
      }
      const v2 = ["c2c", "group"].includes(known.message.conversation.transportKind);
      const active = AbortSignal.any([lifecycle, signal]);
      for (const parts of messages) {
        if (active.aborted || known.expires <= Date.now() || v2 && known.sequence >= 5) return result(completed ? "partial" : "rejected");
        // Official channel API is limited to five messages per second. This batch stays below that ceiling.
        if (completed && known.message.conversation.transportKind === "guild") {
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); active.removeEventListener("abort", done); resolve(); };
            const timer = setTimeout(done, 250); active.addEventListener("abort", done, { once:true });
            if (active.aborted) done();
          });
          if (active.aborted) return result("partial");
        }
        const receipt = await send(route, parts, active);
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
