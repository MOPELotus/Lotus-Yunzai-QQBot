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

`link-card` 采用 2026-11-27 当前单聊/群聊 API 页的 `msg_type=8`、`MessageCard.type=tuwen` 及 `content` 字段，按该页约束验证标题、描述和 HTTPS 地址。较早消息类型概览没有列出该类型，具体实现以较新的发送接口合同为准。未将图文预览误标为音乐播放，未把它移植到没有相同字段合同的频道接口。

## 会话目录和管理合同

当前官网全部已读取的群/频道会话合同及 API 调用指南，按 URL、抓取时间、页面更新时间和 HTML SHA256 记录于 [contracts.json](contracts.json)，无账号数据。采用实际 app bundle 路由清单中的当前入口，未从返回字段推测未公开的写入路径。

群目录采用 [获取群成员列表](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html)，2026-09-03 更新，明确每页最多 30、`next_cursor` 及白名单错误 11253。频道目录采用 [获取频道成员列表](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/channel/role/member/get_members.html)，私域限制、`after` / `limit` 和读至空页规则均按其具体描述；不将频道整体成员推定为文字子频道访问名单。

管理接口采用对应当前官网群管理 autogen 页面、频道成员/禁言/身份组/精华及频道公告页面。仅提供参数固定的 typed 操作，调用者另需验证操作者身份、平台权限和敏感确认；未把本机开关视为真实平台授权。旧子频道公告 API 已声明废弃，因此使用频道级公告合同。应用级入群策略的跨群异步执行不从单个群会话开放。具体当前合同和未采用范围均可从机器清单核对。

[API 调用指南](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html) 当前规定统一 REST 地址 `https://api.bot.qq.com`，本实现改用该地址并保留官方旧/新 WebSocket 地址校验，沙箱仍使用其独立地址。业务错误同时读取 `err_code` / 旧 `code`，异步或未知写入不伪装成确认成功，也不自动重放。

当前子频道读取/改名另采用实际路由清单中的 `channels_channel_id.get.html` / `channels_channel_id.patch.html`，2026-07-22 更新；只修改原会话绑定的子频道，校验返回的 `guild_id`、子频道 ID 及名称。`users_me.get.html` 提供真实 Bot 用户标识，供宿主再查询其频道角色；不将 AppID 或 union 账号字段猜为 Bot 用户 ID。没有将整个频道服务器改名与子频道改名混为一项。

部分新 GET 列表文档将分页字段标作“请求体”但未给出具体 query 示例；本实现按标准 GET query 编码，不发送 fetch 不允许的 GET body。此处仅完成合同和模拟验证，未把参数位置歧义描述为已在真实应用确认。

持久目标的成员复核复用当前 `group.member` / `guild.member` 只读合同，以已签名的会话定位资源，不从历史消息虚构新触发。范围签名和平台真实成员角色分别校验，绝不将通知目标 nonce 复用于管理写入；重启、目标篡改、跨域、未知角色及写入对象误传均由离线测试覆盖。

事件通知按当前官网 `autogen/event/` 的群成员、入群申请、机器人加入/移除、好友与接收开关事件，以及频道服务器/子频道生命周期和 `server-inter/channel/role/guild_member.html` 合同实现。真实页面抓取时间与 SHA-256 已纳入 `contracts.json`。群成员事件使用 `GROUP_MEMBER_EVENT (1<<24)`，频道成员使用 `GUILD_MEMBERS (1<<1)`，其余按具体类别开启；不将成员事件自动用作被动回复触发。申请中的 `auto_approved.strategy_id` 表示已自动批准，不能重新当作待审；没有操作者字段的退群事件不猜测踢人。

全体提及采用当前[频道消息格式](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/channel/message/format.html) 明确的出站 `@everyone` 合同。[群消息模型](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html) 的 `<@all>` 描述入站替换；未将这一描述推定为群出站合同。当前未接反应事件（没有对应既有宿主业务），消息删除事件的当前独立负载合同仍待核；不据仅有事件名称猜字段。

头像字段采用当前 `GROUP_AT_MESSAGE_CREATE`、`GROUP_MESSAGE_CREATE`、`C2C_MESSAGE_CREATE` 的 Author 及频道 User 模型；只保留真实 `avatar`，不把群成员查询缺少的头像补成虚构字段。引用消息 GET 参考官方 [Node SDK 获取指定消息](https://bot.q.qq.com/wiki/develop/nodesdk/message/get_message_of_id.html) 与 [Go SDK 获取指定消息](https://bot.q.qq.com/wiki/develop/gosdk/api/message/get_message.html) 的子频道/消息参数合同，固定 `/channels/{channel_id}/messages/{message_id}`，仅用于当前原生引用。相关公开资源哈希和抓取时间见机器清单；返回包可为 Message 本体或文档所列 `message` 包装，二者均校验实际范围，不把 SDK 包装当作跨会话读取许可。

内部 `onLifecycle` 复用上述已证实的原生事件，不新增事件合同、订阅位或被动发送资格。它与用户通知开关分离，供宿主持久保存真实退群/拒收状态；离线验证覆盖通知类别关闭时的签名 Webhook 状态投递，以及宿主重载持久撤销记录后拒绝旧目标。该测试不把适配器内存状态称为已跨进程持久化。

定时全员禁言授权复用上述当前频道自身用户、成员角色与 `PATCH /guilds/{guild_id}/mute` 合同，仅新增本地独立签名机制，不扩大官方 API 范围。`86400` / `0` 分别映射明确的 `mute_seconds`；角色 `5` 仅属子频道权限，不能作为全频道管理权限。离线模拟覆盖正常重启读取、双方角色失效、配置关闭、目标/权限版本篡改、只读签名误用、取消和未知写入不自动重放；没有真实账号写入验收。

频道发现采用当前真实导航的 [GET /users/@me/guilds](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/users_me_guilds.get.html) 和 [GET /guilds/{guild_id}/channels](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/guilds_guild_id_channels.get.html) 合同。前者支持 `before` / `after` / `limit<=100`，实现固定向后分页读到空页，不把短页猜成完整；响应支持文档的数组和 `guilds` 包装，输出只保留 ID、名称。后者的 `permissions` 是令牌用户（Bot）视角，不据此授权消息操作者。个人权限读取采用 [GET 子频道用户权限](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/channel/role-group/channel_permissions/get_channel_permissions.html) 和其权限模型，保留真实位集与机器人管理员限制。上述资源时间和哈希见 `contracts.json`。

用户资料回退采用当前官网真实导航的 [GET /v2/users/{user_openid}/info](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_info.get.html)，更新于 2026-11-16，合同频率为 10 QPS，`40184001` 明确为无好友关系。`contracts.json` 保存本轮抓取时间及 SHA-256。仅投影实际 `username` / `avatar`，不传播跨应用 union 字段、不把 `allow_proactive_msg` 当作用户在本机明确订阅的替代。未把群成员或频道身份猜为此接口的 C2C 标识。

投票/验证的后台策略只复用已经核实的 `group.bot-state`、`group.member`、`group.mute-members`、`group.remove-members` 及对应频道自身、成员、单成员禁言/移出合同。群侧使用真实 `member_role`，频道侧区分角色 `2` / `4` 与受保护的子频道角色 `5`。31 天策略、5 分钟目标授权和独立 HMAC 域属于本机安全机制，不声称是平台授权有效期；未从限制查询接口推导不存在的全群写入。测试通过真实签名模拟消息发行策略，再以未来主体的本地到期事件派生单次授权，覆盖重启、角色变化、目标保护、篡改、过期与未知结果不重放，不执行真实管理操作。

白名单解除复用 `GET /restrict_chat_setting` 的真实成员限制项及 `POST` 的 `op: del`；黑名单申请拒绝复用当前 `join_request_list` 和 `approval_join_request/{member_openid}` 的真实申请 ID。列表合同没有处理状态字段，代码只证明当前列表精确匹配，并排除已自动批准标记；不以推测补出“待审”状态。Bot/成员/限制/申请 GET 的具体当前页面均规定 30 QPM，新增按 API 类别的本机保守限流；源码和合同哈希沿用机器清单中的真实页面。此处没有新增全群限制写入或跨频道入群审批能力。

`readTargetScope` 和 `listMembersFromTarget` 仅为上述已采用 GET 合同增加严格签名的持久会话定位，不增加官方端点、消息触发或跨域身份推断。子频道权限结果仍由真实提供方位集证明；普通 QQ 群也只可读取已明确登记目标的群目录，没有据此虚构全部已加入群枚举。离线测试覆盖重启、目标篡改、配置关闭、跨域、取消、写入误传以及分页拒绝后保留真实成员前缀。

管理员撤回采用当前官方 [群消息撤回](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages_message_id.delete.html)（2026-11-27 更新）明确的 Bot 管理员可撤普通成员、两分钟及真实事件 `d.id` 合同，及[子频道撤回](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/channel/message/recall.html)（2026-07-21 更新）明确的私域 Bot/管理员范围。当前资源 SHA-256 与时间见 `contracts.json`。这一证据只证明接口合同，未把配置中的 private 当作平台实际授予了权限；公域频道不适用。接线单独验证已观察消息、原生角色及策略签名，保留普通自己回执撤回边界，未知 DELETE 结果不重放。


TRSS QQBot 常用消息策略对照固定于 [8aafca2d1db32d97271503b0c1d3265d99312f2e](https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin/tree/8aafca2d1db32d97271503b0c1d3265d99312f2e)。本次独立实现自动 Markdown 配置、节点展开、频道媒体公共链接回退、已缓存按钮回调进入普通消息入口及频道成员创建私信；复用宿主注入的发布与转换设施，没有复制 TRSS 源码、引入其 SDK 或分发第三方工具。该参考仓本轮未发现 LICENSE 文件或 package.json 许可声明，不据此推定可自由复制。部分行为刻意保留本仓边界：默认普通消息、自动回调显式启用且不信任未知按钮、raw 仅接受本仓类型封装、结果未知不自动重放、平台权限不由配置替代。音频/图片/二维码转换仅验证注入调用与返回合同，未在子仓进行真实图形或账号验收。


## 2026-12-20

本改动参考 tencent-connect/qqbot-nodejs（固定来源 SHA 5763781b09a1b85fd688d6e7cb9ec5d6fcaadae5，前一版本为 a5a8d1aa05fd26c9f05ce8cb4109a80e016ef39a）中 src/protocol/api/token.ts 的默认地址变更，将默认 token 域名由 bots.qq.com 调整为 api.bot.qq.com 并保持路径 /app/getAppAccessToken 不变。当前项目 REST 业务 API 已使用 api.bot.qq.com，此处仅同步默认 token URL 到同域名，保留原有的新旧网关校验、沙箱规则以及缓存刷新逻辑；属于独立实现，仅采纳该默认地址变更，未复制官方 SDK 整体实现，亦未进行真实账号登录或部署。

仅参考 LuckyLilliaDev/LuckyLilliaBot（`96d628c2f5eb058971438793df9f8f22617ebcf7`）中 `decode.ts` 的消息格式与相关测试，以 TypeScript 独立实现 QQ 官方入站消息中平台渲染的转发正文与 `msg_elements` 附件标记解析（`message_type` 为 `102` 或 `103`），未复制源代码，未将参考仓库的许可证用于本仓库。
