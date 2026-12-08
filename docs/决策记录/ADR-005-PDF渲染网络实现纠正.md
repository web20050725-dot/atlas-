# ADR-005 PDF 渲染网络实现纠正

- 状态：已接受
- 日期：2026-12-08
- 提出者：Atlas 实现智能体

## 背景

WP-26 初版生产编排把 `atlas-pdf` 放入共享的 `atlas_internal` 网络并监听 `8080`，与既有决策 [ADR-002](ADR-002-安全边界与运行时约束收紧.md)、[02-技术架构](../02-技术架构.md) 和 [07-元数据与表单引擎](../07-元数据与表单引擎.md) 冲突：PDF 沙箱必须使用专用 `atlas_pdf_net`（`internal: true`，仅 `atlas-server` 可达）并监听 `3100`。这是实现偏差，不是新的架构选择。

## 候选方案与权衡

1. **保持共享 `atlas_internal` + 8080**：改动小，但违背已定安全边界，PDF 容器可访问数据库/Redis/MinIO 的网络命名空间，不采纳。
2. **改为 `network_mode: none`**：隔离更强，但 `atlas-server` 无法访问渲染服务，违背 ADR-002 明确禁止的做法，不采纳。
3. **单独 `atlas_pdf_net` + 3100**：保持既有契约，PDF 仅与 `atlas-server` 互通，无外网、无宿主挂载，采纳。

## 决策

- 新增 `atlas_pdf_net`（`driver: bridge`、`internal: true`）；`atlas-pdf` 只加入该网络，`atlas-server` 同时加入 `atlas_internal` 与 `atlas_pdf_net`。
- `atlas-pdf` 固定监听 `3100`；`PDF_RENDER_URL` 使用 `http://atlas-pdf:3100`。
- PDF 容器继续强制 `read_only: true`、`tmpfs: [/tmp, /home/atlas]`、`HOME=/tmp`、`cap_drop: [ALL]`、`pids_limit: 128`、`mem_limit: 1g`、`shm_size: 256m`，不发布宿主端口、不挂载宿主文件。
- WP-26 契约测试增加专用网络、3100 端口与 PDF 请求白名单断言；文档 14/15/16 与 README 同步。

## 影响（需同步更新的文档与工作包编号）

- [02-技术架构](../02-技术架构.md)、[07-元数据与表单引擎](../07-元数据与表单引擎.md)：无需改契约，已与实现一致。
- [14-私有化部署与运维](../14-私有化部署与运维.md)、[15-安全规范](../15-安全规范.md)、[16-测试与验收](../16-测试与验收.md)：同步专用网络与端口。
- WP-26：实现纠正完成；真实 `SEC-T10` 容器隔离验收和 `OPS-T01/02/05` 真机验收仍需在具备 Docker 的 Linux 验收机执行，归 WP-27 记录结果。
