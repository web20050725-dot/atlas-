# ADR-004 电脑端切换 React 与移动端入口调整

- 状态：已接受
- 日期：2026-12-07
- 提出者：用户（人工确认）

## 背景

用户明确给出三项决定：

1. **电脑端前端技术架构必须换成 React**，不再沿用 Vue 3 + Element Plus。
2. **移动端小程序放到最后开发**，不作为当前阶段的优先入口。
3. **移动端入口目前优先考虑 OpenClaw 微信扫码接入**。

该决定取代 ADR-003 的“保持 Vue 3、做等价适配”方案。ADR-003 已按用户要求删除，历史仍保留在 Git 提交记录中，不再作为实现依据。

## 决策

### 1. 电脑端切换 React

- `apps/web` 改为 **React 18 + TypeScript + Vite**。
- `packages/ui-web` 改为 **React 组件库**，承载元数据表单渲染器、流程设计器与通用组件。
- `apps/mobile` 继续使用 **uni-app（Vue 3 + Vite）+ uview-plus**，但排到最后开发。
- `packages/shared-types`、`expr`、`form-core`、`flow-core`、`changeset`、`card` 继续保持**纯 TypeScript、框架无关**，同时供 React 与 uni-app 使用。

电脑端技术栈基线：

| 领域 | 选型 |
|---|---|
| 框架与语言 | React 18.3 + TypeScript 5.x（`strict: true`） |
| 构建 | Vite 5.x |
| 路由 | React Router 6.x（`createBrowserRouter`） |
| 服务端状态 | TanStack Query 5.x |
| 客户端状态 | Zustand 4.x |
| 样式与组件 | TailwindCSS 3.4 + shadcn/ui（Radix UI + CVA） |
| 图标 | `lucide-react` |
| 表格 | TanStack Table 8 + TanStack Virtual 3 |
| 表单与校验 | React Hook Form 7 + Zod 3 + `@hookform/resolvers` |
| 图表 | ECharts 5，自封装 `EChart.tsx`，禁用 `echarts-for-react` |
| 网络 / SSE | Axios 1.7 + `@microsoft/fetch-event-source` |
| 轻提示 | `sonner` |
| Mock / 测试 | MSW 2 + Vitest 2 + Testing Library + Playwright |
| 代码检查 | ESLint 9 扁平配置 + Prettier |

### 2. 契约源保持不变

- `@atlas/shared-types` 仍是接口类型与 zod 模式的唯一事实来源。
- 不把 `openapi-typescript` 生成类型作为主类型源，避免双源冲突；如未来对外开放 OpenAPI 文档，另写 ADR。
- 电脑端与移动端都从 `@atlas/shared-types` 导入 DTO，禁止各自手写重复类型。

### 3. 移动端入口与小程序的排期

- **P0 移动入口**：OpenClaw 微信扫码接入。管理员在 OpenClaw Gateway 完成微信扫码登录，员工在微信中与机器人对话，消息卡片携带 H5 详情短链。
- **H5 详情页**：随 OpenClaw 入口先交付，保证微信内可打开待办、单据详情与审批确认页。
- **多端小程序**：微信 / 钉钉 / 飞书小程序全部放到最后开发；`apps/mobile` 的完整 H5 工作台与小程序编译验收统一归入最后的 WP-19。
- **企业微信 / 钉钉 / 飞书原生通道**：维持 P1，不与 OpenClaw 微信入口争抢当前排期。

### 4. OpenClaw 集成边界

- OpenClaw Gateway 负责微信扫码登录、iLink API 调用、媒体上传下载、账户监控与消息收发。
- **只借用微信通道能力**：Atlas 不使用 OpenClaw 的 Agent、模型、技能、记忆或插件生态，不把 Atlas 的对话编排、权限、业务路由、消息卡片与审计托管给 OpenClaw；OpenClaw 仅作为微信通道网关。
- Atlas 侧新增 `apps/server/src/modules/channel/openclaw`，通过 OpenClaw Gateway 的本地 API / 回调收发消息，**不在 `atlas-worker` 内重复实现 iLink 长轮询**。
- OpenClaw Gateway 以 sidecar 或宿主机进程方式部署，仅内网可达，不直接暴露公网；Atlas 通过共享密钥 / HMAC 校验回调。
- **版本策略**：OpenClaw Gateway 与 `@tencent-weixin/openclaw-weixin` 默认跟随上游最新稳定版，不锁定具体版本号；部署清单记录实际安装版本，升级后按 `CHAN-T01` 回归。
- OpenClaw 账户 token 由 OpenClaw 状态目录管理；Atlas 仅在 `user_identities.credentials_enc` 保存加密的账户引用或必要的凭据，不落明文。
- 既有 `wechat_clawbot` 通道标识与 `/channels/clawbot/*` 路径保留，用于兼容既有数据和客户端；对用户展示为“OpenClaw 微信”。

### 5. 工作包调整

| 工作包 | 调整 |
|---|---|
| WP-15 | 改为“OpenClaw 微信扫码接入（P0，跟随最新稳定版）”，移除“在 worker 内迁移 iLink 长轮询”；小程序登录/订阅消息移到 WP-19 |
| WP-17 | `packages/ui-web` 改为 React 组件库 |
| WP-18 | `apps/web` 改为 React + Tailwind + shadcn/ui；TanStack Query / Zustand / React Hook Form |
| WP-19 | 移动到 M5 最后，承接移动端 H5 完整工作台、微信/钉钉/飞书小程序、移动端对话助手 |
| WP-23 | 只保留电脑端智能体交互界面；移动端助手移入 WP-19 |
| WP-26 | 增加 OpenClaw Gateway sidecar / 离线部署；移除对 WP-19 的强依赖，移动端资源随 WP-19 增量打包 |
| WP-27 | E2E 覆盖电脑端 + H5 + OpenClaw 微信；小程序 E2E 归 WP-19 |

## 影响（需同步更新的文档与工作包编号）

| 文档 / 工作包 | 更新内容 |
|---|---|
| `00-总览与阅读指南.md` | D3 / D7 / D9、版本号、协作规则、旧原型迁移描述 |
| `02-技术架构.md` | §1 技术选型、§2 仓库结构、§9 前端架构基线全部改为 React |
| `03-开发规范.md` | §8 前端规范改为 React 硬约束 |
| `05-接口规范.md` | `/channels/clawbot/*` 标注 OpenClaw 兼容路径与扫码接入语义 |
| `11-多端与通道.md` | 电脑端 React；移动端小程序最后；OpenClaw 微信通道专项规范 |
| `14-私有化部署与运维.md` | OpenClaw Gateway sidecar、状态目录权限、备份排除与资源预留 |
| `06-组织与权限.md` | 离职解绑时通知 OpenClaw 适配器停止身份路由 |
| `10-自动化与通知.md` | 默认通道优先级改为 OpenClaw 微信优先 |
| `15-安全规范.md` | OpenClaw 微信凭据与 sidecar 安全边界 |
| `16-测试与验收.md` | 新增 `CHAN-T01`；更新 ClawBot 相关用例名称 |
| `17-任务拆解与里程碑.md` | WP-15 / 17 / 18 / 19 / 23 / 26 / 27、M3 / M5、依赖图 |
| `01-产品需求与功能清单.md` | OpenClaw 微信入口优先级、小程序登录降级到最后 |
| `04-数据模型.md` | `user_identities` 注释改为 OpenClaw 微信兼容语义 |
| `决策记录/README.md` | 增加 ADR-004 索引；删除 ADR-003 索引 |

## 风险与边界

1. **OpenClaw 版本跟随**：默认使用上游最新稳定版，不锁定具体版本号；部署清单记录实际安装版本，升级后跑通扫码、收发、媒体、断线重连四项回归。
2. **能力边界**：只借用 OpenClaw 的微信通道接入能力；不使用其 Agent、模型、技能、记忆或插件生态，Atlas 智能体与业务逻辑不迁移到 OpenClaw。
3. **凭据边界**：Atlas 不复制 OpenClaw 的明文 token；如必须托管，使用 `ATLAS_MASTER_KEY` 派生的 AES-256-GCM 加密。
4. **网络边界**：OpenClaw Gateway 只允许 `atlas-server` 访问，禁止公网直接访问；入站回调必须验签与时间窗校验，`atlas-worker` 不直接连接 Gateway。
5. **降级**：OpenClaw 不可用时，微信入口降级为企业微信 / 公众号 / 小程序订阅消息；平台核心表单、审批、看板不受影响。
6. **小程序延后**：WP-19 最后交付，但 H5 详情页必须先满足 OpenClaw 卡片跳转；不得以“小程序未做”为由阻塞 P0 审批链路。

## 补充记录

- 2026-12-07：用户明确 OpenClaw Gateway 与 `@tencent-weixin/openclaw-weixin` 按最新版本使用即可，不锁定具体版本号；Atlas 仅借用其接入微信通道的能力。已同步 `00`、`02`、`11`、`14`、`15`、`16`、`17`。
