# 本地基础设施

仓库根目录的 Compose 入口加载本目录的服务定义。在 Windows 本地提供 MySQL、Redis、Prometheus 和 Grafana，生产部署使用独立的 Compose 文件。[本地入口](../../compose.yaml) · [服务定义](compose.yaml) · [生产部署](../../deploy/README.md)

## 启动与停止

在仓库根目录执行。首次使用时，从模板创建本地配置。

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
docker compose up -d mysql redis
```

需要监控时运行 `docker compose up -d prometheus grafana`。要一次启动全部四项服务，运行 `docker compose up -d`。查看状态用 `docker compose ps`，跟踪某个服务用 `docker compose logs -f mysql`。结束后运行 `docker compose down`。

## 服务与数据

在仓库根目录的 `.env` 中设置 `DOCKER_DATA_DIR=A:/development/Docker/data`。四个服务各自使用该目录下的一个子目录。已有 `.env` 缺少此项时，请填入当前数据所在的根目录。

更换目录前先运行 `docker compose down`，将需要保留的数据子目录完整复制到新位置，再修改 `DOCKER_DATA_DIR` 并启动所需服务。Compose 不会自动迁移数据。确认数据正常后再清理旧目录。

| 服务 | 默认本机端口 | 数据子目录 | 用途 |
| --- | --- | --- | --- |
| MySQL | 3306 | `mysql/` | 业务数据库 |
| Redis | 6379 | `redis/` | 热行情缓存 |
| Prometheus | 9090 | `prometheus/` | 抓取后端指标、计算告警规则 |
| Grafana | 3000 | `grafana/` | 查询指标、查看预置看板 |

抓取目标、规则和看板由本目录下的 `observability/` 提供。本地 Prometheus 计算告警，生产通知由部署侧 Alertmanager 投递。[指标与看板](../../docs/backend/OBSERVABILITY.md) · [生产告警与备份](../../deploy/README.md#数据备份和监控)

## 后端连接配置

本地开发直接使用 MySQL 的 `root`，端口默认只绑定 `127.0.0.1`。首次启动空数据目录时，MySQL 按仓库根目录 `.env` 中的 `MYSQL_DATABASE` 创建业务库，并用 `MYSQL_ROOT_PASSWORD` 设置 root 密码。生产部署继续使用独立业务账号。

后端默认用户名为 `root`。如果 IDE 或启动环境仍指定了 `trade`，请删除该用户名覆盖或改成 `root`。后端不会自动加载 Compose 的 `.env`，请在启动环境中填入对应的密码。[Compose 配置模板](../../.env.example) · [后端启动说明](../README.md#快速启动)

```text
SPRING_DATASOURCE_URL=jdbc:mysql://127.0.0.1:3306/trade_system
SPRING_DATASOURCE_USERNAME=root
SPRING_DATASOURCE_PASSWORD=<MYSQL_ROOT_PASSWORD>
SPRING_DATA_REDIS_HOST=127.0.0.1
SPRING_DATA_REDIS_PORT=6379
SPRING_DATA_REDIS_PASSWORD=<REDIS_PASSWORD>
```

已有数据目录会保留原账号和密码。重建容器不会删除旧账号或重设 root 密码。切换前先确认本机能用 root 连接业务库，确认旧账号无人使用后再删除。无需清空数据目录。
