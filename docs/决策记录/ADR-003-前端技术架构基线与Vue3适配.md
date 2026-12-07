# ADR-003 前端技术架构基线与 Vue 3 适配

> **历史记录**：本 ADR 的 Vue 3 适配方案已被用户 2026-12-07 的人工决定推翻。电脑端改为 React，移动端小程序排到最后并优先 OpenClaw 微信扫码接入，执行依据见 ADR-004。本文仅保留决策历史，不再作为实现依据。




* 状态：已废弃（被 [ADR-004](ADR-004-电脑端切换React与移动端入口调整.md) 取代）

* 日期：2026-12-07

* 提出者：用户（要求参考《前端项目技术架构模板指南》）

## 背景

用户要求 Atlas 前端技术架构参考以下文档：

`https://github.com/web20050725-dot/doc/blob/main/前端项目技术架构模板指南.md`

该指南基于 React 18 + TypeScript + Vite + TailwindCSS + shadcn/ui + TanStack Query + Zustand 等技术栈，面向中后台 / 行业业务管理系统，提出了六条架构目标：单一数据源（SSOT）、状态严格分层、布局与皮肤解耦、业务域垂直切片、契约驱动联调、内建工程与安全基线。

Atlas 已在 `00-总览与阅读指南.md` 的 D7 与 `02-技术架构.md` §1 锁定 Vue 3 全栈：



* 电脑端：Vue 3 + Vite + Element Plus + Pinia + Vue Router

* 移动端：uni-app（Vue 3 + Vite）+ uview-plus

按用户已明确的两条底线，不得擅自更换已锁定技术栈；确需更换时必须先写 ADR 并等待确认。因此本 ADR 的决策是：**吸收指南的架构原则与工程约束，按 Vue 3 技术栈做等价映射；不引入 React 运行时，不整体照搬 React 专属库。**

## 候选方案与权衡



| 方案 | 内容                                    | 结论                                                                                |
| -- | ------------------------------------- | --------------------------------------------------------------------------------- |
| A  | 整体切换到 React + TailwindCSS + shadcn/ui | 否决。违反 D7 锁定技术栈，影响 `apps/web`、`packages/ui-web`、WP-17/18 及团队技能；如确需切换，必须单独立项并另写 ADR |
| B  | 保持 Vue 3，按指南原则做等价映射                   | 采纳。保留已定栈，同时获得 SSOT、状态分层、设计 Token、契约驱动与质量门禁的收益                                     |
| C  | 仅口头参考，不落文档                            | 否决。无法约束实现智能体，也无法验收                                                                |

## 决策

### 1. 技术栈保持不变



* 电脑端继续使用 Vue 3 + Vite + Element Plus + Pinia + Vue Router。

* 移动端继续使用 uni-app（Vue 3 + Vite）+ uview-plus。

* 不引入 React、React Router、Zustand、React Hook Form、shadcn/ui、TailwindCSS。

* 本 ADR 只新增前端工程层依赖与约束，不改变后端技术栈、接口契约与数据模型。

### 2. 采纳的六条架构原则



1. **单一数据源（SSOT）**：模块、菜单、路由、图标、权限码统一维护在 `apps/web/src/config/modules.ts`；路由表与侧栏菜单由同一份配置生成，禁止两处手写。

2. **状态严格分层**：服务端状态、URL 视图态、客户端会话 / UI 态、表单瞬态各自使用固定承载，禁止 “万物塞进 Pinia”。

3. **布局与皮肤解耦**：通过 Element Plus CSS Variables + `styles/tokens.scss` + `design/tokens.ts` 统一语义 Token，业务页面禁止硬编码品牌色、圆角、阴影。

4. **业务域垂直切片**：`features/<domain>/` 内聚合 `api.ts`、`types.ts`、`composables.ts`、`pages/`、`components/`，支持多人并行开发。

5. **契约驱动联调**：`@atlas/shared-types` 是唯一接口类型源；开发期用 MSW 2 离线仿真，禁止前端手写重复 DTO。

6. **内建工程与安全基线**：TypeScript strict、ESLint 9 扁平配置、构建产物版本化、路由懒加载、会话失效闭环、敏感数据脱敏与操作水印。

### 3. React → Vue 等价映射



| 指南中的 React 实现                   | Atlas 采用                                           | 说明                                               |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| React + React Router            | Vue 3 + Vue Router                                 | 路由仍由 `config/modules.ts` 自动生成                    |
| TanStack Query（React）           | `@tanstack/vue-query`                              | 仅电脑端；服务端状态统一走 Query 缓存                           |
| Zustand                         | Pinia                                              | 仅存认证态、权限快照、配置版本、未读数、侧栏折叠等客户端状态                   |
| React Hook Form + Zod           | Element Plus 表单校验 + `@atlas/shared-types` 的 zod 模式 | 动态表单由 `@atlas/form-core` 校验；不引入第二套表单状态库          |
| TailwindCSS + shadcn/ui         | Element Plus + SCSS + CSS Variables                | 不引入 Tailwind，避免与 Element Plus 双主题体系冲突            |
| `lucide-react`                  | `@element-plus/icons-vue` + 自有 SVG                 | 图标按需引入                                           |
| `sonner`                        | `ElMessage` / `ElNotification`                     | 统一挂在 `AppProviders`                              |
| `date-fns` + `react-day-picker` | `dayjs` + Element Plus DatePicker                  | 与后端时区约定一致                                        |
| TanStack Table                  | Element Plus `el-table` / `el-table-v2`            | 常规分页表用 `el-table`；200+ 行不分页长明细才用虚拟表              |
| `echarts-for-react`             | 自封装 `EChart.vue`                                   | 内置 `ResizeObserver` 与 `dispose()`，禁止直接裸用 ECharts |
| `openapi-typescript` 生成类型       | `@atlas/shared-types`                              | Atlas 的契约源是共享包，不建第二套生成类型；外部 OpenAPI 文档另立 ADR     |
| `cmdk` 命令面板                     | 暂不引入                                               | 后续如有明确需求，单独立项                                    |

### 4. 明确不采纳的指南内容



* **不切换 React**：D7 已锁定 Vue 3；切换框架属于重大技术栈变更，需另写 ADR 并由用户确认。

* **不引入 TailwindCSS /shadcn/ui**：Atlas 已选 Element Plus，双样式体系会增加主题、暗色模式与组件覆盖成本。

* **不引入&#x20;**`openapi-typescript`**&#x20;作为主类型源**：避免 `@atlas/shared-types` 与生成类型双源冲突；对外开放 API 文档时再单独评估。

* **不照搬指南的&#x20;**`{ code, data, message }`**&#x20;响应信封**：Atlas 统一使用 `05-接口规范.md` 的 `{ data, meta }` / `{ error }` 信封。

* **不照搬指南的&#x20;**`dataScope === 'READ_ONLY'`**&#x20;判断**：Atlas 使用六种数据范围与功能权限码，写操作按钮必须校验对应写权限码，不能按数据范围推断只读。

### 5. 前端新增 / 明确依赖（仅 `apps/web`）



| 依赖                                                 | 用途                       | 备注                                        |
| -------------------------------------------------- | ------------------------ | ----------------------------------------- |
| `@tanstack/vue-query`                              | 服务端状态缓存、请求编排、失效与轮询       | 仅电脑端；移动端可用等价 composable，但不得把服务端数据塞进 Pinia |
| `axios`                                            | 统一 HTTP 客户端              | 收敛在 `lib/http.ts`                         |
| `msw`                                              | 开发期离线 Mock               | `VITE_USE_MOCK=true` 时动态启动，生产不打包启动逻辑      |
| `@microsoft/fetch-event-source`                    | 智能体 SSE 流式对话             | 支持自定义鉴权头                                  |
| `@element-plus/icons-vue`                          | 图标                       | 按需引入                                      |
| `sass`                                             | SCSS 与 Element Plus 主题变量 | 仅构建期依赖                                    |
| `eslint-plugin-vue`、`typescript-eslint`、`prettier` | 代码检查与格式化                 | 统一收口到 `packages/eslint-config`            |
| `@vue/test-utils`、`vitest`、`playwright`            | 组件 / 单元 / E2E            | 与现有测试栈一致                                  |

> 上述依赖不改变 D7 的框架选型；新增依赖的版本在
>
> `apps/web/package.json`
>
>  锁定，升级需走常规依赖评审。

### 6. 目录结构与依赖方向



```
apps/web/
├── .env.development              # 开发环境默认配置（VITE_USE_MOCK=true）
├── .env.production               # 生产环境配置（VITE_USE_MOCK=false）
├── .env.api.example              # 本地联调模板（提交入库）
├── eslint.config.js              # ESLint 9 扁平配置
├── vite.config.ts                # 构建、分包、代理、版本号注入
├── tsconfig.json / tsconfig.app.json / tsconfig.node.json
└── src/
    ├── main.ts                   # 入口：按环境变量动态启动 MSW，挂载 AppProviders + Router
    ├── app/
    │   ├── providers.vue         # VueQuery、ElConfigProvider、全局 401 监听、刷新恢复用户态
    │   ├── router.ts             # 由 config/modules.ts 自动生成路由 + 守卫
    │   ├── guards.ts             # 登录守卫、权限守卫、默认首页计算
    │   ├── components/           # DefaultAuthorizedRedirect 等壳层组件
    │   ├── layout/AppLayout.vue  # 顶栏、侧栏、主内容区、Watermark 水印层
    │   └── pages/                # LoginPage、ForbiddenPage、PlaceholderPage
    ├── config/
    │   ├── env.ts                # 环境变量统一读取与类型转换
    │   ├── modules.ts            # 模块、菜单、路径、图标、权限码单一数据源
    │   └── status.ts             # 英文状态码 → 中文文案与语义色板
    ├── design/tokens.ts          # JS 侧设计 Token（供 ECharts 等 Canvas 场景复用）
    ├── styles/
    │   ├── globals.scss          # 全局样式、滚动条、工具类
    │   ├── tokens.scss           # CSS Variables 语义 Token
    │   └── element.scss          # Element Plus 主题变量覆盖
    ├── lib/
    │   ├── http.ts               # Axios 实例、拦截器、request()、下载 / 鉴权预览
    │   ├── query.ts              # QueryClient 默认策略 + queryKeys 工厂
    │   ├── permission.ts         # hasPermission / hasAnyPermission / 默认首页计算
    │   └── utils.ts              # 格式化、debounce、download 等纯工具
    ├── types/
    │   ├── common.ts             # ApiResponse<T>、PageQuery、PageResult<T>
    │   └── domain.ts             # 跨业务域共享的核心领域模型与状态枚举
    ├── components/
    │   ├── ui/                   # 仅 Web 壳层使用；通用件优先放 packages/ui-web
    │   └── domain/               # Guard、Picker 等跨页复用业务件
    ├── composables/              # useAuth、usePermission、useTableQuery、useDialog
    ├── mocks/
    │   ├── browser.ts            # setupWorker
    │   ├── db/                   # 内存可变数据副本
    │   └── handlers/             # 按业务域拆分的 HTTP Handler
    └── features/                 # 业务域垂直切片（核心开发目录）
        └── <domain>/
            ├── api.ts            # 本域接口；子模块多时拆 api/*.ts
            ├── types.ts          # 本域独有类型（可选）
            ├── composables.ts    # useQuery / useMutation 与业务状态编排
            ├── pages/            # 页面容器：只负责布局与组件编排
            └── components/       # 本域私有表单弹窗、抽屉、表格列定义
```

依赖方向（严禁循环引用）：



```mermaid
flowchart LR
  pages["features/*/pages"] --> comps["features/*/composables"]
  pages --> featComp["features/*/components"]
  pages --> domainComp["components/domain"]
  pages --> uiComp["components/ui / packages/ui-web"]
  comps --> featApi["features/*/api"]
  comps --> query["lib/query"]
  featApi --> http["lib/http"]
  domainComp --> uiComp
  domainComp --> lib["lib/*"]
  app["app/*"] --> config["config/*"]
  app --> pages
```



* 页面只做布局与组件编排，请求、缓存失效与错误提示收敛在 `composables.ts`。

* 禁止在页面或组件中直接 `import axios`、调用 `fetch` 或 `uni.request`。

* 跨业务域复用接口（如开单时搜索基础档案）直接从目标域的 `features/<domain>/api.ts` 导入，禁止复制 DTO。

### 7. 前端硬约束



1. **路由 / 菜单 / 权限码 SSOT**：只能改 `config/modules.ts`；`router.ts` 与 `AppLayout` 消费同一份配置；新增页面同步 `IMPLEMENTED_PAGES`，未实现路由降级 `PlaceholderPage`。

2. **禁止按角色名判断权限**：统一使用后端下发的 `permissions: string[]` 与权限码；禁止 `role === 'admin'`；`permissions.includes('*')` 放行超级管理员。

3. **服务端状态不进 Pinia**：列表、详情、字典、统计、通知、设备心跳等一律走 `@tanstack/vue-query`；Pinia 只存认证态、用户信息、权限快照、配置版本号、未读数与侧栏折叠。

4. **状态码去中文**：接口与 `types/domain.ts` 使用稳定英文常量；`config/status.ts` 统一映射中文与色板；页面通过 `<StatusTag>` 渲染，禁止用中文文案做条件判断。

5. **禁止硬编码视觉值**：业务页面禁止出现 `#2F6BFF`、`text-slate-600`、`rounded-[16px]`、`style="color: ..."` 一类写法；统一使用 `var(--atlas-*)` 语义 Token 或 `design/tokens.ts`。

6. **统一 HTTP 层**：所有请求经 `lib/http.ts`；统一处理 Cookie / Bearer、CSRF、Atlas `{ data, meta }` / `{ error }` 信封、`ApiError`、`meta.configVersion` 与 401 事件。

7. **401 统一闭环**：响应拦截器派发 `auth:unauthorized`；`AppProviders` 防抖执行 `logout()` → `queryClient.clear()` → `ElMessage.error` → `router.replace('/login')`；禁止各页面自行跳登录。

8. **安全基线**：`localStorage` 仅存 Token、过期时间与用户基础信息；身份证、手机号等敏感数据默认脱敏；高危操作必须二次确认并填写原因；禁止 `v-html` 渲染未净化内容；禁止 `console.log`、`debugger`、`var`、`==`、空 `catch`。

9. **配置写入走变更集**：所有配置类保存统一调用 `POST /api/v1/config/changesets`；前端不得直接调用配置资源写接口，不得伪造 `source`；`autoApply` 仅按 09 的规则由 UI 显式传入。

10. **质量门禁**：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过；ESLint 零警告；生产构建关闭 Sourcemap。

### 8. 验收用例

新增 `FE-T01` \~ `FE-T03`，纳入 `16-测试与验收.md` §2.6，并在 WP-18 的 DoD 中执行：



* `FE-T01`：仅修改 `config/modules.ts` 新增菜单 / 路由 / 权限码，菜单、路由、面包屑、权限过滤同步生效；未实现页面降级；无权访问 403。

* `FE-T02`：401 只触发一次统一登出并清空 Query 缓存与 Pinia 会话；配置版本提升后配置类查询自动失效，业务记录不无谓重查。

* `FE-T03`：状态码全英文常量并经 `status.ts` 映射；业务页面无硬编码色值 / 圆角 / 阴影；换主题只改 Token。

## 影响（需同步更新的文档与工作包编号）



| 文档 / 工作包         | 更新内容                                 |
| ---------------- | ------------------------------------ |
| `00-总览与阅读指南.md`  | 新增 D9 前端架构决策；补充 02 的阅读说明与协作规则        |
| `02-技术架构.md`     | §1 增补前端依赖；新增 §9 前端架构基线               |
| `03-开发规范.md`     | §8 扩展为前端硬约束清单；§10 增加前端构建门禁           |
| `05-接口规范.md`     | §1.1 明确 CSRF Cookie 来源               |
| `11-多端与通道.md`    | §1.1 增加前端架构基线指引                      |
| `15-安全规范.md`     | §1 CSRF 行明确 `atlas_csrf` Cookie      |
| `16-测试与验收.md`    | 新增 §2.6 前端架构与体验基线（FE-T01 \~ FE-T03）  |
| `17-任务拆解与里程碑.md` | WP-01 增补前端脚手架；WP-17/18/19 增补前端架构 DoD |
| `决策记录/README.md` | 增加 ADR-001 / 002 / 003 索引            |

## 后续变更规则



1. 本 ADR 不改变 D7 的 Vue 3 锁定；如未来要切换 React 或引入 TailwindCSS /shadcn/ui，必须另写 ADR 并由用户确认。

2. 前端新增全局依赖、改变响应信封、改变路由 / 权限模型，均视为契约变更，先写 ADR 再改代码。

3. 任何配置改动仍必须走 `WP-07` 的变更集接口；前端不得直接调用配置写接口绕过变更集。