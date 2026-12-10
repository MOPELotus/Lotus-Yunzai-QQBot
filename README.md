# Lotus-Yunzai-QQBot

Lotus-Yunzai · QQBot 协议适配器。使用 Bun 与 TypeScript 接入 QQ 开放平台的群聊、单聊、频道和频道私信。

## 当前状态

已提供宿主接线接口，通过离线模拟验证；**未经真实账号登录、官方回调或生产环境联调**。宿主安装及配置入口由 Lotus-Yunzai 主仓维护。模拟成功不代表应用已取得 QQ 官方平台的相应权限。

- 接收：WebSocket 网关或 Webhook，保留 AppID、OpenID、频道及消息的字符串标识，按实例隔离。
- 鉴权与生命周期：AppID + AppSecret 换取访问令牌、令牌缓存、WebSocket 心跳及会话恢复、取消和退出；明确的鉴权拒绝可刷新令牌，不重发结果未知的消息。
- Webhook：核对 `X-Bot-Appid`，以 Ed25519 验证时间戳和原始请求体，限制时间偏差为五分钟、请求体为 512KB；提供回调地址验证与事件回执。
- 回复：文字；群聊、单聊及文字子频道的 PNG/JPEG 图片。仅允许回复本实例已观察到、仍在有效期限内的消息。
- 未支持的输出：频道私信图片、音频、视频、文件、按钮及消息撤回。不能把这些格式的 `unsupported` 回执当作发送成功。

## 接线接口

```ts
import { parseQqBotConfig, createQqBotGateway } from "./index.ts";

const gateway = createQqBotGateway(parseQqBotConfig(localAccountConfig));
const running = gateway.start(receiveMessage, abortController.signal);
// 在收到消息后，使用原始 scope、conversation 和触发消息 ID 构建 replyTo 路由。
const receipt = await gateway.send(route, outgoingParts, abortController.signal);
// Webhook 模式：将对应实例回调路径的原始 Request 直接传入。
const response = await gateway.handleWebhook(request);
// 退出：abortController.abort(); await running;
```

配置字段：`instance`、`appId`、`appSecret` 为必填；`transport` 为 `ws`（默认）或 `webhook`；可选 `sandbox`、`groupAndPrivate`、`guild`（`public` / `private` / `off`）和 `guildDirect`。WebSocket 与 Webhook 应按官方平台为应用开放的接入方式选择；Webhook 的公网 HTTPS 地址、反向代理和实例路径由宿主管理。

Webhook 必须保留原始请求体，不能先解析再重新序列化。无签名的地址验证只接受有界的字母、数字、下划线及连字符 token；普通事件必须有有效签名。实际回调仍需官方平台验证。

`createQqBotGateway` 可选依赖参数支持注入 `request`、`connectWebSocket` 和 `onReceiveError`，供离线验证与宿主诊断使用。诊断不应记录凭据或完整事件内容。

## 开发验证

```bash
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun test
```

当前模拟覆盖 REST 鉴权、WebSocket 握手与消息回执、四种会话的 Webhook 路由、图片上传、签名与挑战应答、篡改/过期/跨应用拒绝、鉴权失败恢复、致命网关拒绝和退出。所有测试使用合成配置与替代网络接口，不访问真实账号。

运行配置、AppSecret、访问令牌及用户数据仅在本地保存，不提交到仓库。

## 来源与依赖

协议参考、固定版本及许可边界见 [SOURCES.md](SOURCES.md)。本仓库不包含参考项目的账号配置或凭据。
