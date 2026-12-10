import { makeReply, QqBotApi } from "./api.ts";
import { runQqBotGateway, type QqBotSocketFactory } from "./gateway.ts";
import { messageRouteKey, parseQqBotMessage, qqBotIntents, replyLifetime, validateConfig,
  type QqBotConfig, type QqBotMessage, type QqBotOutgoingPart, type QqBotReceipt, type QqBotRoute } from "./protocol.ts";

import { createQqBotWebhook } from "./webhook.ts";

interface ObservedMessage {
  readonly message: QqBotMessage;
  readonly expires: number;
  sequence: number;
}

export interface QqBotDependencies {
  readonly request?: typeof fetch;
  readonly connectWebSocket?: QqBotSocketFactory;
  readonly onReceiveError?: (error: unknown) => void;
}

/** Installs one explicitly configured QQ Bot account without numeric QQ permission aliases. */
export function createQqBotGateway(config: QqBotConfig, dependencies: QqBotDependencies = {}) {
  const account = Object.freeze({ ...config });
  validateConfig(account);
  const api = new QqBotApi(account, dependencies.request);
  const observed = new Map<string, ObservedMessage>();
  let lifecycle: AbortSignal | undefined;
  let online = false;
  let receiver: ((message: QqBotMessage) => Promise<void>) | undefined;
  const key = (route: QqBotRoute, messageId: string) => JSON.stringify([messageRouteKey(route), messageId]);
  function dispatch(type: string, body: unknown) {
    const active = lifecycle;
    const receive = receiver;
    if (!active || active.aborted || !receive) return;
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
      }
    },
    async send(route: QqBotRoute, parts: readonly QqBotOutgoingPart[], signal: AbortSignal): Promise<QqBotReceipt> {
      if (!lifecycle || lifecycle.aborted || signal.aborted || !online) return { status: "unknown" };
      if (!route.replyTo) return { status: "unsupported" };
      const known = observed.get(key(route, route.replyTo));
      if (!known || known.expires <= Date.now()) return { status: "rejected" };
      const { conversation, messageId } = known.message;
      const v2 = conversation.transportKind === "c2c" || conversation.transportKind === "group";
      if (v2 && known.sequence >= 5) return { status: "rejected" };
      const content = makeReply(conversation, parts);
      if (!content) return { status: "unsupported" };
      return api.reply(conversation, messageId, ++known.sequence, content,
        AbortSignal.any([lifecycle, signal]));
    },
  };
}
