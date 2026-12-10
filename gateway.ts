// WebSocket lifecycle follows the Tencent gateway contract and pinned Node SDK a5a8d1a.
import { QqBotApi, QqBotApiError } from "./api.ts";
import { object, opaqueId } from "./protocol.ts";

export type QqBotSocketFactory = (url: string) => WebSocket;
interface Session { id?: string; sequence?: number }
export const GatewayOp = { dispatch: 0, heartbeat: 1, identify: 2, resume: 6, reconnect: 7,
  invalidSession: 9, hello: 10, ack: 11 } as const;

export function openingFrame(token: string, intents: number, session: Readonly<Session>) {
  return session.id && session.sequence !== undefined
    ? { op: GatewayOp.resume, d: { token: "QQBot " + token, session_id: session.id, seq: session.sequence } }
    : { op: GatewayOp.identify, d: { token: "QQBot " + token, intents, shard: [0, 1] } };
}

const wait = (delay: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, delay);
  signal.addEventListener("abort", done, { once: true });
});
const fatalCodes = new Set([4004, 4914, 4915]);
const expiredCodes = new Set([4006, 4007, 4009]);

interface GatewayExit {
  readonly ready: boolean;
  readonly delay?: number;
  readonly forbidden?: boolean;
  readonly invalid?: boolean;
}
interface GatewayCallbacks {
  readonly dispatch: (type: string, payload: unknown, outerEventId?: string) => void;
  readonly online: (ready: boolean) => void;
}

function runSocket(url: URL, token: string, intents: number, session: Session, callbacks: GatewayCallbacks,
  signal: AbortSignal, connect: QqBotSocketFactory): Promise<GatewayExit> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve({ ready: false }); return; }
    const socket = connect(url.href);
    let ready = false;
    let hello = false;
    let finished = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let failed: ReturnType<typeof setTimeout> | undefined;
    let sentAt = 0;
    const handshake = setTimeout(() => finish({ ready }), 15_000);
    function finish(exit: GatewayExit) {
      if (finished) return;
      finished = true;
      clearTimeout(handshake);
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (failed !== undefined) clearTimeout(failed);
      signal.removeEventListener("abort", abort);
      callbacks.online(false);
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      resolve(exit);
    }
    function abort() { finish({ ready }); }
    function heartbeatFrame(track: boolean) {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ op: GatewayOp.heartbeat, d: session.sequence ?? null }));
      if (track && !sentAt) sentAt = Date.now();
    }
    signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("error", () => {
      // The close event usually follows and supplies the server's real close code.
      if (!finished && failed === undefined) failed = setTimeout(() => finish({ ready }), 1_000);
    });
    socket.addEventListener("close", event => {
      const { code } = event;
      if (expiredCodes.has(code)) { delete session.id; delete session.sequence; }
      finish({ ready, forbidden: fatalCodes.has(code), delay: code === 4008 ? 60_000 : undefined });
    });
    socket.addEventListener("message", ({ data }) => {
      if (finished || signal.aborted || typeof data !== "string" || data.length > 512_000) return;
      try {
        const frame = object(JSON.parse(data));
        if (!frame) return;
        if (frame.op === GatewayOp.hello && !hello) {
          const interval = object(frame.d)?.heartbeat_interval;
          if (typeof interval !== "number" || !Number.isSafeInteger(interval) || interval <= 0 || interval > 300_000 ||
              new URL(socket.url).href !== url.href) {
            finish({ ready, forbidden: true });
            return;
          }
          hello = true;
          socket.send(JSON.stringify(openingFrame(token, intents, session)));
          heartbeat = setInterval(() => {
            if (sentAt && Date.now() - sentAt >= interval * 2) finish({ ready });
            else heartbeatFrame(true);
          }, interval);
        } else if (frame.op === GatewayOp.ack) sentAt = 0;
        else if (frame.op === GatewayOp.heartbeat && hello) heartbeatFrame(false);
        else if (frame.op === GatewayOp.reconnect) finish({ ready });
        else if (frame.op === GatewayOp.invalidSession) {
          delete session.id;
          delete session.sequence;
          finish({ ready, invalid: true, delay: 3_000 });
        } else if (frame.op === GatewayOp.dispatch && hello && typeof frame.t === "string") {
          if (typeof frame.s === "number" && Number.isSafeInteger(frame.s) && frame.s >= 0) session.sequence = frame.s;
          if (frame.t === "READY" || frame.t === "RESUMED") {
            if (frame.t === "READY") session.id = opaqueId(object(frame.d)?.session_id);
            if (!session.id) { finish({ ready, invalid: true }); return; }
            ready = true;
            clearTimeout(handshake);
            callbacks.online(true);
          } else if (ready) callbacks.dispatch(frame.t, frame.d, opaqueId(frame.id));
        }
      } catch {
        // A malformed frame cannot reach the adapter or reveal session data.
      }
    });
    if (signal.aborted) abort();
  });
}

export async function runQqBotGateway(api: QqBotApi, intents: number, callbacks: GatewayCallbacks,
  signal: AbortSignal, connect: QqBotSocketFactory = url => new WebSocket(url)): Promise<void> {
  const session: Session = {};
  let consecutiveFailures = 0;
  let invalid = 0;
  while (!signal.aborted) {
    let result: GatewayExit;
    try {
      const { url, token } = await api.connectInfo(signal);
      result = await runSocket(url, token, intents, session, callbacks, signal, connect);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof QqBotApiError && error.kind !== "unavailable") throw error;
      result = { ready: false };
    }
    if (signal.aborted) return;
    invalid = result.invalid ? invalid + 1 : 0;
    if (result.forbidden || invalid >= 3) throw new Error("QQ 官方 Bot 未获授权连接或订阅所选事件。");
    consecutiveFailures = result.ready ? 0 : consecutiveFailures + 1;
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(6, consecutiveFailures));
    await wait(result.delay ?? delay, signal);
  }
}
