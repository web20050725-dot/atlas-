---
name: Atlas Enterprise Platform
colors:
  background: '#f5f7fb'
  on-background: '#111827'
  surface: '#ffffff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f5f7fb'
  surface-container: '#f3f4f6'
  surface-container-high: '#e5e7eb'
  on-surface: '#111827'
  on-surface-variant: '#4b5563'
  outline: '#9ca3af'
  outline-variant: '#e5e7eb'
  primary: '#2f6bff'
  on-primary: '#ffffff'
  primary-container: '#e8efff'
  on-primary-container: '#1d4ed8'
  secondary: '#4b5563'
  on-secondary: '#ffffff'
  secondary-container: '#f3f4f6'
  on-secondary-container: '#111827'
  error: '#dc2626'
  on-error: '#ffffff'
  error-container: '#fee2e2'
  on-error-container: '#991b1b'
typography:
  headline-lg:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
    letterSpacing: -0.025em
  title-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: '600'
    lineHeight: 24px
    letterSpacing: 0em
  body-base:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
    letterSpacing: 0em
  body-medium:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: '500'
    lineHeight: 20px
    letterSpacing: 0em
  caption-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 16px
    letterSpacing: 0em
  label-overline:
    fontFamily: Inter
    fontSize: 11px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: 0.05em
rounded:
  sm: 6px
  DEFAULT: 10px
  md: 10px
  lg: 14px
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

> 本规范提取自 `apps/web`（`tailwind.config.ts`、`src/design/tokens.ts`、`src/styles/globals.css`、`src/components/ui/*`、`src/app/layout/AppLayout.tsx`）。其中 `primary-container`、`on-primary-container`、`error-container`、`on-error-container` 为适配 `DESIGN.md` 规范补充的语义派生色，其余均为代码库实测参数。

## 1. Visual Theme & Atmosphere

Atlas 是一套面向企业一体化管理与智能体协同的桌面优先工作台，整体视觉气质强调**冷静、清晰、高信息密度但克制留白**。页面以微凉的浅灰蓝画布（`#F5F7FB`）作为底层承载，将纯白（`#FFFFFF`）卡片与工作区稳妥地托举出来，形成低疲劳度、适合长时间办公的专业 SaaS 质感。

交互与层级表达克制而精准：主品牌色电光钴蓝（`#2F6BFF`）仅用于核心行动按钮、当前激活导航与聚焦环，其余视觉结构完全依赖 `1px` 细冷灰描边（`#E5E7EB`）与极轻的环境弥散阴影（`0 8px 24px rgba(17, 24, 39, 0.06)`），避免重渐变或过度装饰。

## 2. Color Palette & Roles

### Primary Foundation
- **Cool Mist Canvas** (`#F5F7FB`, `--atlas-canvas`) — 全局应用底层画布背景，降低纯白大面积眩光。
- **Pure Paper White** (`#FFFFFF`, `--atlas-surface`) — 侧边栏、顶栏、业务卡片、表单输入框与抽屉表面色。
- **Soft Cool Cloud** (`#F3F4F6`, `--atlas-muted`) — 次要按钮填充、悬停底色、头像占位与键盘快捷键标签底色。
- **Hairline Cool Border** (`#E5E7EB`, `--atlas-line`) — 全局默认边框、分割线与卡片描边。

### Accent & Interactive
- **Electric Cobalt Blue** (`#2F6BFF`, `--atlas-primary`) — 品牌主色、主要 CTA 按钮、侧边栏激活项背景、智能体悬浮球及键盘聚焦环（Focus Ring）。
- **Pure White on Primary** (`#FFFFFF`, `--atlas-primary-foreground`) — 主色背景上的文字与图标色。
- **Soft Cobalt Tint** (`#E8EFFF`, 派生语义色) — 主色浅底容器，适合选中态轻高亮或信息提示底色。

### Typography & Text Hierarchy
- **Deep Charcoal Ink** (`#111827`, `--atlas-ink`) — 一级正文、页面主标题、卡片标题与核心指标数值。
- **Slate Secondary Ink** (`#4B5563`, `--atlas-ink-2`) — 副标题、描述文案、非激活导航项与次级标签。
- **Muted Pewter Ink** (`#9CA3AF`, `--atlas-ink-3`) — 占位符（Placeholder）、元信息、时间戳与导航分组眉标。

### Functional States
- **Emerald Signal Green** (`#16A34A`, `--atlas-success`) — 成功状态、在线指标与正向校验。
- **Amber Caution** (`#D97706`, `--atlas-warning`) — 告警状态、待处理提醒与风险提示。
- **Crimson Alert Red** (`#DC2626`, `--atlas-danger`) — 危险操作按钮、错误反馈与阻断校验。

## 3. Typography Rules

### Hierarchy & Weights
字体栈统一为 `Inter, 'PingFang SC', 'Microsoft YaHei', sans-serif`，并启用抗锯齿（`antialiased`）；所有报表、金额、统计数字均附加 `.num`（`font-variant-numeric: tabular-nums`）确保纵向对齐。

| Role | Size | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Page Title (`H1`) | `24px` (`1.5rem`) | `600` (Semibold) | `32px` | `PageHeader` 页面主标题，配紧凑字距 `tracking-tight` |
| Card Title (`H3`) | `16px` (`1rem`) | `600` (Semibold) | `24px` | `CardTitle` 模块卡片与弹窗标题 |
| Body / Control | `14px` (`0.875rem`) | `400` / `500` | `20px` | 正文、导航项、按钮、输入框与表格单元格 |
| Caption / Meta | `12px` (`0.75rem`) | `400` (Regular) | `16px` | 辅助说明、顶栏版本元信息、用户工号 |
| Group Overline | `11px` | `500` (Medium) | `16px` | 侧边栏模块分组标题，大写并配 `tracking-wider` |

### Spacing Principles
- 标题与副描述之间采用 `4px`（`space-y-1` / `gap-1`）的紧凑纵向配对；
- 卡片内部区块采用 `20px`（`p-5`）统一内边距，标题与内容间距通过 `CardContent` 的 `pt-0` 保持自然衔接。

## 4. Component Stylings

### Buttons
- **Shape**：统一使用 `10px` 控件圆角（`rounded-control`），传达现代、克制的工具感。
- **Variants**：
  - `primary`：`#2F6BFF` 实心底 + 白字，悬停 `opacity-90`。
  - `secondary`：`#F3F4F6` 浅灰底 + `#111827` 深字，悬停 `opacity-80`。
  - `outline`：`1px` `#E5E7EB` 描边 + 纯白底 + `#111827` 深字，悬停切换 `#F3F4F6`。
  - `ghost`：透明底 + `#4B5563` 文字，悬停切换 `#F3F4F6` 与 `#111827`。
  - `danger`：`#DC2626` 实心底 + 白字，悬停 `opacity-90`。
- **Sizes & States**：`sm` (`32px`) / `md` (`40px`, 默认) / `lg` (`44px`)；键盘聚焦统一显示 `2px` 主色外环（`ring-2 ring-primary ring-offset-2`），禁用态 `opacity-50`。

### Cards & Containers
- **Shape & Surface**：纯白底（`#FFFFFF`）、`14px` 卡片圆角（`rounded-card`）、`1px` 冷灰描边（`#E5E7EB`）配合柔和卡片阴影 `0 8px 24px rgba(17, 24, 39, 0.06)`。
- **Padding**：`CardHeader` 使用 `p-5`，`CardContent` 使用 `p-5 pt-0`，确保数据表格与统计图表呼吸感一致。

### Navigation
- **Sidebar**：左侧固定可折叠导航栏，展开宽 `240px`，折叠宽 `76px`；顶部 `64px` 品牌区展示 `36×36px` 主色圆角徽标与平台名，底部展示当前用户头像、姓名/工号与退出按钮。
- **Active State**：激活菜单项采用整块主色填充（`#2F6BFF`）配白字；非激活项为 `#4B5563`，悬停切换 `#F3F4F6`。
- **Top Header**：高 `64px`（`h-16`），纯白底加底部分割线，左侧放侧栏折叠按钮与当前模块标题，右侧放通知铃铛、环境元信息与 `⌘K` 智能体入口按钮。

### Inputs & Forms
- **Control**：高度 `40px`（`h-10`）、`10px` 圆角（`rounded-control`）、`1px` `#E5E7EB` 边框、纯白底、`12px` 水平内边距，占位符使用 `#9CA3AF`。
- **Focus & Disabled**：聚焦显示 `2px` 主色环（`ring-2 ring-primary`）；禁用态 `opacity-50` 且禁用指针事件。

### Domain-Specific Components
- **PageHeader**：左上标题 + 描述、右上操作按钮组，支持小屏自动换行（`flex-wrap justify-between gap-4`）。
- **AI Agent Floating Ball & Drawer**：右下角固定悬浮胶囊按钮（`bottom-6 right-6`, `h-12`, `rounded-full`, `bg-primary`, `shadow-xl`），点击或按 `⌘K` / `Ctrl+K` 唤起右侧智能体协同抽屉。

## 5. Layout Principles

### Grid & Structure
- **App Shell**：经典企业 SaaS 左右分栏（`flex min-h-screen bg-canvas`），左侧可折叠导航栏（`240px` / `76px`）+ 右侧纵向弹性主区域（`64px` 顶栏 + 自适应内容区）。
- **Data Visualization**：图表与 Canvas 组件通过 `src/design/tokens.ts` 共享与 CSS 变量完全一致的色值、圆角与阴影，保证业务卡片与 ECharts 视觉统一。

### Whitespace Strategy
- 基于 `4px` 基础网格（`4 / 8 / 12 / 16 / 20 / 24px`）。
- 主内容区外边距在中小屏为 `16px`（`p-4`），桌面宽屏（`lg` 及以上）为 `24px`（`p-6`）；侧栏导航分组间距 `20px`（`space-y-5`）。

### Alignment & Visual Balance
- 全局采用左对齐阅读流，标题区与操作区左右两端对齐；表格与 KPI 数字统一使用等宽数字（`.num`）以维持列间视觉平衡。

### Responsive Behavior & Touch
- 以桌面工作台为主，兼顾平板与窄屏适配：顶栏次要元信息按 `sm` / `md` / `lg` 渐进显示，侧边栏支持一键折叠释放横向空间；常规控件高度 `40px` 兼顾键鼠精准操作与触控容错。

## 6. Design System Notes for Stitch Generation

### Language to Use
生成 Atlas 新页面时，描述风格为：**"Clean, calm enterprise SaaS workspace with a cool mist gray canvas, crisp white elevated cards, hairline cool-gray borders, and electric cobalt blue strictly reserved for primary actions and active navigation."**

### Color References
- Canvas background: Cool Mist Canvas (`#F5F7FB`)
- Card & shell surface: Pure Paper White (`#FFFFFF`) with Hairline Cool Border (`#E5E7EB`)
- Primary action & active state: Electric Cobalt Blue (`#2F6BFF`) with white text (`#FFFFFF`)
- Text hierarchy: Deep Charcoal Ink (`#111827`), Slate Secondary Ink (`#4B5563`), Muted Pewter Ink (`#9CA3AF`)
- Semantic status: Emerald (`#16A34A`), Amber (`#D97706`), Crimson (`#DC2626`)

### Component Prompts
- **Dashboard Overview Screen**: "Enterprise operations dashboard inside a 240px white left sidebar and 64px top header shell on a `#F5F7FB` cool mist canvas. Top page header with semibold 24px title and `#2F6BFF` primary CTA button (10px radius). Below, a 4-column KPI card row and data table card with `#FFFFFF` surfaces, 14px corners, 1px `#E5E7EB` borders, subtle soft shadow, and tabular numerals."
- **Form / Detail Drawer**: "Right-side white slide-over panel with 1px `#E5E7EB` left border, 40px height inputs with 10px rounded corners, `#9CA3AF` placeholders, and sticky footer containing ghost cancel button and `#2F6BFF` primary submit button."

### Incremental Iteration
- 每次迭代新页面或新模块时，保持 `AppLayout` 壳层（`240px` 侧栏 + `64px` 顶栏）与 `PageHeader` 结构不变，仅在主画布区域内组织卡片、表格或抽屉。
- 新增语义色或图表色板前，需先检查是否可由现有 12 个基础 Token 派生，避免引入与冷灰蓝体系冲突的高饱和装饰色。
