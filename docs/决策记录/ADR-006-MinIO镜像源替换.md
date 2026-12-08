# ADR-006：MinIO 社区镜像下架后的镜像源替换

- 状态：已接受
- 日期：2026-12-08
- 关联：WP-26、WP-27、`deploy/compose/prod/docker-compose.yml`、`deploy/scripts/build-offline.sh`

## 背景

MinIO 已停止发布社区版预编译镜像。2026-09-11 起 Docker Hub 的 `minio/minio` 与 `minio/mc` 被删除，`quay.io/minio/minio` 对匿名拉取返回 401。继续使用 `minio/minio:latest` 会导致离线包无法构建、`install.sh --offline` 在启动阶段仍然访问外网并失败，直接阻断 WP-27 的真实部署验收。

Atlas 只把 MinIO 当作 S3 兼容对象存储使用，不依赖其控制台或社区版新增能力；文件服务、备份脚本和 S3 客户端均通过标准 S3 API 访问。

## 决策

1. 生产与开发编排的 MinIO 镜像改为可覆盖变量：
   `ATLAS_MINIO_IMAGE`，默认值为 `openebs/minio:RELEASE.2024-12-18T13-15-44Z`。
2. 该镜像由 OpenEBS 社区镜像仓库提供，保留 MinIO 官方镜像的目录布局与 `/usr/bin/minio`、`/usr/bin/mc` 入口；使用固定 release 标签，不使用 `latest`。
3. 离线包构建脚本把该镜像与 `pgvector/pgvector:pg16`、`redis:7-alpine` 一起打入 `images/atlas-images.tar`，保证 `--offline` 安装不再拉取任何外部镜像。
4. 若部署方持有 MinIO 商业版或自建镜像，可在 `.env` 中覆盖 `ATLAS_MINIO_IMAGE`；升级或替换镜像前仍需按 WP-07 变更集流程评估影响。

## 影响与风险

- **供应链风险**：OpenEBS 镜像属于第三方镜像仓库。已通过固定标签和离线包 SHA-256/Ed25519 校验降低替换与篡改风险；正式交付前应在部署方镜像仓库中重新打标并做漏洞扫描。
- **版本冻结**：镜像固定在 2024-12-18 社区版，不再获得上游安全更新。后续应优先迁移到部署方维护的 S3 兼容存储或 MinIO 商业版，并另立 ADR。
- **兼容性**：Atlas 仅使用 S3 API、`mc` 和 `/data` 数据目录，现有备份/恢复脚本不需要修改。
- **离线验收**：`install.sh --offline` 必须在无外网条件下完成镜像加载、8 服务启动和 `/api/v1/healthz` 健康检查。

## 备选方案

- 使用 `quay.io/minio/minio`：当前匿名拉取 401，不可用。
- 使用 RustFS 等新对象存储：会改变已定技术栈，且需要重做备份、权限与兼容性验证，不在本次验收范围。
- 从 MinIO 源码自行构建：可控性最高，但需要引入 Go 构建链和长期维护成本，留作后续供应链加固项。
