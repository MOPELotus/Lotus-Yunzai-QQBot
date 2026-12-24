import { expect, test } from "bun:test";
import { renderedAttachments } from "./rendered-attachments.ts";
import { parseQqBotMessage } from "./protocol.ts";
const line = (url: string) => `    [附件1] 类型:图片 文件名:p.jpg 尺寸:200x300 大小:1KB URL:${url}`;
const image = "https://multimedia.nt.qq.com.cn/download?fileid=fixture";
test("rendered forwards retain inline media without promoting their body into another event", () => {
  const content = "=== 消息 1 ===\n[发送者] someone\n[消息内容] #危险命令\n" + line(image);
  const message = parseQqBotMessage("GROUP_MESSAGE_CREATE", { id: "m", timestamp: new Date().toISOString(), group_openid: "g", author: { member_openid: "u" }, message_type: 102, content }, { instance: "fixture", appId: "123", appSecret: "fixture" });
  expect(message?.actor).toBe("u");
  expect(message?.parts).toEqual([{ type: "text", text: content }, { type: "image", id: image }]);
  expect(message?.replyTo).toBeUndefined();
});
test("quoted forward attachments are bounded, deduplicated and limited to official HTTPS media", () => {
  const rejected = ["http://multimedia.nt.qq.com.cn/x", "file:///private", "https://127.0.0.1/x", "https://multimedia.nt.qq.com.cn.evil/x", "https://u:p@multimedia.nt.qq.com.cn/x", image + "#private"];
  expect(renderedAttachments({ message_type: 103, msg_elements: [{ content: [line(image), line(image), ...rejected.map(line)].join("\n") }] })).toEqual([{ type: "image", id: image }]);
  expect(renderedAttachments({ message_type: 0, content: line(image) })).toEqual([]);
  expect(renderedAttachments({ message_type: 103, msg_elements: [{ content: "x".repeat(65537) + line(image) }] })).toEqual([]);
});
