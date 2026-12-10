# Lotus-Yunzai-QQBot

Lotus-Yunzai · QQBot 协议适配器。使用 Bun 与 TypeScript 接入 QQ 开放平台的群聊、单聊、频道和频道私信。

## 当前状态

已提供宿主接线接口，通过离线模拟验证；**未经真实账号登录、官方回调或生产环境联调**。宿主安装及配置入口由 Lotus-Yunzai 主仓维护。模拟成功不代表应用已取得 QQ 官方平台的相应权限。

- 接收：WebSocket 网关或 Webhook，保留 AppID、OpenID、频道及消息的字符串标识，按实例隔离。
- 鉴权与生命周期：AppID + AppSecret 换取访问令牌、令牌缓存、WebSocket 心跳及会话恢复、取消和退出；明确的鉴权拒绝可刷新令牌，不重发结果未知的消息。
- Webhook：核对 `X-Bot-Appid`，以 Ed25519 验证时间戳和原始请求体，限制时间偏差为五分钟、请求体为 512KB；提供回调地址验证与事件回执。
- 回复：四种会话的文字、图片、Markdown 和模板或自定义按钮；群聊及单聊还提供音频、MP4 视频和文件的二进制上传机制。被动回复仅使用本实例已观察到且未过期的消息；单聊每条触发消息最多四次回复，群聊默认最多五次，两者有效期均为 60 分钟。
- 群聊提及保留成员 OpenID，按官方内嵌标签发送并转义属性。指令按钮可设置 `anchor: 1` 唤起选图器，仅允许单聊，需手机 QQ 8983 及以上；该字段按官方规则优先于 `enter`，未经客户端实测。
- 单聊和群聊还提供 `link-card` 图文预览：标题 1～50 字、描述 1～200 字，跳转与封面均为最多 1024 字符的 HTTPS URL，由 QQ 平台处理预览，本地不抓取。这是图文卡片，不包含音乐播放字段；频道及频道私信尚无相同卡片合同。
- 图片字节封装提供 PNG/JPEG/GIF/WebP/BMP，音频另识别 Ogg；默认核对字节头并传递原始内容；宿主可注入音频转换及超限图片压缩，不在适配器内读取路径或启动转换工具。具体格式在各会话的显示和编码兼容仍需真实应用验收。
- 按钮格式支持当前官网列出的样式 0/1/3/4、回调按钮 `groupId` 及 `action.confirmation` 二次确认弹窗；弹窗正文最多 40 字且无 URL，确认/取消文字最多四字，按钮标签最多十字。分组由平台控制显示，业务权限和幂等仍由宿主处理。
- 媒体上传仅接收宿主传入的字节，不读取任意路径或远程 URL。单条回复最多一个媒体；本地限制为 64MiB，超过 5MiB 使用准备、分片上传及完成接口；这些数值是本实现的限制。分片存储请求不携带 Bot 访问令牌。
- 批量：`sendMany` 顺序发送多条普通消息，不冒充平台原生合并转发。先检查全部格式，每批最多 100 条、媒体合计 64MiB；频道批量间隔 250ms。群聊/单聊与普通发送共用每条触发消息的被动回复额度（群聊五次、单聊四次），超额明确返回部分完成及剩余数量。
- 普通消息撤回：四种会话均接入 DELETE 接口，仅接受本实例缓存的成功发送回执；四种会话均限两分钟内；实际仍由官方权限及接口结果决定。结果未知时不自动重发。
- 按钮回调：显式启用 `interactions` 后，将本实例已发送的自定义按钮事件交给 `onInteraction`，保留账号、会话和操作人标识；指定用户权限在本地核对，管理员与身份组权限交由宿主继续判断。默认不把按钮数据执行为命令；显式开启 `callbackCommands` 后，仅将本实例已发送、未过期、同会话且通过 all/users 权限检查的回调送入普通消息入口，仍拒绝未知、跨会话和重复事件。admin/roles 回调继续交给可信处理器授权。回调处理限制两秒，宿主应遵守取消信号。处理器第三参数 `reply(parts)` 绑定本次真实交互上下文，仅在处理器执行期间可用；单聊/群聊使用官方 `event_id` 回复，返回后保留该函数也不能继续发送。
- 频道和频道私信的音频、视频、文件可通过注入 `publishFile` 转成公共 HTTPS 下载链接；这是链接回退，不是平台二进制媒体上传。`node.messages` 和受限 `raw.parts` 可嵌套展开，批量多媒体拆成真实逐条消息；不伪造原生合并转发。频道表情、Ark 和 Embed 仅映射受限字段，不允许覆盖路由、消息 ID 或鉴权。按钮跳转默认仅接受无凭据的 HTTP/HTTPS URL；管理员可通过 `allowedButtonSchemes` 显式允许其他客户端 scheme，适配器只透传且不打开链接，不构造或猜测小程序地址，禁止 `javascript`、`data`、`file` 等 scheme。

### 官方权限与待验证范围

Markdown、按钮以及具体媒体类型仍受应用权限约束。当前官网已明确列出类型 4 文件和分片上传合同，旧 GitHub 文档的未开放说明不再用于排除能力；本仓库已实现并模拟相应流程，但**未验证具体应用的文件上传、分片上传、客户端按钮显示及各音频编码**。频道私信图片使用官方“参数同频道”的 multipart 接口，亦尚未进行真实账号验收。媒体编码兼容与权限错误以官方实际响应为准；不静默转成成功。

平台模板按钮的定义不在本地，因此其未知回调不执行。需要响应自定义回调时，宿主可提供可信处理器，或显式启用已缓存按钮的 `callbackCommands`；模板配置、管理员/身份组授权及真实回调投递须由获批应用验收。未配置的单聊快捷菜单回调明确应答无权限；重复推送的同一互动 ID 不重复应答。


### TRSS 常用消息兼容

默认保留普通消息模式。`markdown: {mode: "raw"}` 将普通文字、图片与按钮组合为 Markdown；`mode: "inline"` 将 URL 按钮转为行内链接；`mode: "template", templateId: "已审批模板", textKey: "text"` 将内容写入配置的模板参数，模板需包含该变量。`mode: "legacy"` 保留普通上传，显式 Markdown 不受自动模式改写。模板及按钮仍需官方权限；音视频沿用普通媒体流程，避免与 Markdown 混发。

`createQqBotGateway(config, helpers)` 可注入：

- `publishFile({type,bytes,name}, signal)`：返回公共 HTTPS URL，或 `{url,width?,height?}`，用于 Markdown 图片及频道媒体链接。
- `transformAudio(bytes, signal)` 与 `compressImage(bytes, maxBytes, signal)`：由宿主复用转换设施；配置 `imageMaxBytes` 才启用超限图片压缩。
- `qrCode(url, signal)`：配置 `urlToQr: true` 时将普通文本中的 HTTPS 链接转为二维码图片；多张图片用 `sendMany`。

`openGuildDirect(route, memberId, signal)` 从本实例刚收到的频道消息创建成员私信会话并返回签名目标，再经 `sendProactive` 发送；需启用 `guildDirect` 及 `proactive: ["dm"]`，实际权限由平台决定。自动回调回复使用真实交互 `event_id`，仍共用该次触发的发送限额。

新增兼容均以注入模拟工具验证，没有运行真实账号登录、创建私信或图形转换验收。

## 接线接口

```ts
import { parseQqBotConfig, createQqBotGateway } from "./index.ts";

const gateway = createQqBotGateway(parseQqBotConfig(localAccountConfig));
const running = gateway.start(receiveMessage, abortController.signal);
// 在收到消息后，使用原始 scope、conversation 和触发消息 ID 构建 replyTo 路由。
const receipt = await gateway.send(route, outgoingParts, abortController.signal);
// 只能撤回本实例接受的发送回执，保持原始会话路由。
if (receipt.status === "accepted") await gateway.recall(route, receipt.messageId, abortController.signal);
// 批量按顺序发送，保留每条实际回执，不生成合并消息 ID。
const batch = await gateway.sendMany(route, outgoingMessages, abortController.signal);
// 只有 batch.status === "complete" 才表示本批全部成功。
// Webhook 模式：将对应实例回调路径的原始 Request 直接传入。
const response = await gateway.handleWebhook(request);
// 退出：abortController.abort(); await running;
```

配置字段：`instance`、`appId`、`appSecret` 为必填；`transport` 为 `ws`（默认）或 `webhook`；可选 `sandbox`、`groupAndPrivate`、`guild`（`public` / `private` / `off`）、`guildDirect`、`interactions`（默认关闭）、`allowedButtonSchemes` 和 `proactive`（均默认空数组），另可选 `members`、`guildDiscovery`、`userInfo`、`moderationRecall`（均默认关闭）、`noticeGroups` 与 `scopeOperations`（均默认空数组）。WebSocket 与 Webhook 应按官方平台为应用开放的接入方式选择；Webhook 的公网 HTTPS 地址、反向代理和实例路径由宿主管理。

Webhook 必须保留原始请求体，不能先解析再重新序列化。无签名的地址验证只接受有界的字母、数字、下划线及连字符 token；普通事件必须有有效签名。实际回调仍需官方平台验证。

`createQqBotGateway` 可选依赖参数支持注入 `request`、`connectWebSocket`、`onReceiveError`、`onInteraction`、`onNotice` 和内部状态专用 `onLifecycle`，供离线验证与宿主诊断使用。诊断不应记录凭据或完整事件内容。

`sendMany` 返回 `{ status, receipts, completed, remaining }`。`receipts` 按顺序保留各条实际回执，`completed` 仅统计已确认成功；`remaining` 仅表示未尝试项，不含最终失败或结果未知的那一次尝试。`status` 为 `complete`、`partial`、`rejected`、`unsupported` 或 `unknown`；遇到非成功回执立即停止，不重发未知结果。宿主应分别展示已完成和未完成项，继续发送需要新的有效用户触发，不能在原触发额度耗尽后静默推送。

## 成员目录与受控会话操作

`members: true` 启用 `gateway.listMembers(route, signal)`，默认关闭。必须从本实例已观察且仍有效的原消息路由发起；不接受拼造其他群或频道的标识。群列表按 `next_cursor` 分页，接口属平台白名单内邀能力；频道列表只向有相应私域权限的应用开放，按 `after` 分页并持续读至空页，不能把短页当作结束。频道私信只可使用已观察到的 `src_guild_id`，不能用私信会话 ID 冒充源频道。

目录保留字符串成员 ID，不把 OpenID、统一标识或频道用户 ID 转成 QQ 号，也不据统一标识自动关联档案。`membership` 明示群或整个频道域；全频道成员列表不等同某文字子频道的实际访问名单。每次最多 100 页、10000 名成员，遇限额、循环分页或失败保留已证实前缀并返回 `partial`，只有 `complete` 可视为本次完整读取。群成员请求在本实例内限制每分钟最多 60 次；平台仍可能施加额外频控。

`scopeOperations` 为明确启用的操作名称数组，默认空。例如只读可选择 `group.info`、`group.bot-state`、`group.member`。`gateway.scopeOperation(route, operation, signal)` 同样绑定原消息范围，仅转到已有固定合同，不提供任意 HTTP 代理。

已提供群基本信息、机器人状态、成员信息、禁言状态/成员禁言、申请列表/审批、黑名单查询/增删及成员移除；频道提供真实 Bot 自信息、资料、当前子频道资料及改名、子频道列表、成员/身份组读取、成员/全体/批量禁言、移除成员、身份组指派、精华和消息公告。批量结果保留实际成功子集；删除历史、拉黑、清空精华/公告须有明确参数，不默认附带。设置角色 5 绑定当前子频道，不当作全频道管理员。

操作白名单仅是管理员在本机选择的能力，不代替请求用户授权。宿主必须核对真实来源用户、当前成员角色、敏感操作确认及业务权限；不得把收到任意群消息视为允许管理该群。平台白名单、管理员权限及错误码按真实响应处理，写入失败或结果未知不自动重放。QQ 群改名、全体禁言未据只有查询字段的合同编造 setter；当前子频道改名采用独立的真实 PATCH 合同，不冒充整个频道服务器改名。应用级自动审批策略也不会从一个群的指令自动升级为全应用操作。

## 显式订阅后的主动投递

当前官网已提供四种会话的主动消息合同。配置 `proactive: ["c2c", "group"]` 等明确选择场景；默认关闭，不因被动回复失败自动改为主动发送。开关仅是本地许可，真实应用仍需拥有官方主动消息权限，用户也可在 QQ 客户端拒收。

宿主应在用户显式订阅时，用该条有效入站消息的原始路由调用 `gateway.createProactiveTarget(route)`。没有观察到、过期或跨应用/实例的路由不能登记。返回的 `{scope, conversation, token}` 绑定精确范围，可在宿主私有订阅记录中持久化，重启后交给 `gateway.sendProactive(target, parts, signal)`；不能将 token 放入日志、帮助消息或 Git。取消订阅后宿主应停止使用并删除对应目标；切换应用密钥会使已有签名失效。

持久订阅可在重启后调用 `gateway.readMemberFromTarget(target, memberId, signal)` 复核操作者当前身份：验证既有目标签名、范围、主动投递开关及相应 `group.member` / `guild.member` 只读开关后，仅读取该域的单个真实成员。该方法不接受管理操作，不恢复旧消息路由，也不把目标签名当作成员仍为管理员的证明。宿主必须据每次返回的实际角色判定；权限不明或读取失败不能视为通过。

主动投递不填充伪造的 `msg_id`、`event_id` 或合并消息 ID，成功时保留官方实际回执。失败可附 `failure: {stage, reason, httpStatus?, code?}`，区分授权、鉴权、上传、发送、限频、待审核及网络结果未知；结果未知不自动重发。`is_wakeup` 为另一种单聊互动召回合同，本实现不把它当权限失败后的自动兜底。

当前官网列出的普通主动消息限制为：单聊及群聊每个关系每日最多 1000 条，单关系每分钟 20 条；未认证应用还受 Bot 每分钟 30 条限制。频道沿用默认每日每子频道 20 条、最多两个子频道，频道私信每日每用户两条、全 Bot 200 条。额度、拒收及权限以平台响应为准，本地签名不绕过任何限额。频道发送合同还注明 WebSocket 在线条件，Webhook 模式下的真实可用性仍待获批应用验收。

## 开发验证

```bash
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun test
```

当前模拟覆盖 REST 鉴权、WebSocket 握手与消息回执、四种会话的 Webhook 路由、图片与音视频/文件上传、分片存储边界、Markdown/按钮权限格式、四种会话的撤回和按钮回调隔离、签名与挑战应答、篡改/过期/跨应用拒绝、鉴权失败恢复、致命网关拒绝和退出。所有测试使用合成配置与替代网络接口，不访问真实账号。

运行配置、AppSecret、访问令牌及用户数据仅在本地保存，不提交到仓库。

## 来源与依赖

协议参考、固定版本及许可边界见 [SOURCES.md](SOURCES.md)。本仓库不包含参考项目的账号配置或凭据。当前官网路由核对时间、更新时间和资源哈希另见 [contracts.json](contracts.json)。

频道视频的官方支持表写为支持，但当前公开发送参数和官方 SDK 尚未给出可验证的上传合同；频道及频道私信的音频、文件也仍缺可接入合同。本实现将这些项保留待核，不将“未实现”或单张支持表当作接口可用性结论。

被动回复与撤回限制按当前官网消息收发概述（2026-11-17 更新）核对；GitHub 文档仓仍停在 2025 年，旧页面路径会重定向，不能作为当前能力边界。群聊文档另列开发者为该群群主/管理员时可回复 50 次；本适配器未验证该条件，维持默认五次上限。

交互回调中 `event.eventId` 保留 `d.id`，用于 `/interactions/{interaction_id}` 应答；`event.replyEventId` 用于被动回复，优先使用真实外层数据包 `id`，缺失时按固定官方 SDK 合同由真实互动 ID 加 `INTERACTION_CREATE:` 前缀得到。两者不混用，也不拿按钮消息 ID 充当用户消息 ID。频道/频道私信的交互应答保留，但暂不据未明确的合同提供该事件回复方式。

事件通知通过 `noticeGroups` 显式订阅，默认关闭；可选类别为 `group-members`、`group-lifecycle`、`c2c-lifecycle`、`guild-lifecycle`、`guild-members`。`onNotice(notice, signal)` 仅提供经过字段筛选的原生事件，不带自动回复能力。入群申请保留真实申请标识、验证信息及已被策略批准的状态；退群不猜测为踢出，频道成员更新时间不冒充入群时间或事件发生时间，整个频道服务器事件不虚构子频道。

移除机器人、删除会话和拒收事件会撤销当前进程中的旧消息回复、按钮及主动发送能力；接收恢复事件只解除平台接收门控，不建立订阅。宿主必须将真实移除/退订状态持久化，不能在重启后仅凭旧目标签名恢复通知。事件外层真实 `id` 用于去重；缺少事件 ID 时不会生成假的提供方 ID。频道成员事件若同时缺少真实事件时间，宿主需只更新状态而不据此重复发通知。事件回调类别关闭时，已收到的移除/拒收事件仍用于阻断旧能力。

频道的显式全体提及按官方格式发送 `@everyone`，仍由平台验证权限；普通文本中的该串会被中和。QQ群的入站 `<@all>` 仅是接收格式证据，尚无对应出站格式证据，因此全体提及返回不支持，不把 `all` 当作用户 OpenID。普通群文本中的标签会转义，只有显式提及片段可以构造原生标签。

消息的 `actorProfile` 只保留提供方实际返回的头像、用户名和 Bot 标志。头像地址仅接受无凭据的 HTTPS；此适配器不会为头像下载远程资源，宿主仍需检查目标 CDN、DNS、大小及图片格式。不会从 OpenID 或数字账号推算头像。

`readMessage(route, messageId, signal)` 只读取当前已观察消息实际引用的那条消息，要求相同应用、会话和真实引用 ID。若没有同会话缓存，仅频道文字子频道可按公开 GET 合同读取，返回 ID、频道服务器和子频道均须精确一致；允许读取 Bot 作者的被引用消息，普通入站监听仍忽略 Bot。没有据此开放任意历史查询，也没有为 QQ 群、C2C 或频道私信猜测查询端点。

`onLifecycle(notice, signal)` 是独立的内部状态回调：已收到的移除、拒收、恢复、成员退出及频道成员角色更新会进入该回调，即使对应 `noticeGroups` 通知类别关闭。它不会增加事件订阅位，也不授权向用户发消息；宿主用它持久化范围撤销和解绑。正常 `onNotice` 仍受通知类别开关限制，两条回调应使用独立的状态/通知去重空间，避免状态更新吞掉用户已开启的通知。目标签名本身不携带撤销历史，因此重启后的宿主须先查持久撤销状态，再调用主动发送。

频道定时全员禁言使用独立的 `QqBotGuildMuteGrant`：`issueGuildMuteGrant(route, {seconds, authority}, signal)` 仅接受当前已观察的频道命令，`executeGuildMuteGrant(grant, {seconds, authority}, signal)` 可在重启后执行已保存授权。`seconds` 固定为 `86400` 或 `0`，签名绑定实际应用、频道服务器、子频道、操作者、固定操作及宿主权限版本，不能改作其他管理请求，也不复用通知目标的只读签名。

宿主必须在真实二次确认后签发，并在每次执行时复核当前操作者策略及权限，按作用域、档案所有者、协议操作者、会话和权限版本生成稳定的 `authority` 摘要。适配器在签发及执行前均读取机器人自身和双方当前频道角色，只有角色 `2` / `4` 可继续；配置还须明确开启 `guild.self`、`guild.member`、`guild.mute-all`。每次执行仅尝试一次固定写入，未知结果不自动重试；跨进程的任务轮次去重及撤销记录由宿主持久保存，不由签名代替。

`guildDiscovery: true` 显式开启 `listJoinedGuilds(route, signal)`，仅从当前已观察的频道命令发起，默认关闭。它分页读取机器人已加入的频道列表，保留完整/部分结果及未完成原因；最大 100 页、10,000 项。此列表描述机器人的成员关系，不能推定操作者可进入这些频道。既有 `guild.channels` 同样属于机器人所见子频道，跨会话操作前宿主仍须取得真实操作者成员关系和目标权限。

新增只读 `guild.channel-permissions` 操作接受当前子频道的真实 `memberId`，返回经范围校验的十进制权限位：`1` 查看、`2` 管理、`4` 发言。该接口要求机器人拥有平台管理权限；被拒绝或返回不完整时不能改用机器人自己的可见列表冒充操作者权限。这里只枚举与读取，不签发跨会话写入授权。

`userInfo: true` 显式开启官方用户资料只读回退，默认关闭。`readActorProfile(route, actorId, signal)` 只接受当前已观察 C2C 消息的真实 `user_openid`，返回头像与用户名，不返回 `union_openid` 或主动推送偏好，也不会因资料可读建立主动订阅。请求按本实例每秒最多 10 次约束；无好友关系 `40184001`、限流、网络及协议错误分别保留，取消不继续查询。群 `member_openid`、频道 User ID 和 C2C OpenID 不互相猜测，即使字面值相同也不能借此跨域查人。

原有投票与入群验证的后台成员处理可使用专门的两阶段管理策略。`issueModerationPolicy` 只能由当前真实管理员命令在宿主确认后签发，绑定群或频道、配置者、固定禁言时长/移出动作及宿主权限摘要，有效期最多 31 天。到期需当前操作者重新确认，不能沿旧消息自动刷新。

宿主只在真实投票或验证事件达到截止时间、当前策略仍有效且持久任务日志已认领本次请求后，调用 `deriveModerationGrant`。短授权绑定实际目标、动作、截止时间和请求键，最多有效 5 分钟；`executeModerationGrant` 再复核配置者和机器人当前管理身份、目标仍是普通成员，然后只尝试一次明确的成员操作。管理员、机器人自身和配置者不能成为策略目标，频道子管理员也受保护。未授权的动作、跨会话目标、权限摘要变化及过期授权都拒绝执行。该机制不接受任意管理请求，也不默认开启策略。

适配器当前进程会拒绝重复的策略请求键，宿主还必须持久保存已认领及未知结果，防止重启后重放；未知写入不能自动换短授权再试。QQ群禁言采用已核实的单成员限制接口，移出默认不追加黑名单；频道移出默认不删除历史或追加黑名单。所有策略验证目前均为模拟接口。

自动策略还可明确授权 `unmute` 与 `decline-join`，不将解除禁言伪装成正时长禁言。QQ群解除前会复核当前限制列表中目标仍被单独禁言，只发送该成员的 `op: del`，不修改全群限制；频道解除则使用官方单成员禁言的零时长。拒绝入群仅适用 QQ 群，短授权额外签入真实申请 ID，派生与执行时均重新检查当前申请列表，最多读取三页，未找到或有已自动批准标记便停止，不遍历无限历史。

申请列表当前合同不提供独立“待审/已处理”字段，适配器只能确认申请仍被列出，最后由审批接口返回实际结果；不会虚构状态枚举或把申请人冒充已有群成员。不会自动增加黑名单。`readModerationPolicy` 只允许读取该签名策略对应的限制/申请来源，同时复核实际配置者和机器人管理权限。群内 Bot 状态、成员、限制和申请四类 GET 各按当前合同限制为本实例每分钟 30 次；额度用完返回明确限流，等待后续正常轮次，不触发额外扫描。

持久目标还可通过 `readTargetScope` 读取固定白名单的群 Bot 状态/成员、频道 Bot 自身/成员/当前子频道资料及用户权限，通过 `listMembersFromTarget` 读取已有成员目录。两者校验真实目标签名、当前应用/会话及配置开关，重启后不需要伪造旧消息为新触发；成员目录仍保留完整/部分结果。原 `readMemberFromTarget` 保持兼容。

这些目标只证明本机先前明确建立的会话能力，不证明操作者有管理权限。宿主仍须核对当前账号关联、成员权限及接收方同意；成员目录不是文字子频道的访问名单。目标只读入口不接受写操作，也不读取申请验证等私密策略来源；后者需使用有实际管理员确认且仍有效的 `readModerationPolicy`。

`moderationRecall: true` 明确开启管理员策略撤回。宿主使用 `recallModeratedMessage(policy, observedRoute, {authority}, signal)`，策略须包含独立的 `recall` 动作；只处理本实例真实收到的当前消息，不能指定任意历史消息 ID。QQ群要求目标当前为普通成员，且原消息未超过两分钟；频道仅支持私域 Bot，公域模式直接返回不支持。配置者、机器人和目标的当前原生角色及完整会话范围都会复核，目标管理员和配置者受保护。

这个入口与普通 `recall` 分离，后者仍只接受机器人自己的成功发送回执。管理员撤回不派生后台短授权；未知结果及重复调用只保留首次结果，不自动再次 DELETE。宿主还必须按实际消息 ID 持久记录策略处理结果，防止进程重启后将重投的同一事件再次处理。平台应用资格、Bot 管理员设置及真实删除结果尚未用账号验收。
