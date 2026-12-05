# 越聊服务器部署、升级与回滚

适用场景：你已有 Linux 服务器，原目录名是 `yueliao-source`，站点通过反向代理对外提供 HTTPS。ZIP 是源码包，不包含你的生产数据库和密钥。建议**上传到新目录，先试运行，再切换**。不要解压覆盖旧目录，也不要把旧 v14 修复 ZIP 套在 v18 数据库上。

## 1. 找到当前发布和真实数据库

在服务器终端确认 `node -v` 至少为 22。记下旧服务的启动命令、运行用户、监听端口、代理连接目标、环境变量保存位置。使用宝塔等面板的，就在现有 Node 项目配置中抄下这些值（不要把密钥截图发给别人）。

数据库路径以旧服务实际 `DB_PATH` 为准；如果从未配置，默认是旧项目的 `server/data/yueliao.db`。不要猜路径。SQLite 同时可能存在 `-wal`、`-shm` 文件；运行期间不能只用 `cp` 拷主文件来做可靠备份。

## 2. 按新目录解压并构建

示例假设 `/srv/yueliao` 是你的发布位置。替换路径和 ZIP 名称；如果 ZIP 有自己的顶层目录，用其中拥有 `package.json` 的那一层。

```bash
mkdir -p /srv/yueliao/releases/new
unzip ~/YueLiao-release.zip -d /srv/yueliao/releases/new
cd /srv/yueliao/releases/new           # 必须能看到 package.json 和 drizzle/
npm run install:all                    # 按前后端锁文件安装
npm run check:fields
npm run typecheck
npm run build
```

生产配置单独保管，建议 `600` 权限，只允许运行服务的账号读取。旧 `.env` 先备份，再按新 `.env.example` 核对。以前在 App 设置里保存的 LiveKit/转写凭据请在提供商后台确认并配置到服务端环境，不要把凭据粘进代码。LiveKit URL、API Key、Secret 必须来自同一项目。

若使用 OpenRouter，配置 `.env.example` 中的服务端变量；重启后在「设置 → 高级设置 → 诊断工具 → 服务状态」确认。使用外部通道之前，应明确告知用户待译文字会发给配置的服务商；没有改线上实际通道前，不要用仓库里的默认配置推断当前路由。

## 3. 先用旧库备份副本做试运行

以下用 SQLite CLI 创建**一致快照**，不改变原库。备份目录不能通过 Web 访问。电脑没有安装 `sqlite3` CLI 的话，可用你服务器面板支持的数据库快照方式；不要把运行中的主文件单独复制。

```bash
OLD_DB=/实际旧数据库绝对路径/yueliao.db
BACKUP_DIR=/srv/yueliao/backups
umask 077
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
sqlite3 "$OLD_DB" ".backup '$BACKUP_DIR/staging-$STAMP.db'"
sqlite3 "$BACKUP_DIR/staging-$STAMP.db" 'PRAGMA quick_check;'
```

先把这份备份另外复制为测试库，备份原件不动。测试时不向线上数据写入；真实供应商验收使用测试账号及测试凭据。

```bash
cp "$BACKUP_DIR/staging-$STAMP.db" "$BACKUP_DIR/test-$STAMP.db"
HOST=127.0.0.1 PORT=3101 DB_PATH="$BACKUP_DIR/test-$STAMP.db" APP_BUILD=staging node server/dist/host.js
# 另开终端：
curl -fsS http://127.0.0.1:3101/api/health
```

期望看到 `ok:true`、`clientBuilt:true`，构建名是 `staging`。健康页只用于这份库的启动检查，不代表真实服务链路通过。 若启动报迁移历史不一致，立即停止。此错误可能表示此前安装过另一条源码线（包括不同的 0016）；保留库和日志，别删迁移表、改 hash、重编号或覆盖旧库。

## 4. 正式切换

1. 先确认测试备份已通过，再安排短维护窗口。在面板停旧服务，使其不再写库。
2. 重新对旧库做一次带时间的新备份，运行 `PRAGMA quick_check;`。把这份最终备份另复制到用于新服务的持久目录，如 `/srv/yueliao/data/yueliao-release.db`；新服务的 `DB_PATH` 指向**那份新路径**，不要指回旧库。旧服务和旧库保持原样，以便回滚。
3. 在现有 Node 服务、systemd 或面板设置中，把工作目录及启动命令指向新目录：`node server/dist/host.js`。用原代理端口（示例 `3001`），或者先用新端口并修改代理 upstream。设置 `NODE_ENV=production`、`APP_ORIGIN=https://yueliao.eu.cc`（换成实际公网域名，不带斜杠）、`APP_BUILD=实际发布标识`。代理和应用在同一服务器时，建议 `HOST=127.0.0.1`。
4. 反向代理必须让外部浏览器用 **同一个 HTTPS 域名**访问网页和 `/actions`。保留 Session Cookie；不要缓存 `/actions` 或 `/api/health`，不要把 Node 端口直接暴露到互联网。若公网到服务器经 Cloudflare，仍建议验证 HTTPS 和源站代理配置。
5. 先测本地健康页，再测公网健康页。登录验证请浏览器无痕开两个账号，语音/视频双方实测，再恢复公开入口。

只有清楚代理链且 Node 不能被公网绕过时，才设 `TRUST_PROXY_HOPS`；否则保持默认 0。单层同机 Nginx 可使用 `TRUST_PROXY_HOPS=1`，同时要用可信值覆写转发头，不把客户端自行提供的值当作真实 IP。Cloudflare/CDN 在 Nginx 前面时，按自己的代理链配置可信代理，不能照搬 IP 配置。下面只示意同机代理路由，在现有 HTTPS 虚拟主机内配置，不要覆盖已有 TLS/域名配置：

```nginx
location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

## 5. 升级后确认

- 健康接口：`curl -fsS https://你的域名/api/health`。
- 页面开不了：先看 `clientBuilt`、代理端口及日志，不要手动删 SQLite。
- 登录循环：检查准确的 `APP_ORIGIN`、HTTPS、反代未剥离 Cookie，Telegram 实际回调已在 BotFather 允许。升级后原浏览器可能需要用原账号重新登录一次。
- 通话：A→B，B 接起后双方确认听见/看见；A 或 B 任一端挂断，另一端正常退出；第三个账号 C 不应该收到不相关来电。分别用手机测试语音和视频。网页关闭或锁屏后不是后台来电验收。
- 检查旧记录：V18 无法可靠判断归属的历史记录应保留而不是分给任一账号。如果升级后旧共享列表不显示，不要用旧包覆盖、也不要清库。

## 6. 回滚

停止新服务；把代理端口/项目运行目录/环境恢复为旧服务与**旧数据库**，再启动旧服务。切回之前先把新版本的数据库另行备份；切换后新版本期间产生的写入只在新库，不会自动回灌旧库。**不要把新版已经迁移的数据库直接交给旧代码，也不要用测试库覆盖生产。**
