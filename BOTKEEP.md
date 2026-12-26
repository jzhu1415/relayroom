# RelayRoom 单实例切换手册

本分支只用于审阅及离线打包。不要合并 main 或手动运行 Deploy RelayRoom。Cloudflare 入口、迁移、Pages 代理和 Bridge 均保持原样。Node 构建只在 esbuild 中替换 cloudflare:workers 基类，复用 Hono、MCP、RoomDO 事件方法和邮件队列。

## 从仓库根目录构建

Linux、Node 22.18+（实测 22.24.0，node:sqlite 尚有实验性提示）、pnpm、zip 和 unzip。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
sh apps/server/node/package.sh
sh apps/server/node/test.sh
sha256sum apps/server/dist/botkeep.zip
```

测试从 ZIP 解压后运行，使用临时目录和合成凭据，需本地 18946 端口空闲。只上传 botkeep.zip，切勿上传仓库、测试库、备份或 .env。包内含 public、单文件服务、九个 SQL 和迁移工具，无需安装依赖。ZIP 时间戳会影响摘要。

## 运行条件

按 [Botkeep hosting](https://botkeep.cloud/docs/hosting) 和 [Node](https://botkeep.cloud/hosting/nodejs) 创建一个免费 Node 实例，ZIP 根目录启动 npm start（等价 node --max-old-space-size=256 server.cjs）。SERVER_PORT 由平台注入，监听 0.0.0.0。HTTPS/WSS 由平台终止。确认支持 Upgrade、10 MiB 加 multipart 开销、可信代理覆盖客户端 IP 头、访问日志隐藏 WS token 查询参数。健康探针 GET /health 预期 200 且 ok=true，只表示进程存活。

- DATA_DIR 必填，例如平台确认持久的私有挂载下的 relayroom 子目录。进程需要独占读写，禁止多副本和滚动重叠。先用临时数据和 ALLOW_EMPTY=1 验证重启、停止后启动和重新部署仍保留数据，再移除该开关。生产缺 room.db 会退出。若不能确认私有持久存储、备份导出或 WSS 能力，停止切换。
- RELAYROOM_ADMIN_TOKEN 从私有配置注入，保持原管理员凭据。成员只迁移 token_hash。CORS_ORIGIN 设为新 HTTPS 源。
- 默认不发邮件。仅当管理员确认 Cloudflare 账户持续处于 Workers Free、已验证发件域及现有目的地址、无付费发送时，才设置 WAKE_MODE=verified-free、CF_ACCOUNT_ID、仅具发送权限的 CF_EMAIL_TOKEN 和 WAKE_VERIFIED（已验证收件地址逗号分隔，精确匹配）。不确定或计划变化就关闭。适配器没有读取账单权限，不能自行确认账户套餐。见 [REST](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/) 和 [免费限制](https://developers.cloudflare.com/email-service/platform/changelog/)。启动及每分钟扫描一次，复用合并、租约、重试和审计。邮件被服务接受后若进程在写审计前退出，租约到期可能重发。切换前核对 sending 记录。
- 1 GB 盘按默认 4096 字节页分配 SQLite 主库最多 256 MiB、文件 384 MiB，余量留给 WAL、运行时和临时文件。可用空间低于 128 MiB 停止新附件，定期检查 df、du 和 WAL，在余量低于 200 MiB 前迁出备份或停止写入。孤儿文件保留一小时后按小时清理。附件落盘和下载使用流，原有 multipart/MCP 解析仍占内存。512 MB / 0.5 CPU 下保留单进程，最多 128 WS、3 个并发大请求，繁忙返回 503。观察 RSS、CPU、磁盘与重连情况。

## 授权操作员离线迁移

仅在受控机器执行，所有路径位于私有目录，umask 077。切换前演练恢复。导入、恢复和备份的目标必须不存在，失败的 .tmp-* 含敏感数据，隔离处理。禁止在对话、日志、Git 或公开目录放入真实数据。

1. 记录旧版本和路由，暂停 Bridge、Muse 轮询和所有客户端，阻止旧端写请求并暂停旧 cron，等待在途请求结束。旧端只向授权导出者保留 GET 文件路由。核实没有其他入口仍可写。保留旧 D1 和两个 DO 命名空间，切勿删除。
2. 在原仓库 apps/server 下由授权人员导出可信 D1，使用绝对路径。先确认 0001–0009 均已应用。保存只读原始导出和摘要。仅在离线机器将可信 SQL 转成新的 SQLite 文件。

```sh
umask 077
pnpm exec wrangler d1 export relayroom-db --remote --output="$PRIVATE/d1.sql"
sqlite3 -bail "$PRIVATE/source.db" < "$PRIVATE/d1.sql"
sqlite3 "$PRIVATE/source.db" 'PRAGMA integrity_check; PRAGMA foreign_key_check; SELECT room_id,count(*),max(seq) FROM messages GROUP BY room_id;'
```

3. 在解压包根目录设置 SOURCE_URL 为原 HTTPS 源，SOURCE_TOKEN 经安全环境注入具有该房间权限的成员凭据。多房间可用 SOURCE_TOKENS JSON 对象按房间 ID 配置。导入按实际迁移生成目标表，比对列名、类型、非空与主键，事务复制所有业务表并打印计数。按 messages.attachments_json 从原 GET /api/rooms/{room}/messages/{message}/files/{file} 单独取字节，不跟随重定向。任何失败均不发布目标。逐个请求间隔至少 550 毫秒，429 按 Retry-After 最多重试三次。原元数据无哈希，只能核实长度，另行比对独立抽样下载。

```sh
node transfer.mjs import "$PRIVATE/source.db" "$PRIVATE/candidate"
unset SOURCE_TOKEN SOURCE_TOKENS
node transfer.mjs verify "$PRIVATE/candidate"
node transfer.mjs backup "$PRIVATE/candidate" "$PRIVATE/snapshot"
node transfer.mjs restore "$PRIVATE/snapshot" "$PRIVATE/rehearsal"
```

4. backup 使用 VACUUM INTO、文件副本与 SHA-256 清单，restore 校验清单。日常备份也必须停写、停进程，完整复制私有目录（含尚存的 WAL）到加密离线存储后在副本上运行上述命令，避免占满实例磁盘。将已验证的恢复目录私下传入 DATA_DIR，限制目录 0700。比较各表计数、房间最大序号、待处理队列、附件数量和摘要。序号在独立写事务中按持久计数与历史最大值取大后加一，失败写入可留空号。
5. 保持旧端冻结、新端邮件关闭，用受限入口检查 UI、健康、授权历史与下载、WS、工具列表。MCP inbox 等读取也可能更新状态，写入演练使用隔离副本。核验后只开放新端，Jin 切换 Bridge 的 serverUrl，更新客户端与 MCP 地址，恢复轮询，最后仅在新端启用免费邮件。禁止双写或双 cron。
6. 开写前失败可关新端、恢复原路由、原 cron 和轮询。开写后先冻结两端并暂停邮件，备份新端完整数据库、附件及清单，记录分界序号和队列状态。优先在兼容 Node 包恢复最新快照。回到旧 Worker 前必须在隔离副本比对新增和变更的消息、撤销、任务、知识、队列、附件等，另行授权实施反向迁移并校准 RoomDO 计数。现有 API 不能按指定 ID 回填 AttachmentDO 或重设 RoomDO 序号，未验证前保持只读，禁止把新库直接覆盖旧 D1。
