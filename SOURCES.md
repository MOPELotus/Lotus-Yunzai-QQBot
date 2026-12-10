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

## 当前官网优先核对

2026-12-10 发现文档已迁移至新路径。GitHub 文档主线仍停在 2025-04-21，旧路径重定向至起步页，因此其旧能力关闭说明不能替代当前官网。

- [消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)，页面更新 2026-11-17，核对四场景、主动/互动召回、被动窗口与次数、频控及撤回期限；抓取 HTML SHA256 `82bef36edcea8e06d9b3c998b146587bcdfbac7fcf85f9ebd6a7366509bf05c5`。
- [发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)，页面更新 2026-11-27，核对 `msg_id/event_id/is_wakeup` 及错误码；HTML SHA256 `68c38d83105525a99cd0f1e259db5b9026746eb4455edf7e4fae63e25287827d`。
- [发送群消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)，页面更新 2026-11-27，核对群聊窗口、次数、参数及主动权限/频控错误码；HTML SHA256 `8d228056e1f7eb9c225bce6c25e41323a1eecf56c8709965ceec3e7a02426984`。

当前限制为单聊 60 分钟/四次，群聊 60 分钟/默认五次，频道被动回复五分钟，四场景撤回两分钟。群聊另有条件满足时五十次的能力，本实现未据未验证身份条件自动放宽。当前官网还列出主动消息与单聊互动召回合同，具体权限须由账号实际响应确认；不再使用旧文档中的关闭公告断言所有场景都无法主动发送。

显式主动投递按上述当前官网合同实现，省略 `msg_id` / `event_id`，不依赖 SDK 任意 JSON 透传来推定能力。场景默认关闭，目标仅由有效已观察会话的显式订阅流程登记，以本地 HMAC 绑定范围并由宿主持久保存；这属于本项目的授权机制，不是官方新增授权接口。平台权限、频率和拒收仍按官方响应处理，未做真实账号验收。

- [互动事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/interaction_create.html)，页面更新 2026-11-27，2026-12-10 抓取 HTML SHA256 `e64335d3a842f900db6fcc7072627d7888e1d5e3d8c3b58c407bd47e1a981ba9`。
- [互动事件响应](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/interactions_interaction_id.put.html)，页面更新 2026-08-12，2026-12-10 抓取 HTML SHA256 `31347010dc554db82c6c3094fee613144a04fdb6616230d985f1914f4b318bbc`。应答使用无前缀的 `d.id`，同一 ID 只应答一次。
- 上述页面路径来自实际引用的 [官网应用资源 v1.54.0](https://qq-ai.cdn-go.cn/web/bot-docs/-/v1.54.0/assets/js/app.efc4e180.js)，资源 SHA256 `ee8218517aa025b8dc512701d397b37e9f48dceb638fadb0a999ed9fe564ba84`。当前官方 SDK 固定 SHA `a5a8d1aa05fd26c9f05ce8cb4109a80e016ef39a` 的 `QQBot.ts` 与 `protocol/gateway/event-dispatcher.ts` 明确规定被动回复优先使用外层事件 ID，缺少时按 `INTERACTION_CREATE:{d.id}` 规则得到；本实现保留应答 ID 与回复事件 ID 的区别，并同时验证 WebSocket / Webhook 路径。

- [富媒体消息概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html)，页面更新 2026-07-21，2026-12-10 抓取 HTML SHA256 `86a870c7f82af9beb10db92010f6ba4d2839961d994ad62f1e82707efec03c8d`，已明确声明文件类型 4、分片准备/PUT/确认/合并，以及 GIF/WebP/BMP、Ogg 等格式。此前仅有 SDK 声明与旧文档冲突的证据已被当前官网补足；具体账号/客户端验收仍未进行。
- 按钮样式 3/4、回调分组和确认弹窗采用前述 2026-11-27 单聊/群聊具体 API 页的 `RenderData`、`Button.group_id` 和 `Action.modal` 结构；旧 [消息按钮说明](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/trans/msg-btn.html) 仍保留旧样式枚举，冲突处以较新具体接口定义为准。后者 HTML SHA256 `24f680a64c08260ca3c622608a8a1d71198e7e1bc0d42e672e1d0a88e2c9eecf`，未将字段模拟通过解释为 QQ 客户端显示验收。
