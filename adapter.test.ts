import { expect, test } from "bun:test";
import { gatewayLocation, makeReply, sendReceipt } from "./api.ts";
import { openingFrame } from "./gateway.ts";
import { decodeQqBotLegacyConfig, messageRouteKey, parseQqBotMessage, pathFor, qqBotIntents, replyLifetime, replyLimit,
  type QqBotConfig } from "./protocol.ts";

const config: QqBotConfig = { instance: "sample", appId: "12345", appSecret: "synthetic",
  guild: "public", guildDirect: true };
const timestamp = "2025-01-02T03:04:05+08:00";
const base = { timestamp, id: "provider-message", content: "你好" };

test("reads old transport switches and excludes the deprecated static token", () => {
  expect(decodeQqBotLegacyConfig("8000:12345:ignored:synthetic:1:1")).toEqual({
    botId: "8000", appId: "12345", appSecret: "synthetic", groupAndPrivate: true,
    guild: "private", guildDirect: true, transport: "ws",
  });
  expect(decodeQqBotLegacyConfig("8000:12345:ignored:synthetic:2")?.transport).toBe("webhook");
  expect(decodeQqBotLegacyConfig("8000:12345:ignored:synthetic:2:0")).toBeUndefined();
  expect(qqBotIntents(config)).toBe((1 << 25) | (1 << 30) | (1 << 12));
  expect(qqBotIntents({ guild: "private", groupAndPrivate: false })).toBe(1 << 9);
});

test("routes every conversation through its actual QQ Open Platform endpoint", () => {
  const cases = [
    ["C2C_MESSAGE_CREATE", { author: { user_openid: "user-opaque" } },
      "user-opaque", "/v2/users/user-opaque/messages", 60],
    ["GROUP_AT_MESSAGE_CREATE", { author: { member_openid: "member-opaque" }, group_openid: "group-opaque" },
      "member-opaque", "/v2/groups/group-opaque/messages", 60],
    ["AT_MESSAGE_CREATE", { author: { id: "9007199254740993" }, channel_id: "channel-id", guild_id: "guild-id" },
      "9007199254740993", "/channels/channel-id/messages", 5],
    ["DIRECT_MESSAGE_CREATE", { author: { id: "9007199254740993" }, guild_id: "dm-session", src_guild_id: "guild-id" },
      "9007199254740993", "/dms/dm-session/messages", 5],
  ] as const;
  const scopes = [];
  for (const [type, body, actor, path, minutes] of cases) {
    const result = parseQqBotMessage(type, { ...base, ...body }, config)!;
    expect(result.actor).toBe(actor);
    expect(pathFor(result.conversation)).toBe(path);
    expect(result.messageId).toBe("provider-message");
    expect(replyLifetime(result.conversation)).toBe(minutes * 60_000);
    scopes.push(messageRouteKey(result));
  }
  expect(new Set(scopes).size).toBe(4);
  expect(parseQqBotMessage("C2C_MESSAGE_CREATE", { ...base, author: { user_openid: ".." } }, config)).toBeUndefined();
  expect(parseQqBotMessage("C2C_MESSAGE_CREATE", { ...base, author: { user_openid: "bot-id", bot: true } }, config)).toBeUndefined();
});

test("handles authorized channel message formats and separates media and source mentions", () => {
  const event = { ...base, author: { id: "9007199254740993" }, channel_id: "channel", guild_id: "guild",
    content: "  <@!1234>文字", message_reference: { message_id: "quote-id" },
    attachments: [{ url: "//cdn.example/media", content_type: "image/png", filename: "a.png" },
      { url: "file:///var/data/mock", content_type: "image/png" }] };
  expect(parseQqBotMessage("MESSAGE_CREATE", event, config)).toBeUndefined();
  const image = parseQqBotMessage("MESSAGE_CREATE", event, { ...config, guild: "private" })!;
  expect(image.parts).toEqual([{ type: "mention", id: "1234" }, { type: "text", text: "文字" },
    { type: "image", id: "https://cdn.example/media", name: "a.png" }]);
  expect(image.replyTo).toBe("quote-id");
  expect(makeReply(image.conversation, [{ type: "text", text: "<@!1234> & @everyone" }, { type: "mention", id: "1234" }]))
    .toEqual({ text: "&lt;@!1234&gt; &amp; @\u200beveryone<@!1234>", image: undefined });
});

test("keeps QQ Bot gateway credentials on the documented WSS origin", () => {
  expect(gatewayLocation("wss://api.sgroup.qq.com/websocket/")?.hostname).toBe("api.sgroup.qq.com");
  expect(gatewayLocation("wss://sandbox.api.sgroup.qq.com/websocket", true)).toBeTruthy();
  for (const url of ["ws://api.sgroup.qq.com/websocket", "wss://api.sgroup.qq.com.example/websocket",
    "wss://api.sgroup.qq.com:8443/websocket", "wss://name@api.sgroup.qq.com/websocket",
    "wss://sandbox.api.sgroup.qq.com/websocket", "wss://api.sgroup.qq.com/other"]) {
    expect(gatewayLocation(url)).toBeUndefined();
  }
  expect(openingFrame("synthetic", 32, {})).toEqual({
    op: 2, d: { token: "QQBot synthetic", intents: 32, shard: [0, 1] },
  });
  expect(openingFrame("synthetic", 32, { id: "session", sequence: 0 })).toEqual({
    op: 6, d: { token: "QQBot synthetic", session_id: "session", seq: 0 },
  });
});

test("preserves the provider message receipt and separates uncertainty from rejection", () => {
  expect(sendReceipt(200, { id: "opaque-result", timestamp: 1701000000 })).toEqual({
    status: "accepted", messageId: "opaque-result", timestamp: 1701000000,
  });
  expect(sendReceipt(200, {})).toEqual({ status: "unknown" });
  expect(sendReceipt(200, { code: 304023, id: "audit-not-message" })).toEqual({ status: "unknown" });
  expect(sendReceipt(420, { code: 22009 })).toEqual({ status: "rejected" });
  expect(sendReceipt(200, { code: 20007, id: "not-valid" })).toEqual({ status: "rejected" });
  expect(sendReceipt(504, { id: "not-valid" })).toEqual({ status: "unknown" });
});


test("current official limits distinguish C2C, group and channel passive replies",()=>{
  expect(replyLimit({kind:"private",transportKind:"c2c",id:"user"})).toBe(4);
  expect(replyLimit({kind:"group",transportKind:"group",id:"group"})).toBe(5);
  expect(replyLimit({kind:"channel",transportKind:"guild",id:"channel",parentId:"guild"})).toBe(Infinity);
});
