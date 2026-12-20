import { expect, test } from "bun:test";
import { createQqBotGateway, parseQqBotConfig } from "./index.ts";
import { QqBotApi } from "./api.ts";
import type { QqBotMessage } from "./protocol.ts";

const config = { instance: "offline", appId: "12345", appSecret: "synthetic", guild: "public" as const };
const json = (body: unknown, status = 200) => Response.json(body, { status });
const signal = () => new AbortController().signal;
const until = async (predicate: () => boolean) => {
  for (let index = 0; index < 100; index++) {
    if (predicate()) return;
    await Bun.sleep(1);
  }
  throw new Error("simulation condition timed out");
};

class Socket extends EventTarget {
  readonly url = "wss://api.sgroup.qq.com/websocket/";
  readyState: number = WebSocket.OPEN;
  frames: Record<string, unknown>[] = [];
  close() { this.readyState = WebSocket.CLOSED; }
  frame(value: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) })); }
  send(value: string) { this.frames.push(JSON.parse(value)); }
}

test("simulates REST authentication, gateway dispatch, scoped reply and shutdown without live accounts", async () => {
  const socket = new Socket();
  const requests: { path: string; body: unknown; authorization: string | null }[] = [];
  const request = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(["bots.qq.com", "api.sgroup.qq.com", "api.bot.qq.com"]).toContain(url.hostname);
    requests.push({ path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      authorization: new Headers(init?.headers).get("authorization") });
    if (url.pathname === "/app/getAppAccessToken") {
      expect(url.origin).toBe("https://api.bot.qq.com");
      return json({ access_token: "offline-token", expires_in: 7200 });
    }
    if (url.pathname === "/gateway") return json({ url: socket.url });
    if (url.pathname === "/v2/groups/group-opaque/messages") return json({ id: "reply-opaque" });
    throw new Error("unexpected offline request");
  }) as typeof fetch;
  const controller = new AbortController();
  const incoming: QqBotMessage[] = [];
  const gateway = createQqBotGateway(config, { request, connectWebSocket: () => socket as unknown as WebSocket });
  const running = gateway.start(async message => { incoming.push(message); }, controller.signal);
  try {
    await until(() => requests.some(item => item.path === "/gateway"));
    await Bun.sleep(1);
    socket.frame({ op: 10, d: { heartbeat_interval: 1000 } });
    expect(socket.frames[0]?.op).toBe(2);
    socket.frame({ op: 0, t: "READY", s: 1, d: { session_id: "offline-session" } });
    const frame = { op: 0, t: "GROUP_AT_MESSAGE_CREATE", s: 2, d: {
      id: "trigger-opaque", timestamp: new Date().toISOString(), group_openid: "group-opaque",
      author: { member_openid: "member-opaque" }, content: "/ping",
    } };
    socket.frame(frame);
    socket.frame(frame);
    await until(() => incoming.length === 1);
    const message = incoming[0]!;
    expect(message.scope).toEqual({ adapter: "qqbot", instance: "offline", platform: "qq", account: "12345" });
    expect(message.actor).toBe("member-opaque");
    const receipt = await gateway.send({ ...message, replyTo: message.messageId }, [{ type: "text", text: "pong" }], signal());
    expect(receipt).toEqual({ status: "accepted", messageId: "reply-opaque" });
    expect(requests.at(-1)?.body).toEqual({ content: "pong", msg_type: 0, msg_id: "trigger-opaque", msg_seq: 1 });
    expect(requests.at(-1)?.authorization).toBe("QQBot offline-token");
    expect(await gateway.send({ ...message, replyTo: "unseen" }, [{ type: "text", text: "pong" }], signal()))
      .toEqual({ status: "rejected" });
    expect(requests.filter(item => item.path === "/app/getAppAccessToken")).toHaveLength(1);
  } finally {
    controller.abort();
    await running;
  }
  expect(socket.readyState).toBe(WebSocket.CLOSED);
  expect(await gateway.send(incoming[0]!, [{ type: "text", text: "late" }], signal())).toEqual({ status: "unknown" });
});

test("refreshes after explicit authentication denial but never replays uncertain message sends", async () => {
  let tokens = 0;
  let posts = 0;
  const request = (async (input: URL | RequestInfo) => {
    const path = new URL(String(input)).pathname;
    if (path === "/app/getAppAccessToken") return json({ access_token: `synthetic-${++tokens}`, expires_in: 7200 });
    posts++;
    if (posts === 1) return json({ code: 401 }, 401);
    if (posts === 2) return json({ id: "accepted" });
    throw new Error("synthetic connection reset after send");
  }) as typeof fetch;
  const api = new QqBotApi(config, request);
  const destination = { kind: "group", transportKind: "group", id: "group" } as const;
  expect(await api.reply(destination, "trigger", 1, { text: "first" }, signal()))
    .toEqual({ status: "accepted", messageId: "accepted" });
  expect(tokens).toBe(2);
  expect(posts).toBe(2);
  expect(await api.reply(destination, "trigger", 2, { text: "second" }, signal())).toEqual({ status: "unknown" });
  expect(posts).toBe(3);
});

test("configuration decoding preserves opaque account scope and rejects invalid switches", () => {
  expect(parseQqBotConfig({ ...config, irrelevant: "discard" })).toEqual({ ...config,
    transport: undefined, sandbox: undefined, groupAndPrivate: undefined, guildDirect: undefined });
  expect(() => parseQqBotConfig({ ...config, appId: 12345 })).toThrow();
  expect(() => parseQqBotConfig({ ...config, guild: "invalid" })).toThrow();
  expect(() => parseQqBotConfig(null)).toThrow();
  expect(() => parseQqBotConfig({ ...config, transport: "other" })).toThrow();
});

test("verifies webhook signature and challenge, rejects tampering, replay and cross-app requests", async () => {
  const { sign, verify } = await import("node:crypto");
  const { createQqBotWebhook, webhookKeys } = await import("./webhook.ts");
  const keys = webhookKeys("DG5g3B4j9X2KOErG");
  const events: string[] = [];
  const webhook = createQqBotWebhook("11111111", "DG5g3B4j9X2KOErG", type => events.push(type), () => 1725442341000);
  const request = (body: string, signature?: string, appId = "11111111", timestamp = "1725442341") => new Request("https://local.test/callback", {
    method: "POST", headers: { "x-bot-appid": appId, "x-signature-timestamp": timestamp,
      ...(signature ? { "x-signature-ed25519": signature } : {}) }, body,
  });
  const challenge = await webhook(request(JSON.stringify({ op: 13, d: { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: "1725442341" } })));
  const result = await challenge.json();
  expect(result.signature).toBe("87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706");
  expect(verify(null, Buffer.from("1725442341Arq0D5A61EgUu4OxUvOp"), keys.publicKey, Buffer.from(result.signature, "hex"))).toBe(true);
  const raw = JSON.stringify({ op: 0, t: "C2C_MESSAGE_CREATE", d: {} });
  const signature = sign(null, Buffer.from("1725442341" + raw), keys.privateKey).toString("hex");
  expect((await webhook(request(raw, signature))).status).toBe(200);
  expect(events).toEqual(["C2C_MESSAGE_CREATE"]);
  expect((await webhook(request(raw + " ", signature))).status).toBe(401);
  expect((await webhook(request(raw, signature, "wrong"))).status).toBe(403);
  expect((await webhook(request(raw, signature, "11111111", "1"))).status).toBe(401);
  expect((await webhook(request(raw))).status).toBe(401);
  expect((await webhook(request(JSON.stringify({ op: 13, d: { plain_token: raw, event_ts: "1725442341" } })))).status).toBe(400);
  expect(events).toHaveLength(1);
});

test("webhook mode runs four conversation routes, image upload and unsupported media without WebSocket", async () => {
  const { sign } = await import("node:crypto");
  const { webhookKeys } = await import("./webhook.ts");
  const controller = new AbortController();
  const incoming: QqBotMessage[] = [];
  const posts: string[] = [];
  const request = (async (url: URL | RequestInfo, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/app/getAppAccessToken") return json({ access_token: "offline", expires_in: 7200 });
    posts.push(path);
    if (path.endsWith("/files")) {
      const data = JSON.parse(String(init?.body));
      expect(data.srv_send_msg).toBe(false);
      expect(data.file_type).toBe(1);
      return json({ file_info: "uploaded" });
    }
    return json({ id: `reply-${posts.length}` });
  }) as typeof fetch;
  const gateway = createQqBotGateway({ ...config, transport: "webhook", guildDirect: true }, {
    request, connectWebSocket: () => { throw new Error("webhook must not connect WebSocket"); },
  });
  const running = gateway.start(async event => { incoming.push(event); }, controller.signal);
  const keys = webhookKeys(config.appSecret);
  const cases = [
    ["C2C_MESSAGE_CREATE", { author: { user_openid: "user" } }, "/v2/users/user/messages"],
    ["GROUP_AT_MESSAGE_CREATE", { author: { member_openid: "member" }, group_openid: "group" }, "/v2/groups/group/messages"],
    ["AT_MESSAGE_CREATE", { author: { id: "11" }, channel_id: "channel", guild_id: "guild" }, "/channels/channel/messages"],
    ["DIRECT_MESSAGE_CREATE", { author: { id: "11" }, guild_id: "dm" }, "/dms/dm/messages"],
  ] as const;
  try {
    for (const [type, extra, path] of cases) {
      const raw = JSON.stringify({ op: 0, t: type, d: { ...extra, id: `event-${type}`,
        timestamp: new Date().toISOString(), content: "ping" } });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const response = await gateway.handleWebhook(new Request("https://local.test/callback", {
        method: "POST", body: raw, headers: { "x-bot-appid": config.appId, "x-signature-timestamp": timestamp,
          "x-signature-ed25519": sign(null, Buffer.from(timestamp + raw), keys.privateKey).toString("hex") },
      }));
      expect(response.status).toBe(200);
      await until(() => incoming.some(event => event.messageId === `event-${type}`));
      const event = incoming.at(-1)!;
      const route = { ...event, replyTo: event.messageId };
      expect((await gateway.send(route, [{ type: "text", text: "pong" }], signal())).status).toBe("accepted");
      expect(posts.at(-1)).toBe(path);
      expect(await gateway.send(route, [{ type: "audio", bytes: new Uint8Array([1]), name: "audio" }], signal()))
        .toEqual({ status: "unsupported" });
      const image = { type: "image", bytes: new Uint8Array([137,80,78,71,13,10,26,10,0]), name: "image.png" } as const;
      const receipt = await gateway.send(route, [image], signal());
      expect(receipt.status).toBe("accepted");
    }
    expect(incoming).toHaveLength(4);
    expect(posts).toContain("/v2/users/user/files");
    expect(posts).toContain("/v2/groups/group/files");
  } finally { controller.abort(); await running; }
  expect((await gateway.handleWebhook(new Request("https://local.test/callback"))).status).toBe(503);
});

test("startup authentication rejection is observable and clears lifecycle for a corrected restart", async () => {
  let allowed = false;
  const request = (async (input: URL | RequestInfo) => {
    if (new URL(String(input)).pathname === "/app/getAppAccessToken") {
      return allowed ? json({ access_token: "synthetic", expires_in: 7200 }) : json({ code: 40013 }, 401);
    }
    return json({ url: "wss://api.bot.qq.com/websocket/" });
  }) as typeof fetch;
  const sockets: Socket[] = [];
  const gateway = createQqBotGateway(config, { request, connectWebSocket: () => {
    const socket = new Socket(); sockets.push(socket); return socket as unknown as WebSocket;
  } });
  const failed = new AbortController();
  await expect(gateway.start(async () => {}, failed.signal)).rejects.toMatchObject({ kind: "authentication" });
  expect(sockets).toHaveLength(0);
  allowed = true;
  const restarted = new AbortController();
  const running = gateway.start(async () => {}, restarted.signal);
  try {
    await until(() => sockets.length === 1);
    await expect(gateway.start(async () => {}, signal())).rejects.toThrow();
  } finally { restarted.abort(); await running; }
  expect(sockets[0]?.readyState).toBe(WebSocket.CLOSED);
});

test("fatal gateway rejection terminates instead of reconnecting indefinitely", async () => {
  const socket = new Socket();
  let connections = 0;
  const request = (async (input: URL | RequestInfo) => new URL(String(input)).pathname === "/app/getAppAccessToken"
    ? json({ access_token: "offline", expires_in: 7200 }) : json({ url: socket.url })) as typeof fetch;
  const gateway = createQqBotGateway(config, { request, connectWebSocket: () => {
    connections++; return socket as unknown as WebSocket;
  } });
  const controller = new AbortController();
  const outcome = gateway.start(async () => {}, controller.signal).then(() => undefined, error => error);
  try {
    await until(() => connections === 1);
    const close = new Event("close");
    Object.defineProperty(close, "code", { value: 4004 });
    socket.dispatchEvent(close);
    expect(await outcome).toBeInstanceOf(Error);
    expect(connections).toBe(1);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  } finally { controller.abort(); await outcome; }
});

test("WebSocket interaction retains the actual outer event ID separately from acknowledgement ID",async()=>{
  const socket=new Socket();const posts:Record<string,unknown>[]=[];const acknowledgements:string[]=[];let received:QqBotMessage|undefined;let connected=false;
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input));
    if(url.pathname.includes("getAppAccessToken"))return json({access_token:"synthetic-access",expires_in:7200});
    if(url.pathname==="/gateway"){connected=true;return json({url:socket.url});}
    if(init?.method==="PUT"){acknowledgements.push(url.pathname);return new Response(null,{status:204});}
    posts.push(JSON.parse(String(init?.body)));return json({id:"actual-reply"});
  }) as typeof fetch;
  const c=new AbortController();const gateway=createQqBotGateway({...config,interactions:true},{request,connectWebSocket:()=>socket as unknown as WebSocket,
    onInteraction:async(event,_signal,reply)=>{expect(event.eventId).toBe("ws-inner-interaction");expect(event.replyEventId).toBe("ws-outer-event");
      expect((await reply([{type:"text",text:"trusted action"}])).status).toBe("accepted");return 0 as const;}});
  const running=gateway.start(async message=>{received=message;},c.signal);
  try{
    await until(()=>connected);await Bun.sleep(1);socket.frame({op:10,d:{heartbeat_interval:1000}});
    socket.frame({op:0,t:"READY",s:1,d:{session_id:"interaction-session"}});
    socket.frame({op:0,t:"GROUP_AT_MESSAGE_CREATE",s:2,d:{id:"ws-message",timestamp:new Date().toISOString(),group_openid:"group",author:{member_openid:"actor"},content:"menu"}});
    await until(()=>!!received);
    expect((await gateway.send({...received!,replyTo:received!.messageId},[{type:"markdown",content:"Menu"},{type:"keyboard",rows:[{buttons:[{id:"help",label:"Help",action:{type:"callback",data:"trusted:help"}}]}]}],c.signal)).status).toBe("accepted");
    socket.frame({op:0,t:"INTERACTION_CREATE",s:3,id:"ws-outer-event",d:{id:"ws-inner-interaction",type:11,chat_type:1,group_openid:"group",group_member_openid:"actor",data:{resolved:{button_id:"help",button_data:"trusted:help"}}}});
    await until(()=>acknowledgements.length===1);
    expect(posts[1]).toMatchObject({event_id:"ws-outer-event",msg_seq:1,content:"trusted action"});expect(posts[1]).not.toHaveProperty("msg_id");
    expect(acknowledgements).toEqual(["/interactions/ws-inner-interaction"]);
  }finally{c.abort();await running;}
});

test("WebSocket notices retain real outer event identity and opt-in categories",async()=>{
 const socket=new Socket(),seen:unknown[]=[];let ready=false;
 const request=(async(input:URL|RequestInfo)=>{const path=new URL(String(input)).pathname;if(path==="/app/getAppAccessToken")return json({access_token:"offline",expires_in:7200});ready=true;return json({url:socket.url});}) as typeof fetch;
 const gateway=createQqBotGateway({...config,noticeGroups:["guild-members"]},{request,connectWebSocket:()=>socket as unknown as WebSocket,onNotice:n=>{seen.push(n);}}),stop=new AbortController();const run=gateway.start(async()=>{},stop.signal);
 try{
  await until(()=>ready);await Bun.sleep(1);socket.frame({op:10,d:{heartbeat_interval:1000}});
  expect((socket.frames[0]?.d as {intents:number}).intents&2).toBe(2);
  socket.frame({op:0,t:"READY",s:1,d:{session_id:"synthetic"}});
  socket.frame({op:0,t:"GUILD_MEMBER_ADD",id:"actual-event",s:2,d:{guild_id:"g",user:{id:"u",username:"name"},roles:["1"],joined_at:"2026-01-01"}});
  await until(()=>seen.length===1);expect(seen[0]).toMatchObject({type:"GUILD_MEMBER_ADD",eventId:"actual-event",guildId:"g",subjectId:"u"});
  socket.frame({op:0,t:"GROUP_MEMBER_ADD",id:"unsubscribed",s:3,d:{group_openid:"g",member_openid:"u",timestamp:100}});await Bun.sleep(1);expect(seen).toHaveLength(1);
 }finally{stop.abort();await run;}
});
