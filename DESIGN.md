---
name: Atlas Enterprise Platform
colors:
  background: '#ebedef'
  on-background: '#18191c'
  surface: '#ffffff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f8f9fa'
  surface-container: '#eceef0'
  surface-container-high: '#e2e4e8'
  on-surface: '#18191c'
  on-surface-variant: '#52555c'
  outline: '#8a8f98'
  outline-variant: '#e2e4e8'
  primary: '#18191c'
  on-primary: '#ffffff'
  primary-container: '#eceef0'
  on-primary-container: '#18191c'
  secondary: '#52555c'
  on-secondary: '#ffffff'
  secondary-container: '#eceef0'
  on-secondary-container: '#18191c'
  error: '#dc2626'
  on-error: '#ffffff'
  error-container: '#feecec'
  on-error-container: '#b91c1c'
typography:
  headline-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 22px
    fontWeight: '700'
    lineHeight: 30px
    letterSpacing: -0.02em
  title-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 15px
    fontWeight: '600'
    lineHeight: 22px
    letterSpacing: -0.01em
  body-base:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
    letterSpacing: 0em
  body-medium:
    fontFamily: Plus Jakarta Sans
    fontSize: 13px
    fontWeight: '500'
    lineHeight: 20px
    letterSpacing: 0em
  caption-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 16px
    letterSpacing: 0em
  label-overline:
    fontFamily: JetBrains Mono
    fontSize: 11px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: 0.04em
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 12px
  lg: 20px
  full: 9999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 20px
  xl: 24px
  gutter: 16px
  margin-mobile: 16px
  margin-desktop: 28px
---

# Design System: Atlas Enterprise Platform

> 本规范为 Atlas 管理后台「中性雾面霜银磨砂（浅色默认）× 低疲劳深灰炭板（深色一键切换）」双主题设计单一权威，对应代码实现位于 `apps/web/src/styles/globals.css`、`apps/web/tailwind.config.ts`、`apps/web/src/design/tokens.ts`、`apps/web/src/app/layout/AppLayout.tsx`、`apps/web/src/features/dashboard/pages/DashboardPage.tsx` 与 `packages/ui-web`。

## 1. Visual Theme & Atmosphere

Atlas 面向中国中小企业与制造工厂，管理后台采用双主题体系并支持一键切换：

- **浅色默认态（Light Mode · 中性雾面霜银磨砂）**：以柔和的多点高光霜银雾面画布（`#EBEDEF` 为基色，叠加 `#F2F3F5 → #E7E9EC → #EEEFF1` 柔光径向环境渐变）托起半透明磨砂亚克力玻璃卡片（`rgba(255, 255, 255, 0.68)` + `backdrop-filter: blur(28px)` + 顶部 `1px` 高光内边 `inset 0 1px 0 rgba(255, 255, 255, 0.92)`）。全局克制采用无彩色系单色阶层，以**哑光深炭黑（`#18191C`）**作为主操作色与核心强调色，配合烟银磨砂胶囊导航激活态与雕塑感单色阶柱状图，营造冷静、高秩序、极简精致的企业协作工作台质感。
- **深色模式态（Dark Mode，`html.dark`）**：采用低疲劳深灰炭板体系（`#141517` 画布 + `#1F2125` 抬升卡片 + `#2E3138` 极细分割线），搭配柔和化品牌蓝（`#4E83FD`）与半透明蓝底高亮（`rgba(78, 131, 253, 0.16)`），全站所有输入框、表格、抽屉与图表均原生暗色化，绝不出现刺眼纯白框或廉价霓虹外发光。

## 2. Color Palette & Roles

### Light Mode Foundation（默认 · 中性雾面霜银磨砂）
- **Silver-Fog Ambient Canvas** (`#EBEDEF`, `--atlas-canvas`) — 浅色全局底层雾面画布，配多点柔白径向光晕与固定视口渐变背景。
- **Frosted Acrylic Surface** (`#FFFFFF` / `rgba(255, 255, 255, 0.68)`, `--atlas-surface`) — 磨砂玻璃卡片、表格容器与抽屉表面，配 `28px` 背景模糊与顶边高光。
- **Frosted Chrome Shell** (`rgba(248, 249, 250, 0.72)`) — 左侧导航栏与顶部工具栏半透明磨砂层。
- **Soft Silver Muted Fill** (`#ECEEF0`, `--atlas-muted`) — 次要填充、悬停底色、胶囊轨道与标签底色。
- **Hairline Silver Border** (`#E2E4E8` / `rgba(24, 25, 28, 0.08)`, `--atlas-line`) — 全局 1px 克制结构描边与分割线。
- **Matte Obsidian Primary** (`#18191C`, `--atlas-primary`) — 主 CTA 胶囊按钮、圆形品牌徽标、`智能体 ⌘J` 入口、当日柱状图强调与聚焦态。
- **Smoked Silver Active Pill** (`rgba(24, 25, 28, 0.07)` + 白色高光描边) — 侧边栏激活态胶囊底色与 `#18191C` 半粗体文字。
- **Ink Hierarchy** — 一级正文 `#18191C`（`--atlas-ink`）、二级说明 `#52555C`（`--atlas-ink-2`）、元信息 `#8A8F98`（`--atlas-ink-3`）。

### Dark Mode Foundation（`html.dark` 一键切换）
- **Obsidian Charcoal Canvas** (`#141517`, `--atlas-canvas`) — 深色主画布，避免纯黑 `#000000` 眩光。
- **Elevated Slate Surface** (`#1F2125`, `--atlas-surface`) — 深色侧边栏、顶栏、卡片与右侧智能体抽屉。
- **Muted Dark Fill** (`#282B30`, `--atlas-muted`) — 深色输入框、悬停底色、分段标签底轨。
- **Subtle Dark Hairline** (`#2E3138`, `--atlas-line`) — 深色 1px 细腻边框。
- **Softened Lark Blue** (`#4E83FD`, `--atlas-primary`) — 深色可读主操作色与聚焦环。
- **Dark Ink Hierarchy** — 一级正文 `#EBECEF`、二级说明 `#9CA3AF`、元信息 `#858C99`。

### Functional States（双主题语义色）
- **Success Emerald** — 浅色 `#108C4A` / 深色 `#22C55E`（通过、在线、正常）。
- **Warning Amber** — 浅色 `#D97706` / 深色 `#F59E0B`（待处理、预警）。
- **Danger Crimson** — 浅色 `#DC2626` / 深色 `#F87171`（驳回、删除、阻断校验）。

## 3. Typography Rules

字体栈为 `'Plus Jakarta Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif`，数字、金额、单号与指标统一使用 `'JetBrains Mono', ui-monospace, monospace` 并启用 `.num`（`font-variant-numeric: tabular-nums`）。

| Role | Size | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Page Title (`H1`) | `22px` | `700` (Bold) | `30px` | `PageHeader` 页面主标题，配 `-0.02em` 字距 |
| Card Title (`H3`) | `15px` | `600` (Semibold) | `22px` | `CardTitle`、`FormDrawer`、`ConfirmDialog` 统一标题（禁止覆写为 16px/18px） |
| Body / Input | `14px` | `400` (Regular) | `20px` | 常规正文、详情正文、表单输入框与常规表格单元格 |
| Label / Control / Dense Cell | `13px` | `500` (Medium) | `20px` | 侧栏导航项、标准按钮、表单字段 `<label>`、分段标签与高密表格单元格 |
| Caption / Table Header / Tag | `12px` | `400` / `500` | `16px` | 表格表头 `th`、`StatusTag`、时间戳、校验报错、分支条件与副描述（**中文可读文字绝对底线**） |
| Group Overline | `11px` | `500` (Medium) | `16px` | 仅限侧栏分组眉标与快捷键微标签（`⌘K`/`⌘J`）；**严禁**用于中文说明、报错或交互按钮，**全站禁止 `10px` 与小数像素** |

## 4. Component Stylings

- **Buttons**：标准表单与抽屉/弹窗按钮统一采用利落的 **`8px` 企业级圆角**（`rounded-control`），仅工作台顶栏与主操作区保留胶囊圆角（`rounded-full`）。浅色主按钮为哑光深炭黑 `.atlas-btn-obsidian`（`#18191C` 实底配顶部内高光与柔和投影），描边按钮为磨砂玻璃 `.atlas-btn-frosted`（`rgba(255,255,255,0.65)` 配半透明描边）；深色模式下平滑回落为蓝底主钮与深灰描边钮。
- **Cards**：顶层业务卡片浅色采用 `20px` 舒展圆角（`rounded-card`）与 `.atlas-frosted-panel` 半透明亚克力磨砂材质；深色采用 `12px` 圆角与实心抬升炭板表面。
- **Drawers, Modals & Forms（子模块抽屉、弹窗与表单）**：
  - **层级不透明度**：浮层前景提高白雾不透明度（抽屉 `rgba(255,255,255,0.92)`，弹窗 `rgba(255,255,255,0.95)` + `blur(28px)`）配合轻雾遮罩（`rgba(24,25,28,0.18)`），保证密集表单清晰不透字。
  - **严格嵌套圆角**：抽屉左侧边缘 `16px`（`rounded-l-[16px]`）、居中确认弹窗 `14px`（`rounded-[14px]`）、表单内分组小卡 `12px`（`rounded-[12px]`）、输入框/下拉/日期/文本域/摘要条/按钮/虚线加行按钮统一 **`8px`**（严禁使用发泡胶囊圆角）、快捷标签与分段激活块 **`6px`**（`rounded-[6px]`）。
  - **StatusTag 状态标签**：全站统一采用「霜银微边框胶囊 + `6px` 语义圆点」，字号统一为 `12px`（`text-xs`），浅色下克制单色文字底，深色下自动适配半透明语义底色。
  - **ConfirmDialog 确认弹窗**：用于驳回、删除、作废与撤回等二次确认场景，内含 `8px` 单据摘要条、必填原因输入框、`6px` 快捷原因芯片与「磨砂取消 + 警示红 `#DC2626` 确认」按钮。
- **Navigation**：左侧 `228px` 可折叠磨砂导航栏（折叠后 `68px`），品牌标志采用圆形哑光黑 `A` 徽标，激活项采用烟银磨砂胶囊 `.atlas-nav-active`，`我的待办` 支持显示待处理数字徽章；顶部 `56px`（`h-14`）磨砂工具栏，居中为全圆角磨砂搜索胶囊（带 `⌘K` 聚焦快捷键），右侧依次为浅/深主题切换、通知铃铛、「使用帮助」、微分割线与哑光黑胶囊按钮「智能体 ⌘J」。
- **Quick App Tiles（工作台常用业务应用）**：6 格磨砂子卡片 `.atlas-frosted-subcard`（`rounded-2xl`），图标盒采用克制单色阶微雾底色，悬停时反转为哑光深炭黑底配白图标并轻浮 `1px`。
- **Workbench KPI & Data Panels**：4 张极简磨砂 KPI 卡（右上渐变灰度圆点 + 大号等宽数字 + 右下霜银胶囊提示）；下方采用 `8 / 4`（约 64% / 36%）双栏布局，左栏为带磨砂分段筛选胶囊与行内「通过 / 查看」操作的「待我审批」精简表格，右栏堆叠雕塑感单色阶「近 7 日审批趋势」柱状图与「最近动态」时间线。
- **AI Agent Slide-Over Drawer**：默认收起让主画布占满 100% 宽度，按需从右侧滑出（`440px`），自带 `办事助手 / 制度问答 / 配置助手` 分段胶囊、结构化草稿卡片与深浅双主题输入区。

## 5. Layout Principles

- **Full-Width Frosted App Shell**：`228px` 可折叠左侧磨砂栏 + `56px` 磨砂顶栏 + 居中最大 `1600px` 的全宽工作区主画布（桌面端左右内边距 `28px` / `lg:px-7`，移动端 `16px` / `px-4`）。
- **Spacing Grid**：严格基于 `4px` 刻度（`4 / 8 / 12 / 16 / 20 / 24 / 28px`），卡片间统一 `16px`（`gap-4`），区块间 `20px`（`space-y-5`）。
- **Table-First & Overlay-Create Pattern（列表优先与浮层新建原则）**：结构化业务台账页默认以全宽 `FilterBar` + `DataTable` 呈现（禁止用窄卡片或常驻内联新建表单挤占首屏）；≤ 5 字段的轻量新建与高危二次确认使用居中弹窗（`Modal` / `ConfirmDialog`），复杂新建/编辑/详情预览使用右侧滑出抽屉（`FormDrawer`）；严禁将详情面板追加在长表格底部，严禁要求业务用户手输 UUID 或展示未中文化的内部英文状态。
- **Dual-Theme Chart Sync**：所有图表与可视化通过 `getDesignTokens(theme)` 或主题 CSS 变量同步深浅配色，切换主题零闪烁。

## 6. Design System Notes for Stitch Generation

- **Light Prompt Keyword**：`"Neutral matte frosted silver-fog enterprise SaaS admin workbench, #EBEDEF ambient silver-fog radial canvas, translucent frosted acrylic glass panels rgba(255,255,255,0.68) with blur(28px) and crisp top white inner bevel, matte obsidian #18191C primary CTA pills and circular A brand mark, smoked silver frosted active sidebar pills, monochrome frosted quick-app subcards, 4 minimalist KPI cards with grayscale dots and pill hints, 64/36 split with segmented filter approval table and sculptural monochrome 7-day bar chart."`
- **Dark Prompt Keyword**：`"Comfortable Feishu-style dark enterprise workspace on #141517 charcoal canvas, #1F2125 elevated cards and sidebar, #2E3138 subtle hairline borders, #4E83FD softened blue primary CTA, translucent blue active sidebar pills, dark surface inputs with zero harsh white boxes, elevated 420px right slide-over AI assistant drawer."`
