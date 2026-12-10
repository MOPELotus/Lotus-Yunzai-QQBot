# Lotus-Yunzai-QQBot

## 简介

Lotus-Yunzai · QQBot 协议适配器，基于 Bun 与 TypeScript 实现，提供面向 Tencent QQ Bot 的 WebSocket 网关适配层，默认分支为 `main`。

## 当前状态

当前仓库处于早期开发阶段，**尚未接入 Lotus-Yunzai 主仓运行链路，仅完成离线合成事件测试，未经真实账号联调**，请勿视为生产可用版本。

- **已实现范围**：
  - 基于 Bun / TypeScript 的 WebSocket 网关与 AppID + Secret 授权流程。
  - 群聊与单聊 OpenID，以及频道、频道私信原生字符串标识处理。
  - 被动回复支持文本消息，以及群聊、单聊、文字子频道的 PNG / JPEG 图片回复。
- **未接入范围**：
  - Webhook 模式、交互按钮、消息撤回及其他媒体类型均未接入。
  - 主仓接线与真实环境联调尚未完成。

## 开发验证

本地使用 Bun 执行离线验证与静态检查：

```bash
bun test
bun run typecheck
```

所有运行配置与鉴权凭据仅在本地保存和使用，仓库不附带也不提交任何真实配置或凭据。

## 来源与依赖

- 本仓库协议与接口定义仅参考以下官方公开资料：
  - Tencent QQ Bot API 文档：https://github.com/tencent-connect/bot-docs/tree/645787a45937e5d9c4f0f61afefdffde0f38696e/docs/develop/api-v2
  - Tencent QQ Bot Node SDK 协议定义：https://github.com/tencent-connect/qqbot-nodejs/tree/429a0f1b798f3b0fcef3679e207dbc0469a1df2d/src/protocol
- 上述仓库仅作为协议参考，本仓库不声称复制其源码，亦不套用其许可证。
