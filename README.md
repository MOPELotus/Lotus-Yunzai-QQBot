# Lotus-Yunzai QQ 官方 Bot 适配器

为 Lotus-Yunzai 提供 QQ 官方 Bot 外连适配。使用 Bun 和 TypeScript，聊天身份沿 QQ 开放平台原始字符串传递。

## 当前范围

- 账号开通 WebSocket 事件后，可使用 AppID 和 Secret 接入。群聊和单聊使用各自的 OpenID，频道和频道私信使用独立会话标识。
- 被动回复支持四种会话的文本，以及 QQ 群聊、QQ 单聊和文字子频道的 PNG/JPEG。发件回执返回平台消息 ID。
- 旧配置尾部 `:2` 标记 Webhook，等验签回调接入后再切换。按钮、撤回及其余媒体的能力分阶段接入。

在宿主中调用 `createQqBotGateway`，按账号实际权限选择 `groupAndPrivate`、`guild` 和 `guildDirect`。账号凭据放在宿主私有配置中。

本仓验证使用静态类型检查和合成事件，不连接真实账号。

```sh
bun install
bun run typecheck
bun test
```

[Tencent QQ Bot API](https://github.com/tencent-connect/bot-docs/tree/645787a45937e5d9c4f0f61afefdffde0f38696e/docs/develop/api-v2) · [Tencent QQ Bot Node.js SDK](https://github.com/tencent-connect/qqbot-nodejs/tree/429a0f1b798f3b0fcef3679e207dbc0469a1df2d/src/protocol)
