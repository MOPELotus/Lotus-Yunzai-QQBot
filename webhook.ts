// Tencent event-emit.html and sign.html: Ed25519(timestamp + raw body).
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { object, opaqueId } from "./protocol.ts";

export function webhookKeys(secret: string) {
  const bytes = Buffer.from(secret);
  if (!bytes.length) throw new TypeError("appSecret");
  const seed = Buffer.alloc(32);
  for (let index = 0; index < seed.length; index++) seed[index] = bytes[index % bytes.length]!;
  const privateKey = createPrivateKey({ format: "der", type: "pkcs8",
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]) });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

export function createQqBotWebhook(appId: string, secret: string,
  dispatch: (type: string, payload: unknown, outerEventId?: string) => void, clock = Date.now) {
  const keys = webhookKeys(secret);
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (request.headers.get("x-bot-appid") !== appId) return new Response(null, { status: 403 });
    if (Number(request.headers.get("content-length")) > 512_000) return new Response(null, { status: 413 });
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = request.body?.getReader();
    try {
      if (reader) while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 512_000) { await reader.cancel(); return new Response(null, { status: 413 }); }
        chunks.push(value);
      }
    } catch { return new Response(null, { status: 400 }); }
    const raw = Buffer.concat(chunks);
    let frame: Readonly<Record<string, unknown>> | undefined;
    try { frame = object(JSON.parse(raw.toString("utf8"))); } catch { return new Response(null, { status: 400 }); }
    if (!frame) return new Response(null, { status: 400 });
    if (frame.op === 13) {
      const data = object(frame.d);
      // Restrict the unsigned challenge to its documented token shape; never sign arbitrary event bodies.
      if (typeof data?.plain_token !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(data.plain_token) ||
          typeof data.event_ts !== "string" || !/^\d{1,16}$/u.test(data.event_ts)) return new Response(null, { status: 400 });
      return Response.json({ plain_token: data.plain_token,
        signature: sign(null, Buffer.from(data.event_ts + data.plain_token), keys.privateKey).toString("hex") });
    }
    const timestamp = request.headers.get("x-signature-timestamp") ?? "";
    const signature = request.headers.get("x-signature-ed25519") ?? "";
    if (!/^\d{1,16}$/u.test(timestamp) || Math.abs(clock() - Number(timestamp) * 1000) > 300_000 ||
        !/^[0-9a-f]{128}$/iu.test(signature) ||
        !verify(null, Buffer.concat([Buffer.from(timestamp), raw]), keys.publicKey, Buffer.from(signature, "hex"))) {
      return new Response(null, { status: 401 });
    }
    if (frame.op === 0 && typeof frame.t === "string") dispatch(frame.t, frame.d, opaqueId(frame.id));
    return Response.json({ op: 12 });
  };
}
