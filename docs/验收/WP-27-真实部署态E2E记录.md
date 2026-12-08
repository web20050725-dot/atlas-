# WP-27 真实部署态 E2E 记录

- 执行时间：2026-12-08
- 环境：Colima Linux VM，`/opt/atlas` 离线安装栈，宿主入口 `http://127.0.0.1`
- 配置：8 个容器全部运行，`/api/v1/healthz` 返回 200
- 自动化入口：`npx playwright test -c playwright.deployed.config.ts`
- 用例文件：`tests/e2e/deployed.spec.ts`

## 执行结果

```text
Running 1 test using 1 worker
✓ 真实部署态：员工发起 → 管理员工作台/待办/审批 → 配置与运维页面 (2.6s)
1 passed (3.3s)
```

## 覆盖链路

1. 员工账号 `worker01` 经真实登录接口取得会话与 CSRF。
2. 员工调用 `POST /api/v1/records/office_ticket` 创建并提交内部工单。
3. 流程进入“服务台派单”，任务分配给绑定 `service_desk` 角色的管理员。
4. 管理员在真实登录页登录，进入工作台；`GET /api/v1/dashboard/summary` 正常返回，无“工作台数据加载失败”。
5. “我的待办”显示该工单；进入详情，加载 `GET /api/v1/flow/tasks/:id`，展示字段、审批轨迹与必填办理字段。
6. 管理员填写处理人、截止时间与审批意见，点击“通过”；`POST /api/v1/flow/tasks/:id/approve` 返回 200，页面回到待办列表，任务消失。
7. 依次打开 `/system/changesets`、`/system/channels`、`/system/ops`，页面均正常渲染。

## 证据

- `docs/验收/screenshots-deployed/01-dashboard.png`
- `docs/验收/screenshots-deployed/02-tasks.png`
- `docs/验收/screenshots-deployed/03-task-detail.png`
- `docs/验收/screenshots-deployed/04-changesets.png`
- `docs/验收/screenshots-deployed/05-channels.png`
- `docs/验收/screenshots-deployed/06-system-ops.png`
- `playwright-report/deployed/`（HTML 报告）
- `test-results/`（失败重跑时保留 trace/video，通过后不生成）

## 本轮修复的真实契约缺口

- 工作台 `GET /api/v1/dashboard/summary` 首次实现并修复原生 SQL 时间字段字符串化导致的 500。
- 待办列表与详情统一为前端 `TodoTask` 契约；新增 `GET /api/v1/flow/tasks/:id`。
- 审批/驳回接口返回处理后的任务视图，而不是流程实例。
- 详情页支持渲染流程节点 `requiredFields` 并以 `formPatch` 提交，解决“服务台派单”必填处理人/截止时间无法在 UI 办理的问题。
- 模板 `permissions.actions` 中的 `write` 在编译时展开为 `create/update/delete`，修复所有业务模板“可写但不可新建”的系统性缺陷。
