---
name: Atlas Enterprise Platform
colors:
  background: '#f5f6f8'
  on-background: '#1f2329'
  surface: '#ffffff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f5f6f8'
  surface-container: '#f2f3f5'
  surface-container-high: '#e5e6eb'
  on-surface: '#1f2329'
  on-surface-variant: '#646a73'
  outline: '#8f959e'
  outline-variant: '#e5e6eb'
  primary: '#3370ff'
  on-primary: '#ffffff'
  primary-container: '#ebf1ff'
  on-primary-container: '#245bdb'
  secondary: '#646a73'
  on-secondary: '#ffffff'
  secondary-container: '#f2f3f5'
  on-secondary-container: '#1f2329'
  error: '#f54a45'
  on-error: '#ffffff'
  error-container: '#feecec'
  on-error-container: '#b91c1c'
typography:
  headline-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 22px
    fontWeight: '600'
    lineHeight: 30px
    letterSpacing: -0.02em
  title-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 15px
    fontWeight: '600'
    lineHeight: 22px
    letterSpacing: 0em
  body-base:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
    letterSpacing: 0em
  body-medium:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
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
  md: 8px
  lg: 12px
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
  margin-desktop: 24px
---

# Design System: Atlas Enterprise Platform

> 本规范为 Atlas 管理后台「飞书 × 简道云现代协作风」双主题（浅色默认 + 深色一键切换）设计单一权威，对应代码实现位于 `apps/web/src/styles/globals.css`、`apps/web/tailwind.config.ts`、`apps/web/src/design/tokens.ts`、`apps/web/src/app/layout/AppLayout.tsx` 与 `packages/ui-web`。

## 1. Visual Theme & Atmosphere

Atlas 面向中国中小企业与制造工厂，采用**飞书 × 简道云现代协作风**——亲和、轻盈、清晰、高效率且支持全站**浅色默认 / 深色一键切换**。

- **浅色默认态（Light Mode）**：以极轻的柔和冷白画布（`#F5F6F8`）托起纯白卡片（`#FFFFFF`），侧边栏激活态采用柔和冰蓝胶囊底色（`#EBF1FF` + `#245BDB` 文字）替代厚重实心蓝块，工作台通过彩色圆角方形「常用业务应用」图标磁贴让小白员工一秒识别报销、请假、采购、报工入口。
- **深色模式态（Dark Mode，`html.dark`）**：采用低疲劳深灰炭板体系（`#141517` 画布 + `#1F2125` 抬升卡片 + `#2E3138` 极细分割线），搭配柔和化品牌蓝（`#4E83FD`）与半透明蓝底高亮（`rgba(78, 131, 253, 0.16)`），全站所有输入框、表格、抽屉与图表均原生暗色化，绝不出现刺眼纯白框或廉价霓虹外发光。

## 2. Color Palette & Roles

### Light Mode Foundation（默认）
- **Airy Mist Canvas** (`#F5F6F8`, `--atlas-canvas`) — 全局应用底层画布背景，清透不刺眼。
- **Pure Surface** (`#FFFFFF`, `--atlas-surface`) — 侧边栏、顶栏、业务卡片、表单与抽屉表面。
- **Soft Neutral Fill** (`#F2F3F5`, `--atlas-muted`) — 次要按钮、悬停态、搜索条与分段控件轨道底色。
- **Hairline Border** (`#E5E6EB`, `--atlas-line`) — 全局 1px 结构描边与分割线。
- **Lark Business Blue** (`#3370FF`, `--atlas-primary`) — 主 CTA 按钮、聚焦环与关键高亮。
- **Soft Ice Tint** (`#EBF1FF` / `#245BDB`) — 侧边栏激活态胶囊底色与文字色。
- **Ink Hierarchy** — 一级正文 `#1F2329`（`--atlas-ink`）、二级说明 `#646A73`（`--atlas-ink-2`）、元信息 `#8F959E`（`--atlas-ink-3`）。

### Dark Mode Foundation（`html.dark` 一键切换）
- **Obsidian Charcoal Canvas** (`#141517`, `--atlas-canvas`) — 深色主画布，避免纯黑 `#000000` 眩光。
- **Elevated Slate Surface** (`#1F2125`, `--atlas-surface`) — 深色侧边栏、顶栏、卡片与右侧智能体抽屉。
- **Muted Dark Fill** (`#282B30`, `--atlas-muted`) — 深色输入框、悬停底色、分段标签底轨。
- **Subtle Dark Hairline** (`#2E3138`, `--atlas-line`) — 深色 1px 细腻边框。
- **Softened Lark Blue** (`#4E83FD`, `--atlas-primary`) — 深色可读主操作色与聚焦环。
- **Dark Ink Hierarchy** — 一级正文 `#EBECEF`、二级说明 `#9CA3AF`、元信息 `#6E7480`。

### Functional States（双主题语义色）
- **Success Emerald** — 浅色 `#00B42A` / 深色 `#22C55E`（通过、在线、正常）。
- **Warning Amber** — 浅色 `#FF7D00` / 深色 `#F59E0B`（待处理、加急、预警）。
- **Danger Crimson** — 浅色 `#F54A45` / 深色 `#F87171`（驳回、删除、阻断校验）。

## 3. Typography Rules

字体栈为 `'Plus Jakarta Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif`，数字与单号统一使用 `'JetBrains Mono', ui-monospace, monospace` 并启用 `.num`（`font-variant-numeric: tabular-nums`）。

| Role | Size | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Page Title (`H1`) | `22px` | `600` (Semibold) | `30px` | `PageHeader` 页面主标题，配 `-0.02em` 字距 |
| Card Title (`H3`) | `15px` | `600` (Semibold) | `22px` | `CardTitle` 卡片与抽屉标题 |
| Body / Control | `14px` | `400` / `500` | `20px` | 正文、导航项、按钮、输入框与表格单元格 |
| Caption / Meta | `12px` | `400` (Regular) | `16px` | 副描述、时间、部门与辅助说明 |
| Group Overline | `11px` | `500` (Medium) | `16px` | 侧栏分组眉标与等宽标签 |

## 4. Component Stylings

- **Buttons**：统一 `8px` 控件圆角（`rounded-control`）；主按钮 `#3370FF`（深色 `#4E83FD`）实心底配白字，次按钮 `bg-muted`，描边按钮 `border-line bg-surface`，均带轻快悬停与焦点环（`ring-offset-canvas` 适配双主题）。
- **Cards**：`12px` 卡片圆角（`rounded-card`）、`1px` 极细描边（`border-line`）与轻盈环境阴影（浅色 `0 1px 3px rgba(31,35,41,0.04), 0 4px 16px rgba(31,35,41,0.04)`；深色 `0 2px 10px rgba(0,0,0,0.32)`）。
- **Navigation**：左侧 `228px` 可折叠导航栏（折叠后 `68px`），激活项使用柔和半透明主色胶囊（`bg-primary/12 text-primary font-medium`）；顶部 `56px`（`h-14`）精简顶栏，居中放 `⌘K` 全局快捷跳转/搜索条，右侧放浅/深主题一键切换、通知铃铛、「使用帮助」与「Atlas 智能体 ⌘K」。
- **Quick App Tiles（工作台常用业务应用）**：6 格圆角方形彩标磁贴（蓝/绿/天蓝/琥珀/青绿/中性），支持一秒直达「发起申请」对应单据。
- **AI Agent Slide-Over Drawer**：默认收起让主画布占满 100% 宽度，按需从右侧滑出（`440px`），自带 `办事助手 / 制度问答 / 配置助手` 分段胶囊、结构化草稿卡片与深浅双主题输入区。

## 5. Layout Principles

- **Classic Full-Width App Shell**：`228px` 可折叠左侧栏 + `56px` 顶栏 + 100% 全宽主画布（智能体以右侧滑出抽屉按需唤起，不常驻挤占主业务视图）。
- **Spacing Grid**：严格基于 `4px` 刻度（`4 / 8 / 12 / 16 / 20 / 24px`），主画布外边距桌面端 `24px`（`lg:p-6`）、小屏 `16px`（`p-4`）。
- **ECharts Dual-Theme Sync**：所有图表通过 `getDesignTokens(theme)` 动态绑定坐标轴、网格线、图例与悬浮提示配色，切换主题零闪烁。

## 6. Design System Notes for Stitch Generation

- **Light Prompt Keyword**：`"Modern Chinese collaborative enterprise SaaS inspired by Feishu and Jiandaoyun, airy #F5F6F8 canvas, crisp #FFFFFF cards with 1px #E5E6EB hairline borders, #3370FF business blue primary CTA, soft #EBF1FF tinted active sidebar pills, colorful squircle quick-app launcher tiles, slim 56px top bar with theme toggle, full-width canvas."`
- **Dark Prompt Keyword**：`"Comfortable Feishu-style dark enterprise workspace on #141517 charcoal canvas, #1F2125 elevated cards and sidebar, #2E3138 subtle hairline borders, #4E83FD softened blue primary CTA, translucent blue active sidebar pills, dark surface inputs with zero harsh white boxes, elevated 420px right slide-over AI assistant drawer."`
