# 部署指南

## 系统要求

- **Docker 部署**：Docker 20.10+、Docker Compose 2.0+
- **传统部署**：Node.js 18+、MySQL 5.7+、npm 或 yarn

> 💡 使用宝塔面板部署可参考：[使用宝塔搭建小石榴图文社区完整教程](https://www.sakuraidc.cc/forum-post/3116.html)

---

## Docker 一键部署（推荐）

### 1. 克隆项目

```bash
git clone https://github.com/ZTMYO/XiaoShiLiu
cd XiaoShiLiu
```

### 2. 配置环境变量

Docker 部署只用根目录这一份 `.env`，无需再改 `express-project/.env` 和 `vue3-project/.env`：

```bash
cp .env.docker .env
```

真机部署必须检查的关键项：

```env
# ① 数据库密码
DB_PASSWORD=123456

# ② JWT 密钥
JWT_SECRET=xiaoshiliu_secret_key_2025_docker

# ③ 需要邮箱验证时开启并填写 SMTP（默认关闭）
EMAIL_ENABLED=false
```

> 全部变量及注释见 [.env.docker](../.env.docker)。
> 宿主机端口固定为 8080（前端）、3001（后端）、3307（数据库），需要调整请改 [docker-compose.yml](../docker-compose.yml) 的 `ports` 段，而不是改 `.env`。

### 3. 启动服务

Windows 推荐使用 PowerShell 脚本：

```powershell
.\deploy.ps1            # 启动
.\deploy.ps1 -Build     # 重新构建并启动
.\deploy.ps1 -Seed      # 启动并灌装示例数据
.\deploy.ps1 -Help      # 查看帮助
```

其他平台使用 Docker Compose：

```bash
docker login ghcr.io            # 私有包首次拉取前登录
docker compose pull             # 拉取后端、前端 GHCR 镜像和官方 mysql:8.0
docker compose up -d
docker compose up -d --build    # 本地代码有改动时重新构建并启动
```

> 后端和前端镜像默认使用 `ghcr.io/ZTMYO/xiaoshiliu-{backend,frontend}:master`。在根目录 `.env` 中设置 `IMAGE_TAG=v1.2.3` 可使用对应的版本标签镜像。
> MySQL 使用官方 `mysql:8.0`，首次启动时会自动执行 [init-database.sql](../express-project/scripts/init-database.sql) 初始化数据库，数据持久化在 `mysql_data` 卷中。
> 首次在服务器启动前，可先运行 `docker compose config` 校验编排配置是否合法。

### 4. 访问应用

| 服务 | 地址 |
|---|---|
| 前端界面 | http://localhost:8080 |
| 后端 API | http://localhost:3001 |
| 数据库 | localhost:3307 |

部署到服务器后，把 `localhost` 换成公网 IP 或域名即可访问。数据库端口 3307 **不要**对公网开放，仅允许本机/内网访问更安全。

### 5. 常用命令

```powershell
.\deploy.ps1 -Status    # 查看服务状态
.\deploy.ps1 -Logs      # 查看日志
.\deploy.ps1 -Stop      # 停止服务
.\deploy.ps1 -Clean     # 清理所有数据（谨慎使用）
```

---

## 传统部署

### 1. 环境准备

确保已安装 Node.js 18+、MySQL 5.7+、Git。

### 2. 后端配置

```bash
cd express-project
cp .env.example .env
npm install
```

编辑 `.env`，以下三项必须确认：

```env
DB_PASSWORD=123456                      # 数据库密码
JWT_SECRET=xiaoshiliu_secret_key_2025   # JWT 密钥，生产环境务必更换
CORS_ORIGIN=http://localhost:5173       # 允许跨域的前端地址
```

其余变量（上传策略、邮件、IP 属地、违规词检测等）保持默认即可，变量的完整列表和注释见 [.env.example](../express-project/.env.example)，各项含义见下方「配置说明」。

初始化数据库并启动服务：

```bash
npm run init-db        # 建库建表（全新安装）
npm run generate-data  # 生成示例数据（可选）
npm start              # 启动服务，默认 http://localhost:3001
```

已有数据库升级（新增图片描述、评论 root_id、AI 审核字段与任务表、移除 users.verified、加宽会话令牌字段）：

```bash
npm run migrate-image-description   # 图片描述字段与任务表
npm run migrate-comment-root-id     # 评论 root_id 字段、索引并回填历史回复（幂等）
npm run migrate-ai-audit            # AI 审核摘要字段、举报 ai_status 与 ai_audit_logs（幂等）
npm run migrate-drop-users-verified -- --apply  # 校验后删除遗留的 users.verified 字段（不加 --apply 只预览）
npm run migrate-widen-session-tokens -- --apply  # 将会话表 token、refresh_token 扩为 VARCHAR(512)（不加 --apply 只预览）
```

> 评论 `root_id` 是评论接口的必需字段：升级已有数据库时，务必先执行 `migrate-comment-root-id`，再启动新版本后端；Docker 部署对应命令为 `docker compose exec backend node scripts/migrate-comment-root-id.js`。
>
> AI 审核相关接口依赖 `migrate-ai-audit` 创建/补齐 `ai_audit_logs` 和 `ai_*` 字段；升级后如启用 AI 审核，再执行该迁移。
>
> 认证状态（`verified` / `verified_title`）已统一由 `user_verification` 表派生，后端不再读写 `users.verified`。升级已有数据库时先运行 `npm run migrate-drop-users-verified` 预览校验结果；若提示存在「旧字段已认证但 user_verification 无已通过记录」的用户，先执行 `migrate-audit-to-verification.js` 回填历史认证数据或人工核对，确认无误后再加 `-- --apply` 删除旧字段（确认放弃这些遗留标识时可加 `--force`）。
>
> JWT 访问令牌与刷新令牌都携带唯一 `jti`，长度会增加；管理员用户名较长时 token 可超过旧的 255 字符上限。
>
> 升级已有数据库时，请先执行 `npm run migrate-widen-session-tokens -- --apply`（不加 `--apply` 只预览），把 `user_sessions`、`admin_sessions` 的 `token`、`refresh_token` 字段扩为 `VARCHAR(512)`，再启动带 `jti` 的新版后端。Docker 部署对应命令为 `docker compose exec backend node scripts/migrate-widen-session-tokens.js --apply`。

数据库相关脚本都在 `express-project/scripts/` 下：

- `init-database.js`：建库建表
- `init-database.sql`：纯 SQL 版，可直接在 MySQL 客户端执行
- `migrate-image-description.js`：已有库补图片描述字段/任务表
- `migrate-comment-root-id.js`：已有库补评论 `root_id` 并回填历史回复
- `migrate-ai-audit.js`：已有库补 AI 审核字段与评估记录表
- `migrate-media-urls.js`：旧媒体地址迁移到内容寻址路径
- `migrate-drop-users-verified.js`：校验历史认证数据后删除 `users.verified` 字段
- `migrate-widen-session-tokens.js`：已有库将会话表 `token`、`refresh_token` 加宽为 `VARCHAR(512)`
- `generate-data.js`：生成示例数据
- `update-sample-images.js`：刷新示例图链接

### 3. 前端配置

```bash
cd vue3-project
cp .env.example .env
npm install
npm run dev            # 开发模式，默认 http://localhost:5173
```

生产模式构建与预览：

```bash
npm run build          # 构建到 dist/
npm run preview        # 本地预览，默认 http://localhost:4173
```

前端 `.env` 默认指向 `http://localhost:3001/api`，后端改端口时需同步修改 `VITE_API_BASE_URL`。

### 4. 访问应用

| 服务 | 地址 |
|---|---|
| 前端（开发模式） | http://localhost:5173 |
| 前端（生产预览） | http://localhost:4173 |
| 后端 API | http://localhost:3001 |

---

## 首次登录与管理员账号

项目初始化后自带一个默认管理员账号：

| 项目 | 默认值 |
|---|---|
| 后台登录地址 | `http://你的域名/admin/login` |
| 账号 | `admin` |
| 密码 | `123456` |

> ⚠️ **务必在首次登录后立即修改密码。** 默认密码是公开的，未修改等同于后台完全开放。

修改方式：登录后台后进入「管理员管理」（`/admin/admins`），编辑 `admin` 记录修改密码；也可先新增一个自己的管理员账号，再删除默认 `admin`。

使用示例数据脚本（`npm run generate-data`）时，还会额外生成 `admin2`、`admin3`，密码同为 `123456`，如不需要请一并删除或改密。

---

## 配置说明

### 上传配置

图片上传策略由 `IMAGE_UPLOAD_STRATEGY` 选择，共四种：

| 策略 | 取值 | 说明 | 需要配置的变量 |
|---|---|---|---|
| 本地存储 | `local` | 存到服务器磁盘，路径为 `<LOCAL_UPLOAD_DIR>/<sha256 前2位>/<sha256 第3-4位>/<sha256>/<sha256>.<ext>`（两级哈希分片，避免单目录子目录过多） | `LOCAL_UPLOAD_DIR` |
| 第三方图床 | `imagehost` | 上传到第三方图床（默认） | `IMAGEHOST_API_URL`、`IMAGEHOST_TIMEOUT` |
| Cloudflare R2 | `r2` | 存到 R2 存储桶 | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_ENDPOINT`、`R2_BUCKET_NAME`、`R2_ACCOUNT_ID`、`R2_REGION` |
| 阿里云 OSS | `aliyun` | 存到 OSS 存储桶 | `OSS_REGION`、`OSS_BUCKET_NAME`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET` |

视频上传策略由 `VIDEO_UPLOAD_STRATEGY` 选择，支持 `local`、`r2` 和 `aliyun`（`aliyun` 复用图片的 OSS 变量）。云端与本地使用同一套内容寻址布局：`<sha256 前2位>/<sha256 第3-4位>/<sha256>/<sha256>.<ext>`。文件大小上限由 `IMAGE_MAX_SIZE`（默认 10mb）和 `VIDEO_MAX_SIZE`（默认 100mb）控制。

> 使用 `local` 策略时，图片和视频都以 `/api/media/*` 相对路径返回，由前端同域访问，无需额外配置对外地址。

> ⚠️ 升级提示：旧版本存放在 `uploads/images/`、`uploads/videos/` 下的文件不再被访问。升级后需把旧文件按新布局迁移，或重新上传；旧目录不会自动清理。
>
> 迁移可用 `scripts/migrate-media-urls.js`：先 `npm run migrate-media-urls` 预览（只读，不移动文件、不改库），确认后 `npm run migrate-media-urls -- --apply` 执行（移动文件并改写 `users.avatar`、`post_images.image_url`、`post_videos.video_url`、`post_videos.cover_url`、`comment_images.image_url`）。脚本会自动去重、生成 `<LOCAL_UPLOAD_DIR>/.media-migration-manifest.json` 清单，且可重复执行；`--help` 查看全部参数，外链/未识别的旧地址会写入报告保持原样（`--strict` 可让脚本以退出码 2 失败）。

### Cloudflare R2 配置

1. 登录 Cloudflare 控制台，进入 R2 Object Storage
2. 创建存储桶
3. 生成 API 令牌，权限选择 R2:Edit
4. 获取账户 ID
5. 将 `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_ENDPOINT`、`R2_BUCKET_NAME`、`R2_ACCOUNT_ID`、`R2_REGION=auto` 填入 `.env`
6. 绑定自定义域名后可另行设置 `R2_PUBLIC_URL`，留空则使用 R2 默认域名

### 阿里云 OSS 配置

使用 `aliyun` 上传策略时，需要先在阿里云 OSS 控制台完成 Bucket 与账号配置，再回填 `.env`。

#### 1. 创建 Bucket

- 登录阿里云控制台，进入「对象存储 OSS」→ Bucket 列表 → 创建 Bucket
- 地域（Region）建议选择访问较快的区域，默认实现使用 `oss-cn-hongkong`
- **读写权限选择「公共读」**：上传的图片/视频需要被浏览器直接访问，选择私有读会导致前端图片裂图
- **关闭「阻止公共访问」**：新版 OSS 默认开启该开关，开启状态下即便 Bucket 设为公共读，对象也无法匿名访问，需在 Bucket「权限管理 → 阻止公共访问」中关闭

#### 2. 配置防盗链（推荐）

- 进入 Bucket「数据安全 → 防盗链」，开启防盗链
- 在 Referer 白名单中加入你的站点域名（如 `*.yourdomain.com`），可按需勾选是否允许空 Referer
- 若同时绑定了自定义域名或 CDN，把对应域名一并加入白名单，否则通过这些域名访问的图片会被拦截

#### 3. 创建 RAM 子账号并生成 AccessKey

- 进入「访问控制 RAM」→ 用户 → 创建用户，勾选「使用永久 AccessKey 访问」
- 不要使用主账号 AccessKey，建议自定义策略仅授予该 Bucket 的读写权限（资源限定为 `acs:oss:*:*:你的bucket名/*`）
- 保存生成的 AccessKey ID 与 AccessKey Secret

#### 4. 回填环境变量

```env
IMAGE_UPLOAD_STRATEGY=aliyun
VIDEO_UPLOAD_STRATEGY=aliyun
OSS_REGION=oss-cn-hongkong
OSS_BUCKET_NAME=your-bucket
OSS_ACCESS_KEY_ID=your-access-key-id
OSS_ACCESS_KEY_SECRET=your-access-key-secret
# 可选：绑定自定义域名/CDN 后填写，留空则使用 https://<bucket>.<region>.aliyuncs.com
OSS_PUBLIC_URL=
```

- `OSS_REGION` 必须与 Bucket 实际所在地域一致
- 绑定自定义域名或 CDN 后设置 `OSS_PUBLIC_URL`，并在前端 `.env` 中把域名以 `# VITE_OSS_IMAGE_HOSTS=img.example.com` 的形式补充，否则缩略图只对默认 OSS 域名生效
- 对象 key 与本地布局一致（`<h1>/<h2>/<sha256>/<sha256>.<ext>`），图片和视频不再分目录；如需按环境隔离，请使用独立 Bucket

> ⚠️ 上传报「阿里云 OSS 配置不完整」说明 AccessKey 或 Bucket 名称为空；配置无误却返回 403，优先检查「阻止公共访问」是否已关闭、防盗链白名单是否包含当前访问域名。

### 邮件功能配置

`EMAIL_ENABLED` 控制注册是否需要邮箱验证：

- `false`（默认）：注册不需要邮箱验证，无需配置 SMTP
- `true`：注册需填写邮箱并验证，需同时配置 `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASSWORD`、`EMAIL_FROM`、`EMAIL_FROM_NAME`

### IP属地查询配置

```env
# API地址（百度 opendata，免费、无需密钥）
IP_LOCATION_API=https://opendata.baidu.com/api.php
# 请求超时时间（毫秒）
IP_LOCATION_TIMEOUT=8000
```

接口无需注册和密钥，超时时间可根据网络情况调整。

### 违规词检测配置

`SENSITIVE_WORD_CHECK_ENABLED` 控制开关：

```env
# 是否启用定时违规词检测
SENSITIVE_WORD_CHECK_ENABLED=false
# 白名单用户ID，名单内用户不参与检测，多个用英文逗号分隔（留空表示不启用白名单）
SENSITIVE_WORD_CHECK_WHITELIST=
```

- 检测方式为关键词匹配，词库位于 `express-project/scripts/违规词库.txt`，每行一个词
- 检测范围：小石榴号、用户昵称、个人简介、标签名、帖子标题与内容、评论
- 命中后除小石榴号自动换发随机码外，均先进入人工审核队列，由管理员判定：标签名命中的标签在拒绝时连同关联记录一并删除，昵称、个人简介、帖子标题与内容、评论在拒绝时替换为对应的"违规xx"标记，不发送通知
- `SENSITIVE_WORD_CHECK_WHITELIST` 中的用户 ID 不参与检测
- 检测间隔为 24 小时，后端启动时先执行一次，之后按间隔执行；未启用时不会注册任务

需要立即检测一次时，可手动执行（同样受开关控制，未启用会直接跳过）：

```bash
cd express-project
node scripts/local-sensitive-word-check.js
```

### 反向代理配置

站点挂在 Nginx 等反向代理后面（绑定域名 / HTTPS）时，按部署方式修改。

**Docker 部署**：前端镜像内置 nginx，已把 `/api` 反代到后端容器，外层 Nginx 只需把 `/api` 转发到宿主机上后端的映射端口：

```nginx
location /api {
    client_max_body_size 100m;
    proxy_pass http://localhost:3001;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

限流按真实客户端 IP 计数，需要在 `.env` 配置 `TRUST_PROXY`（代码默认 `0` 不信任）：反代部署设为 `1`（Nginx → 后端），多层代理时按实际跳数调大（如外层 Nginx → 前端容器 Nginx → 后端为 2）。若后端端口直接暴露在公网，`X-Forwarded-For` 可被伪造，请用防火墙只放行反代来源。

同源部署时浏览器请求走相对路径 `/api`，**不需要 CORS**；仅当前端域名与后端域名不一致时才需配置：

```env
CORS_ORIGIN=https://yourdomain.com
```

**传统部署**：需要分别修改两份 `.env`（前端改完需重新执行 `npm run build`）：

```env
# express-project/.env
CORS_ORIGIN=https://yourdomain.com

# vue3-project/.env
VITE_API_BASE_URL=https://yourdomain.com/api
```

完整的 Nginx 站点配置示例（以 `example.com` 为例）：

```nginx
server {
    listen 80;
    server_name example.com;

    # 前端静态资源
    location / {
        root /path/to/vue3-project/dist;
        try_files $uri $uri/ /index.html;
    }

    # 后端 API 代理
    location /api {
        client_max_body_size 100m;
        proxy_pass http://localhost:3001/api;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 故障排除

### Docker 部署问题

| 问题 | 排查方式 |
|---|---|
| 端口冲突 | `netstat -ano \| findstr :8080` 查看占用；端口映射在 docker-compose.yml 的 `ports` 段修改，改完重新 `docker compose up -d` |
| 容器启动失败 | `docker compose logs` 查看日志，`docker compose up -d --build` 重新构建 |
| 数据库连接失败 | `docker compose ps` 查看容器状态，`docker compose restart mysql` 重启数据库 |

### 传统部署问题

| 问题 | 排查方式 |
|---|---|
| Node.js 版本不兼容 | `node --version` 确认版本不低于 18，用 nvm 切换：`nvm use 18` |
| 数据库连接失败 | 检查 MySQL 是否启动、数据库用户权限、防火墙设置 |
| 依赖安装失败 | `npm cache clean --force`，删除 `node_modules` 后重新 `npm install` |

---

## 上线检查清单

正式对外前，逐项确认：

- 已更换 `DB_PASSWORD`、`JWT_SECRET` 等默认密钥
- 已修改管理员默认密码 `123456`（含示例数据生成的 `admin2`、`admin3`）
- `CORS_ORIGIN`、`VITE_API_BASE_URL` 已改为真实域名/IP，图片可正常显示
- 未将 `.env` 提交到版本控制
- 数据库端口（默认 3307）未对公网开放
- 已配置 HTTPS 与防火墙规则
- 使用 OSS/R2/图床时上传与访问均正常，防盗链白名单包含站点域名
- 已完成品牌元素与协议文案改造（见[二次开发指南](DEVELOPER_GUIDE.md)）
- 数据库已制定备份策略

---

## 注意事项

- **生产环境**：更换默认数据库密码与 `JWT_SECRET`，配置 HTTPS，设置防火墙规则，定期备份数据
- **不要**将 `.env` 文件提交到版本控制
- 建议使用 CDN 加速静态资源，并定期更新依赖包

**祝您部署顺利！** 🎉
