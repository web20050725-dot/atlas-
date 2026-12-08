# WP-27 E2E 基线记录

日期：2026-12-08
状态：进行中（仅完成前端交互基线）

## 1. 运行方式

```bash
pnpm test:e2e
```

- 配置：仓库根 `playwright.config.ts`，测试目录 `tests/e2e`。
- 启动：Playwright 以 `VITE_USE_MOCK=true` 启动 `apps/web`，无需后端、PostgreSQL、Redis 或 Docker。
- 浏览器：Chromium；电脑端 1440×960，H5 使用 Pixel 7 设备参数。
- 失败留痕：`test-results/` 下的截图、视频与 trace；HTML 报告写入 `tests/e2e/.report/`。

## 2. 覆盖与结果

| 编号 | 场景 | 断言要点 | 结果 |
|---|---|---|---|
| E2E-D01 | 错误密码与被拦截，正确登录 | 错误提示、`/login` 停留、登录后 `/dashboard` 与工作台指标 | 通过 |
| E2E-D02 | 待办列表 → 详情 → 通过 | 列表行、详情节点、审批意见、返回列表与成功提示 | 通过 |
| E2E-D03 | 配置版本发布 | 待审批变更集、发布按钮、成功提示 | 通过 |
| E2E-D04 | 配置对话生成并发布变更集 | 配置上下文、未发布卡片、影响记录、确认发布、已发布卡片 | 通过 |
| E2E-D05 | 运行监控页 | 在线用户、离线授权、立即备份入口 | 通过 |
| E2E-H01 | H5 一次性短链通过待办 | 待办标题、当前节点、审批意见、已通过状态 | 通过 |
| E2E-H02 | 无效短链 | 失效提示与一次性有效期说明 | 通过 |

执行结果：`7 passed (13.1s)`。

## 3. 本次补齐的测试支撑

- 根 `playwright.config.ts` 增加电脑端与 H5 两个 project，统一失败截图/视频/trace。
- `tests/e2e/support.ts` 统一走真实登录表单，不绕过路由守卫。
- MSW 登录态写入 `localStorage`，页面刷新后仍保持会话；登出清除，避免 E2E 中 `page.goto` 造成假 401。
- MSW 增加 `/api/v1/channels/h5/:token` 与 `/act` 处理器，H5 短链可在无后端时验证通过/失效分支。
- 智能体输入框发送按钮补充 `aria-label="发送消息"`，可被辅助技术和 E2E 稳定定位。

## 4. 明确边界

本记录只证明 React 交互与 MSW 契约，**不是**部署态验收：

- 未连接真实 PostgreSQL、Redis、MinIO、OpenClaw Gateway 与微信。
- 未执行 `OPS-T01`、`OPS-T02`、`OPS-T05`、`SEC-T10` 容器级验收。
- 未执行 16 号文档全量用例与 10 万记录 / 30 RPS 压测。
- 小程序 E2E 归 WP-19。

上述剩余项需在 WP-27 验收机完成并另出验收报告；在此之前 WP-27 不能标记完成。
