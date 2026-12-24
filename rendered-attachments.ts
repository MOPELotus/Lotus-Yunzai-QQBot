import { object } from "./protocol-values.ts";

/** Platform-rendered attachments carry media references, never actor or command authority. */
export function renderedAttachments(body: Readonly<Record<string, unknown>>) {
  if (body.message_type !== 102 && body.message_type !== 103) return [];
  const sources: string[] = [];
  if (body.message_type === 102 && typeof body.content === "string") sources.push(body.content);
  if (Array.isArray(body.msg_elements)) {
    for (const item of body.msg_elements.slice(0, 32)) {
      const content = object(item)?.content;
      if (typeof content === "string") sources.push(content);
    }
  }
  const kinds = { 图片: "image", 视频: "video", 语音: "audio", 音频: "audio", 文件: "file" } as const;
  const parts: { type: "image" | "video" | "audio" | "file"; id: string }[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const source of sources) {
    bytes += Buffer.byteLength(source);
    if (bytes > 256 * 1024 || source.length > 64 * 1024) break;
    for (const line of source.split(/\r?\n/u)) {
      const match = /^\s*\[附件\d{1,3}\]\s+类型:(图片|视频|语音|音频|文件)\s+.*?\bURL:(https:\/\/\S+)\s*$/u.exec(line);
      if (!match) continue;
      const raw = match[2]!;
      if (raw.length > 8192 || /[\p{Cc}\p{Cf}]/u.test(raw)) continue;
      const url = URL.parse(raw);
      if (!url || url.protocol !== "https:" || url.hostname !== "multimedia.nt.qq.com.cn" ||
          url.port || url.username || url.password || url.hash || seen.has(url.href)) continue;
      seen.add(url.href);
      parts.push({ type: kinds[match[1] as keyof typeof kinds], id: url.href });
      if (parts.length === 64) return parts;
    }
  }
  return parts;
}
