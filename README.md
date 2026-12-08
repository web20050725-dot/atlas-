# Atlas

企业 / 工厂一体化可配置管理平台。当前进入 **M5 · 交付、强化与移动端收尾**，WP-01 ~ WP-15、WP-17、WP-18、WP-20、WP-21、WP-22、WP-23、WP-24、WP-25、WP-26 已完成：脚手架、数据底座、条件/卡片、表单/流程/变更集、认证/审计、组织/人员、权限/配置引擎、文件、元数据/业务记录、审批流运行时、Worker/自动化、通知中心/多通道路由、报表/看板、业务模板安装/升级引擎、OpenClaw 微信扫码通道、React 通用组件库与电脑端网页应用首版，以及模型网关与知识库问答智能体、对话办事智能体、对话式配置智能体、智能体电脑端交互/配置工作台/OpenClaw 统一路由，插件框架/库存台账插件、授权/备份恢复/在线升级/系统监控，以及私有化 Docker 离线部署与宿主机升级代理。

## 技术栈

- Node.js 22 + TypeScript 5 strict + pnpm 9 + Turborepo
- 服务端：NestJS 10 + Fastify 4 + Drizzle ORM + zod + pino
- 数据库与基础设施：PostgreSQL 16（`ltree` / `pgcrypto` / `pg_trgm` / `vector`）、Redis 7、MinIO
- 电脑端：React 18 + Vite 5 + React Router 6 + TanStack Query 5 + Zustand 4 + TailwindCSS 3.4
- 测试：Vitest + Testing Library；E2E 预留 Playwright

## 目录

```text
apps/
  server/          NestJS + Fastify API
  worker/          BullMQ 消费者、定时扫描、流程超时、自动化执行与通知到期投递
  web/             React 电脑端（员工端 + 管理端）
packages/
  shared-types/    前后端唯一契约源
  expr/            条件 AST 与白名单公式求值（无 eval）
  card/            统一消息卡片与多通道渲染
  form-core/       表单模式、联动规则与数据校验
  flow-core/       审批流结构校验与纯函数模拟器
  changeset/       配置变更集原子操作与基础校验
  ui-web/          React 通用组件、表单渲染器、条件构建器与审批流设计器
  eslint-config/   共享 ESLint 9 配置
deploy/
  compose/         本地开发与生产 compose（生产在 prod/）
  docker/          server / web / pdf / openclaw 多阶段镜像与 Caddyfile
  scripts/         install / upgrade / backup / restore / build-offline / verify-deployment
  upgrader/        宿主机 atlas-upgrader systemd 服务
  offline/         离线包输出目录
docs/              产品、架构、接口、数据、测试与任务拆解
```

## 本地启动

```bash
pnpm install
cp deploy/compose/.env.example deploy/compose/.env
cp apps/server/.env.example apps/server/.env
# 本地自行生成 ATLAS_MASTER_KEY，禁止使用示例值
pnpm db:up
pnpm dev
```

- 电脑端：<http://localhost:5173>
- 服务端健康检查：<http://localhost:3000/api/v1/healthz>
- 首次部署没有预设账号：入口页提供四步安装向导，调用 `GET /api/v1/system/bootstrap-status` 判断状态，再用 `POST /api/v1/system/bootstrap` 创建企业、超级管理员和高强度密码，初始化完成后接口永久关闭。
- MSW 演示账号：`admin` / `atlas123`（仅本地 Mock，不是生产账号）

## React 组件库基线

- `@atlas/ui-web` 承载跨应用复用的 React 组件：`DataTable`、`FilterBar`、`StatusTag`、`EChart`、`Guard`、`Watermark`、`EmptyState`、`ErrorState`、`PageHeader`、`FormDrawer`，以及元数据 `FormRenderer`、图形化 `ConditionBuilder`、树形 `FlowDesigner` / `FlowDiffView`。
- 组件只消费设计 Token，不写死品牌色、圆角与阴影；`apps/web/src/components/ui` 保留 Web 壳层专用 shadcn/ui 源码，与跨应用组件库职责分离。
- `FormRenderer` 复用 `@atlas/form-core` 的联动、公式、子表与校验结果；`FlowDesigner` 复用 `@atlas/flow-core` 的节点/分支类型，并提供逐节点版本差异标记。
- 包级测试 18 项通过，覆盖表格分页/空态、筛选、抽屉、水印转义、条件树、表单联动/公式/子表校验、流程渲染与版本对比。

## 电脑端网页应用（WP-18）

- 已交付：登录 / 首次安装向导 / 首登强制改密、工作台、待办列表与详情、OpenClaw H5 详情、组织树、人员导入、角色权限矩阵、元数据对象、表单设计器、流程设计器、自动化规则、模板中心、智能体中心、系统设置、运行监控与运维、配置版本发布/撤回、通道与绑定。
- 演示入口：`pnpm --filter @atlas/web dev`，访问 `http://localhost:5173`；MSW 演示账号 `admin` / `atlas123`，H5 演示短链 `/h5/claw-demo-token`。
- 质量门禁：`pnpm --filter @atlas/web typecheck`、`lint`、`test`、`build`；Web 8 个测试文件 17 项通过，全仓 241 项测试通过。
- 所有配置类写操作只调用 `POST /api/v1/config/changesets`，页面不直写配置资源；权限守卫、菜单与路由共用 `config/modules.ts` SSOT。
- 冒烟截图：`docs/screenshots/`（登录、工作台、待办、待办详情、配置版本、表单设计器、通道、H5）。

![工作台](docs/screenshots/02-dashboard.png)

## 模型网关与知识库问答（WP-20）

- OpenAI 兼容网关：`system_settings` 存 `baseUrl` / `chatModel` / `embeddingModel` / `embeddingDim` / `timeoutMs`，`apiKey` 以 AES-256-GCM 加密落库；设置读取只返回 `hasApiKey` 与掩码，永不回传明文；聊天与嵌入各自 60 秒熔断，所有调用（含失败）写 `ai_usage_logs`。
- 知识库：`.md` / `.txt` / `.pdf` / `.docx` / `.xlsx` 单文件 ≤ 20 MB，上传后由 BullMQ `kb` 队列异步解析；Markdown 标题分层切块，目标 400–600 字、重叠 80 字；嵌入失败不阻断文档入库，仍以全文检索可用状态置 `ready`。
- 混合检索：中文 CJK 二元组 + 英文单词生成检索词，全文 Top 20 与向量 Top 20 经 RRF 融合取 Top 6；查询强制拼接 `category` 权限过滤与 `embedding_dim` 维度过滤，`D <= 2000` 用 `vector(D)`、`2001..4000` 用 `halfvec(D)` 表达式索引；无 pgvector 操作符时自动降级为应用层余弦相似度。
- 换模型平滑切换：保存新嵌入维度只更新目标值，后台按租户全量重嵌入，全部成功后才原子切换 `activeEmbeddingDim`；期间旧维度检索或纯全文检索保持可用。
- 出站守卫：回答中的 `[n]` 必须命中本次授权召回，越界引用删除；受限文档标题统一脱敏为「受限资料」并写 `agent.guard_hit` 审计；单条回答 ≤ 1500 字；模型超时或 5xx 自动退回抽取式原文摘要。
- 未命中闭环：检索为空不编造，写入 `kb_missed_queries`；管理员可查询并按「已处理」收口。
- 接口：`GET/POST /api/v1/kb/documents`、`DELETE /api/v1/kb/documents/:id`、`GET/PATCH /api/v1/kb/missed-queries`、`POST /api/v1/agent/conversations`、`GET /api/v1/agent/conversations/:id/messages`、`POST /api/v1/agent/conversations/:id/chat`（默认 SSE，`meta`/`delta`/`done`；`Accept: application/json` 返回 JSON）、`GET /api/v1/agent/usage`、`GET/PUT /api/v1/system/settings/model`、`POST /api/v1/system/settings/model/test`。
- 测试：新增 5 个测试文件 19 项，覆盖 SEC-T04 无权不泄露并审计、授权引用与越界删除、受限标题脱敏、OPS-T03 抽取式降级、OPS-T04 1024→1536 维平滑切换与重嵌入后向量命中；服务端 130 项、全仓 260 项通过。

## 对话办事智能体（WP-21）

- 意图路由：`agent.action.router.ts` 先识别「同意 / 驳回」高风险动作，再识别报工、进度、问数、发单与能力说明；不把意图分类交给模型，避免分类漂移。
- 实体抽取：支持今天/昨天/前天与月日日期、产线、工单号、合格/不良数量、不良原因、费用金额、请假天数；报工按工单号复用 `RecordService.query` 匹配真实工单，匹配不到时在卡片提示「关联工单」缺失。
- 先确认后写入：写入类动作落 `agent_action_drafts`（迁移 `0005-agent-action-drafts.sql`），15 分钟有效；`POST /api/v1/agent/action-drafts/:id/confirm` 或对话回复「确认」后才调用 `RecordService.create`，重复确认 409、过期 410。
- 查询与审批：进度复用 `RecordService.query/getDetail`，问数复用 `ReportService.query`（指标、筛选、日期范围），均强制当前用户数据范围；审批先 `FlowService.listTasks` 校验待办所有权，再调用 `approve/reject`，驳回默认退回发起人。
- 附带修复：`form-core` 允许 `precision: 0`（整数数量字段）；模板编译器保留运行时规则 `when`，修复 `office_expense` 等模板对象模式校验失败、无法建单的问题。
- 接口：`POST /api/v1/agent/conversations`（`mode='action'`）、`POST /api/v1/agent/conversations/:id/chat`、`POST /api/v1/agent/action-drafts/:id/confirm`。
- 测试：新增 `wp21.action.integration.test.ts` 6 项与路由/抽取 9 项单测，覆盖报工草稿与 HTTP 确认、重复确认、过期、真实聚合、报销明细、无待办审批。

## 对话式配置智能体（WP-22）

- 三问出初版：配置管理员在 `config` 会话回答行业、规模/部门、优先事项，状态机按行业安装 `preset_factory_assembly` / `preset_trading` / `preset_sme_general`；客户口述且模板未覆盖的部门/车间作为 `org.unit.create` 追加进同一变更集，`source=template`，发布前不生效。
- 完善度地图：`GET /agent/guide/map` 按真实组织、角色、对象、流程、看板、知识库标记 8 个基线任务，并同步模板自带引导任务；`POST /agent/guide/tasks/:code/skip` 跳过并审计，下一步只推荐依赖已满足的任务。
- 五步优化闭环：`focus` 从页面侧边抽屉注入并落 `agent_conversations.focus_json`；支持采购金额门槛（定位总经理条件分支后用 `flow.node.update` 改 `total_amount`）、字段隐藏/必填/改名、回滚到指定或上一版本。所有 `source=agent` 变更集强制不自动发布，卡片返回草稿 ID、影响与模拟，发布仍走 `/config/changesets/:id/apply`。
- 跨端续聊：`config` 会话 7 天内跨渠道复用同一 `agent_conversations`，`summary` 保存行业/规模/部门/重点/引导状态/最近动作，电脑端与 OpenClaw 微信/H5 可继续。
- 主动优化：Worker 每 6 小时按租户 7 天节流扫描慢审批、高驳回率、重复未命中问题，写 `kind=optimize` 引导任务与 `evidence_json` 依据，只建议不改配置。
- 测试：新增 `wp22.config.integration.test.ts` 6 项与意图解析 5 项单测，覆盖普通员工 403、三问出初版与部门/车间落地、采购门槛草稿不自动发布、字段隐藏、跨渠道摘要、每周扫描。

## 智能体电脑端交互（WP-23）

- 配置工作台：`/studio/chat` 左栏 `config` 对话、右栏 `FlowDesigner` 实时预览；点击节点写入 `?code=&node=`，并把 `{ type: 'flow_node', code, node }` 作为 `focus` 随消息发送；发布成功后自动失效流程、表单、变更集与引导地图查询。
- 全后台抽屉：顶部「智能体 ⌘K」入口（`Cmd/Ctrl + K`）；在 `/meta/forms?code=`、`/flow/definitions?code=&node=`、`/org?unit=`、`/meta/objects?code=` 自动注入当前表单/流程节点/组织/对象上下文。表单设计器、流程设计器与组织树的选中项已同步到 URL。
- 智能体中心：聚合企业画像、8 项完善度地图、KB 未命中问题与按模型拆分的调用/Token/延迟/失败统计；未命中可标记已处理。
- 配置发布修正：`ChangesetPage` 的「发布」改为调用 `POST /config/changesets/:id/apply`，不再创建 `publish` 变更集；配置卡片与微信「确认发布」也走同一 apply 边界。
- OpenClaw 统一路由：微信自由文本按「前缀 → 配置编辑强信号 → 制度问句 → 配置动作 → 业务动作 → 默认问答」路由；数字 1–9 按最近卡片状态选择，`确认发布` 只发布最近一张 `config_changeset`，无状态数字返回无待办提示，`qa/action` 会话 30 分钟复用、`config` 会话 7 天跨渠道复用。
- 截图：`docs/screenshots/09-agent-center.png`、`10-studio-chat.png`、`11-agent-drawer.png`、`12-studio-changeset.png`、`13-studio-published.png`。
- 测试：新增 `agent.channel.router.test.ts` 6 项、`agent.channel.service.test.ts` 6 项；`wp15.channel.integration.test.ts` 回归通过；`ChangesetPage.test.tsx` 改为断言 apply 接口。服务端 168 项、全仓 298 项测试通过。

## 插件框架与库存台账（WP-24）

- `modules/plugin` 提供 `AtlasPlugin` 注册表（`code/name/version/objects()/actions()`）与租户安装状态；库存插件 `plugins/inventory` 注册仓库档案、入库单、出库单、盘点单及 `inventory.in` / `inventory.out` / `inventory.stocktake`。
- 安装：`POST /api/v1/plugins/plugin_inventory/install` 只生成变更集草稿（`object.create` 带 `isPlugin/pluginCode`、`plugin.enable`、必要时 `role.create`/`role.perm.set` 建 `warehouse_keeper`），必须由配置管理员 apply；设置修改走 `plugin.settings.update`，不直写表。
- 库存：`inv_balances` 按租户/仓库/物料唯一，入/出/盘点均在事务内 `FOR UPDATE` 行锁更新；`inv_ledger` 只追加并记录每次 `balance_after`，数据库应用账号仅 `SELECT/INSERT`。默认 `allowNegativeStock=false`，不足返回 409 `INV_NEGATIVE_STOCK`。
- 自动化：`plugin.invoke` 已启用，动作输入与库存 HTTP 接口一致，统一复用 `InventoryService`，不另开写入路径。
- 测试：`wp24.plugin.inventory.integration.test.ts` 6 项覆盖安装草稿/发布、库存流水、负库存、设置变更集、`plugin.invoke` 直接与自动化分支、停用归档；服务端 174 项、全仓 304 项测试通过。

## 授权、备份、升级与监控（WP-25）

- 离线授权：`licenses` 保存 Base64 授权原文、payload 与 Ed25519 签名；公钥编译在后端，导入时校验签名与可选机器指纹。未导入进入 30 天试用（30 名活跃人工员工），到期后 14 天宽限期只提醒；超期仅阻断新建记录与新增人工员工，查询/导出不锁死。人头口径固定为 `status='active' AND is_service_account=false`，开放接口服务账号不占名额。
- 签发工具：`pnpm --filter @atlas/server license:issue --private-key <pem> --customer <名称> --max-users <人数> --modules factory,plugin_inventory --expires 2027-12-31T23:59:59+08:00`；私钥只放签发机，不进入仓库或运行环境。
- 备份：`BackupService` 用 `pg_dump --format=custom --compress=6` 生成 `atlas.dump`，配置 MinIO 时逐对象导出到 `objects/`，写入 `manifest.json`（含数据库与每个对象的 SHA-256、应用版本、最新迁移）后打包为 `atlas-backup-YYYYMMDD-HHMMSS-*.tar.gz`；worker 每日按租户时区扫描，默认 03:00、保留 14 份，计划与保留份数通过 `system.settings.update` 变更集调整，不直写配置；恢复需当前管理员密码二次确认，先校验归档、dump 与全部 MinIO 对象的 SHA-256，再调用 `pg_restore` 并回写对象。OpenClaw 状态目录与 `ATLAS_MASTER_KEY` 不进入普通备份。
- 在线升级：`POST /system/upgrade/uploads` 创建分片会话，`PUT /system/upgrade/uploads/:uploadId/:partNo` 以 `application/octet-stream` 上传，单片上限 8 MB、整包上限 4 GB；complete 合并后必须同时通过 SHA-256 与 Ed25519 签名（签名对象为 SHA-256 十六进制字符串），未验签不落任务。apply 只把任务交给宿主机 `atlas-upgrader` Unix Socket，严格不挂 `docker.sock`；进度由 `upgrade_jobs` 与代理状态文件同步。
- 监控：`GET /system/metrics` 汇总在线会话、BullMQ 队列积压、24h 错误审计、磁盘余量、最近备份、通道状态与授权状态；`POST /system/diagnostics/export` 导出不含业务数据、密钥、IP 和请求正文的脱敏 JSON 诊断包。电脑端 `/system/ops` 提供授权导入、备份/恢复、升级上传与任务轮询。
- 测试：`wp25.system.operations.integration.test.ts` 11 项覆盖试用与人工/服务账号人头、签名篡改、宽限期/超期、备份归档与恢复二次校验、MinIO 对象归档、备份计划变更集、升级分片合并与验签、错误签名拒绝、监控指标和诊断脱敏；服务端 185 项、全仓 315 项测试通过。截图 `docs/screenshots/14-system-ops.png`。

## 私有化部署与离线包（WP-26）

- 生产编排：`deploy/compose/prod/docker-compose.yml` 只发布 Caddy 的 80/443；PostgreSQL、Redis、MinIO 仅在 `atlas_internal`（`internal: true`），`atlas-pdf` 使用专用 `atlas_pdf_net`（`internal: true`，仅 `atlas-server` 可达 3100）且无宿主挂载，`atlas-openclaw` 使用 `atlas_openclaw_net` + 独立 egress 网络。业务容器不挂 `/var/run/docker.sock`，`atlas-server` 只挂 `/run/atlas-upgrader.sock`。
- 镜像：服务端与 Worker 共用 `deploy/docker/server.Dockerfile`（多阶段、非 root、PG16 客户端）；Web 用 Vite 构建后由 Caddy 托管，`/api/*` 反代 `atlas-server:3000`；PDF 容器强制 `read_only`、`tmpfs: [/tmp, /home/atlas]`、`HOME=/tmp`、`cap_drop: [ALL]`、`pids_limit: 128`、`mem_limit: 1g`、`shm_size: 256m`。
- 安装：解压离线包后 `sudo ./scripts/install.sh --offline --with-pdf --with-openclaw --domain <域名>`；脚本生成高熵 `ATLAS_MASTER_KEY`、`atlas_owner`/`atlas_app` 数据库密码、Redis/MinIO 密码与 OpenClaw token，`.env` 权限 `0600`，首次走 `/bootstrap`，无默认密码。
- 升级：`deploy/scripts/upgrade.sh` 先执行 `backup.sh`，再验 `SHA256SUMS`、`docker load`、停止 Worker/Server、启动新版本执行迁移，轮询 `/api/v1/healthz` 60 秒；失败切回旧 `ATLAS_VERSION` 并写 `rolled_back`。
- 宿主机代理：`deploy/upgrader/atlas-upgrader.py` 是 systemd 服务，Socket `/run/atlas-upgrader.sock` 权限 `0660`，只接受 `upgrade.apply`；校验包路径、属主、SHA-256 与 Ed25519 签名后才调用 `upgrade.sh`，服务端与代理双重验签。
- 离线包：`deploy/scripts/build-offline.sh --version <版本> --private-key <pem>` 生成 `atlas-offline-vX.Y.Z-<arch>.tar.gz`、`.sig`、`.sha256`；包内 `SHA256SUMS` 与 `SHA256SUMS.sig` 同源签名。
- 测试：`apps/server/test/wp26.deploy.contract.test.ts` 5 项静态契约通过；服务端 190 项、全仓 320 项。本机无 Docker，真实离线安装/备份恢复/篡改升级包验收在 WP-27 验收机执行。

## E2E 验收基线（WP-27，进行中）

- 入口：`tests/e2e`，Playwright 配置在仓库根 `playwright.config.ts`；`pnpm test:e2e` 默认以 `VITE_USE_MOCK=true` 启动 React 前端，不需要后端、数据库或 Redis。
- 覆盖：电脑端错误密码拦截、登录进入工作台、待办列表→详情→通过、配置版本发布、配置对话生成变更集并确认发布、运行监控页；H5 OpenClaw 一次性短链查看/通过、无效短链失效提示。
- 当前结果：7 项 E2E 全部通过。真实后端 + PostgreSQL + Redis + OpenClaw Gateway 的容器级验收、10 万记录压测与 16 号文档全量验收仍归 WP-27 后续步骤；本基线的 mock 测试不替代部署态验收。

## 组织与人员基线

- 首次初始化预置 9 种组织节点类型（集团、公司、部门、工厂、车间、产线、班组、工位、仓库）。
- 组织写操作统一走配置变更集；`/api/v1/org` 提供组织树、岗位、职级读取与人员运行期操作。
- 一人多任职必须且只能有一条主职；离职在单事务内停用账号、撤销会话/身份、结束任职、转交待办与未完结记录、清空组织负责人并写审计。
- 人员 Excel 导入提供模板、预览校验与提交；`@fastify/multipart` 单文件上限 10 MB，同时支持 JSON `contentBase64` 调用。

## 元数据与业务记录基线

- 对象定义、视图与打印模板统一存于 `object_defs` / `object_views`；对象写入走 `POST /api/v1/config/changesets`。
- 记录读取按功能权限、数据范围与字段权限三层裁剪；`hidden` 字段不出现在详情、列表、历史、导出，也不能作为筛选/排序字段。
- 记录写入按 11 步管线执行：功能权限、字段权限、规则/默认值、类型校验、lookup/formula/rollup 重算、唯一性、编号/标题、归属、落库与历史、发件箱事件；编号计数与记录插入在同一数据库事务内。
- 查询条件由参数化 AST 编译，支持 `and/or/not`、比较、集合、文本、区间、空值与组织子树，不接受原始 SQL。
- Excel 导入先预览后提交，单次上限 5000 行；导出生成任务编号并缓存 30 分钟，下载仅限任务创建人。
- 打印模板 HTML 在保存与渲染时都经过白名单净化；PDF 渲染依赖 `PDF_RENDER_URL`，未配置时返回 503 `PRINT_PDF_UNAVAILABLE`。

## 自动化基线

- 业务事务写入 `domain_events` 事务发件箱，`worker` 每秒投递到 BullMQ `domain-events` 队列并回写 `dispatched_at`；未配置 `REDIS_URL` 时仅用于本地冒烟的进程内联消费，生产必须配置 Redis。
- 触发器覆盖记录新建/更新/删除、流程发起/通过/驳回、定时 cron 与公开 Webhook；动作覆盖记录新建、更新、原子累加、状态流转、站内通知与外部 Webhook 调用。
- 事件按 `event:{eventId}` 幂等，自动化产生的后续事件继承 `depth + 1`，第 5 层强制熔断 `AUTO_LOOP_DETECTED` 并通知配置管理员。
- 失败执行记录 `automation_runs`，管理员重试从失败动作继续，不重复执行已成功动作；Webhook 接收使用 `x-atlas-signature` HMAC-SHA256 验签。

## 通知基线

- 站内通知统一写入 `notifications`；`notify.send`、系统告警等入口走同一通知服务，站内通知始终可见。
- 外部通道按个人 `channel_priority` 路由，仅尝试 `user_identities` 中已绑定且启用适配器的通道；主通道失败自动降级次级通道，投递状态写入 `notification_deliveries`。
- `guide` / `record` 在免打扰时段（默认 22:00–07:30）延迟到次日 08:30，`urgent: true` 穿透；`guide` 每人每日最多 1 条，`system` 仅发给配置管理员。
- 未注册适配器的通道记录 `skipped`（`CHANNEL_NOT_READY`），不会伪造发送成功；OpenClaw 微信适配器已由 WP-15 接入，未配置 Gateway 时仅该通道保持禁用。
- worker 每 60 秒扫描 `notification_deliveries.next_attempt_at` 到期的 `pending` 投递，重试并继续降级。

## OpenClaw 微信通道基线

- `modules/channel` 通过 OpenClaw Gateway WebSocket 协议 v4 只调用 `web.login.start`、`channels.status`、`send` 三项通道能力，不调用 OpenClaw Agent、模型、技能或记忆；入站消息走 OpenClaw 迷你桥内网回调，不在 `atlas-worker` 内重复 iLink 长轮询。
- 管理员调用 `POST /api/v1/channels/clawbot/bind/start` 获取二维码，Gateway 确认后写入租户级 `channel_accounts`；二维码只以 AES-256-GCM 密文暂存，接口仅返回给配置管理员，日志与审计不记录二维码或 Gateway token。
- 员工首次私信按「工号 + 手机号」双因子绑定，写入 `user_identities`；同一员工同一通道只保留一个活跃身份。通知卡片降级为 ≤1500 字纯文本，支持「1 / 2 / 驳回 原因 / 详情 / 待办 / 帮助」。
- 卡片 H5 短链为一次性令牌（5 分钟、单次消费），`GET /api/v1/channels/h5/:token` 换取 `h5` 会话后 302 到 H5 详情页；重复打开返回 410。
- OpenClaw 内网回调使用 `X-Atlas-Signature` + `X-Atlas-Timestamp` 的 HMAC-SHA256 与 5 分钟时间窗；签名失败返回 401 `CHAN_SIGNATURE_INVALID`。Gateway 与微信插件跟随上游最新稳定版，实际版本记录在部署清单。

## 报表与看板基线

- 看板读取要求 `report:dashboard:read`；`dashboards.role_ids` 为空表示全员可见，非空时与用户生效角色取交集，`super_admin` 可见全部。看板写入仍统一走 `dashboard.upsert` 变更集。
- `POST /api/v1/reports/query` 支持最多 3 个维度、1–6 个指标、`day/week/month/quarter/year` 时间粒度、日期范围与条件 AST；任何查询都强制拼接数据范围 SQL，并对维度/指标/筛选/日期字段执行字段权限校验。
- 聚合结果按 `limit` 返回（默认 500、最大 2000），同时返回列元数据、`truncated` 与 `elapsedMs`；10 万条记录、近 30 天按产线分组场景的 P95 目标为 < 1000 ms。
- `team_leader` / `staff` 内置角色默认拥有 `report:dashboard:read`，保证员工工作台可读取被授权看板；图表渲染与拖拽设计器由 WP-17 / WP-18 交付。

## 业务模板基线

- `@atlas/templates` 内置 19 个纯 JSON 模板包：2 个基础角色包、9 套企业办公、1 套工厂生产全链路、2 套默认看板、5 套行业预设（含食品厂）。
- 模板通过 `GET /api/v1/templates` 查看，`POST /templates/:code/install|upgrade|uninstall` 只生成变更集草稿，永不自动发布；所有配置改动仍统一走 `POST /api/v1/config/changesets`。
- 安装时 `compileTemplate()` 展开 `requires/includes` 闭包，已安装依赖包跳过；升级以 `installed_templates.manifest_json` 为旧模板基线做三方合并，客户改过的字段/流程/自动化/看板保留并返回冲突。
- 卸载只生成 `automation.remove`、`flow.archive`、`dashboard.remove`、`object.archive`，不物理删除历史业务记录；行业预设按 `manifest.bundle` 级联卸载业务模板，基础角色包保留。
- 工厂模板支持 `report_level=simple|standard|detailed` 与 `need_leader_approve` 参数，覆盖报工回写工单、自动完工、不良率告警、点检异常报修四条联动；食品厂预设额外带出批次/保质期、留样质检与清洗消毒点检。

## 认证基线

- 密码统一使用 `argon2id`（64 MB / 3 次 / 并行 1），首次登录强制改密。
- 网页与 H5 使用 `atlas_sid` HttpOnly Cookie + `atlas_csrf` Double-Submit CSRF；小程序使用 `Authorization: Bearer`。
- 服务账号（`is_service_account = true`）禁止人工登录和签发 `user_sessions`，仅允许开放接口 HMAC 验签。
- 生产必须配置 Redis 以启用跨实例登录限流；Redis 不可用时降级为单进程计数并告警。
- 敏感配置加密使用 `ATLAS_MASTER_KEY` 经 HKDF 派生 AES-256-GCM 密钥，密文格式 `v1:<iv>:<tag>:<ciphertext>`。

## 数据库迁移

```bash
pnpm db:migrate
```

- `apps/server/drizzle/*.sql` 是权威 DDL；按文件名顺序执行，已在 `atlas_schema_migrations` 记录校验和。
- 禁止修改已执行的历史迁移；结构变更必须新增迁移文件。
- `audit_logs` / `flow_logs` 为只追加表，`0001-append-only-grants.sql` 会撤销应用账号的 `UPDATE` / `DELETE`。
- 数据库集成测试：`TEST_DATABASE_URL=postgres://... pnpm test`；未提供该变量时自动跳过。
- WP-14 新增 `0003-config-changeset-metadata.sql`，为 `config_changesets` 增加 `metadata_json`，用于模板安装记录与配置发布同事务提交。

## 质量门禁

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

四个命令必须全部通过；当前全仓 320 项测试。`pnpm build` 会同时构建共享包、服务端、worker 与电脑端。

E2E 基线单独执行：

```bash
pnpm test:e2e
```

## 约定

- 电脑端与 H5 使用 `HttpOnly` Cookie `atlas_sid`，前端不读取、不存储 token；写请求从 `atlas_csrf` Cookie 读取 CSRF Token 并写入 `X-CSRF-Token`。
- 前端所有 HTTP 请求必须经过 `apps/web/src/lib/http.ts`，禁止页面直接使用 `axios` / `fetch`。
- `apps/web/src/config/modules.ts` 是模块、菜单、路由与权限码的唯一来源。
- 配置写入统一走 `POST /api/v1/config/changesets`；禁止直写配置资源。
- 变更已定技术栈或跨模块契约前，先在 `docs/决策记录/` 写 ADR。

## 相关文档

- `docs/02-技术架构.md`
- `docs/03-开发规范.md`
- `docs/05-接口规范.md`
- `docs/17-任务拆解与里程碑.md`
- `docs/决策记录/ADR-004-电脑端切换React与移动端入口调整.md`
- `docs/决策记录/ADR-005-PDF渲染网络实现纠正.md`
