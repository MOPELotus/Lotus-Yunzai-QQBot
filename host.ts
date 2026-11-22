import { makeReply, QqBotApi } from "./api.ts";
import { runQqBotGateway } from "./gateway.ts";
import { messageRouteKey, parseQqBotMessage, qqBotIntents, replyLifetime, validateConfig,
  type QqBotConfig, type QqBotMessage, type QqBotOutgoingPart, type QqBotReceipt, type QqBotRoute } from "./protocol.ts";

interface ObservedMessage {
  readonly message: QqBotMessage;
  readonly expires: number;
  sequence: number;
}

/** Installs one explicitly configured QQ Bot account without numeric QQ permission aliases. */
export function createQqBotGateway(config: QqBotConfig) {
  const account = Object.freeze({ ...config });
  validateConfig(account);
  const api = new QqBotApi(account);
  const observed = new Map<string, ObservedMessage>();
  let lifecycle: AbortSignal | undefined;
  let online = false;
  const key = (route: QqBotRoute, messageId: string) => JSON.stringify([messageRouteKey(route), messageId]);
  return {
    async start(receive: (message: QqBotMessage) => Promise<void>, signal: AbortSignal): Promise<void> {
      if (signal.aborted) return;
      if (lifecycle) throw new Error("QQ 官方 Bot 已经运行。");
      lifecycle = signal;
      try {
        await runQqBotGateway(api, qqBotIntents(account), {
          online(ready) { online = ready; },
          dispatch(type, body) {
            const message = parseQqBotMessage(type, body, account);
            if (!message || signal.aborted) return;
            const now = Date.now();
            const expires = Math.min(now, Date.parse(message.providerTimestamp)) + replyLifetime(message.conversation);
            if (expires <= now) return;
            const id = key(message, message.messageId);
            if (observed.has(id)) return;
            observed.set(id, { message, expires, sequence: 0 });
            if (observed.size > 4096) observed.delete(observed.keys().next().value!);
            void Promise.resolve().then(async () => {
              if (!signal.aborted) await receive(message);
            }).catch(() => undefined);
          },
        }, signal);
      } finally {
        lifecycle = undefined;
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
