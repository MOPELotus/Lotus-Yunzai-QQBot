# 来源与许可边界

本仓库以独立 Bun/TypeScript 实现接入 QQ 官方协议，以下资料用于核对接口与行为，不声称复制其源码，也不套用参考项目许可证。

| 来源 | 核对范围与固定点 |
| --- | --- |
| [Tencent QQ Bot API 文档](https://github.com/tencent-connect/bot-docs/tree/645787a45937e5d9c4f0f61afefdffde0f38696e/docs/develop/api-v2) | 公开事件、会话、消息 API；固定 SHA `645787a45937e5d9c4f0f61afefdffde0f38696e`。 |
| [Tencent QQ Bot Node SDK](https://github.com/tencent-connect/qqbot-nodejs/tree/429a0f1b798f3b0fcef3679e207dbc0469a1df2d/src/protocol) | 网关生命周期和协议格式；固定 SHA `429a0f1b798f3b0fcef3679e207dbc0469a1df2d`。 |
| [TRSS QQBot 插件](https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin/tree/8aafca2d1db32d97271503b0c1d3265d99312f2e) | 仅参考已提供的功能范围，未复制实现；核对 SHA `8aafca2d1db32d97271503b0c1d3265d99312f2e`。 |
| [官方事件订阅与通知](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html) | 2026-12-10 核对 Webhook 地址验证、回执与网关地址示例；在线页面不视为固定源码版本。 |
| [官方安全和授权](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html) | 2026-12-10 核对 Ed25519 派生、原始请求体验签；测试仅使用官方公开示例向量。 |

开发依赖由 `package.json` 和 `bun.lock` 固定。未引入内部协议包或真实凭据。任何第三方依赖仍遵循各自许可证；本说明不授予参考项目、官方平台或第三方素材的额外使用权。
