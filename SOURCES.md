# 来源与许可边界

本仓库以独立 Bun/TypeScript 实现接入 QQ 官方协议，以下资料用于核对接口与行为，不声称复制其源码，也不套用参考项目许可证。

| 来源 | 核对范围与固定点 |
| --- | --- |
| [Tencent QQ Bot API 文档](https://github.com/tencent-connect/bot-docs/tree/645787a45937e5d9c4f0f61afefdffde0f38696e/docs/develop/api-v2) | 公开事件、会话、消息、四场景撤回、Markdown/按钮及交互应答 API；固定 SHA `645787a45937e5d9c4f0f61afefdffde0f38696e`。 |
| [Tencent QQ Bot Node SDK](https://github.com/tencent-connect/qqbot-nodejs/tree/a5a8d1aa05fd26c9f05ce8cb4109a80e016ef39a/src/protocol) | 网关生命周期、媒体字节与分片上传、Markdown/按钮及回调协议格式；固定 SHA `a5a8d1aa05fd26c9f05ce8cb4109a80e016ef39a`。 |
| [TRSS QQBot 插件](https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin/tree/8aafca2d1db32d97271503b0c1d3265d99312f2e) | 仅参考已提供的功能范围，未复制实现；核对 SHA `8aafca2d1db32d97271503b0c1d3265d99312f2e`。 |
| [官方事件订阅与通知](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html) | 2026-12-10 核对 Webhook 地址验证、回执与网关地址示例；在线页面不视为固定源码版本。 |
| [官方安全和授权](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html) | 2026-12-10 核对 Ed25519 派生、原始请求体验签；测试仅使用官方公开示例向量。 |

开发依赖由 `package.json` 和 `bun.lock` 固定。未引入内部协议包或真实凭据。任何第三方依赖仍遵循各自许可证；本说明不授予参考项目、官方平台或第三方素材的额外使用权。

本轮新增实现核对官方文档的 `server-inter/message/send-receive/{send,rich-media,reset}.md`、`trans/msg-btn.md`、`type/markdown.md`、`post_messages.md` 及 `dms/post_dms_messages.md`。当前官方 SDK 的 `api/{media,media-chunked,messages,routes}.ts` 与旧富媒体文档在 `file_data`、文件类型 4 的开放说明上存在差异：本仓库实现 SDK 声明的调用机制，保留真实应用权限和业务开放状态待验证，不以 SDK 类型声明替代平台验收。

群聊 OpenID 提及核对同一固定版本的 `trans/text-chain.md`；单聊选图按钮核对 `trans/msg-btn.md` 的 `action.anchor`，跳转 scheme 仅按该页声明提供显式配置透传，不自行构造小程序地址。`type/video.md` 的支持表与 `post_messages.md` / 当前 SDK 的具体字段尚未形成频道视频上传合同，因此该项继续待核；频道音频、文件同样没有据此猜测新路由。

`sendMany` 为本项目按序组合普通发送的机制，并非官方原生合并转发 API。被动消息窗口和单触发五次额度核对 `send-receive/send.md`，频道每秒五条限制核对 `post_messages.md`；逐条回执、停止和取消由本仓库实现，未扩展为主动推送权限。
