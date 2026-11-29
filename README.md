# 枫叶个人网站

这是 [fengyefy.cn](https://fengyefy.cn) 的公开源码。主站用原生 JavaScript 和 Node.js 实现，包含星空首页、作品展示、Markdown 文章、留言板、管理后台，以及「小飞机躲弹幕」和「黑白空战」两款浏览器游戏。

## 本地预览

安装 Node.js 22.13 或更高版本，在项目根目录执行以下命令。主站使用 Node.js 标准库，可以直接启动。

```sh
git clone https://github.com/Fengye-fy/fengye-website.git
cd fengye-website
npm start
```

打开 [主站预览](http://127.0.0.1:8766/)。可直接浏览首页，或试玩 [小飞机躲弹幕](http://127.0.0.1:8766/plane.html)。首次启动时文章和作品列表为空，内容会保存在本机的 `apps/site/data/`。登录、后台和跨设备同步需要接入下面的账号服务。

## 服务目录

| 目录 | 功能 |
| --- | --- |
| `apps/site` | 主站页面、内容 API、留言、小游戏和本地文章发布工具 |
| `apps/auth` | 注册、登录、两步验证、邮箱验证、角色权限，使用 SQLite |
| `apps/cet4` | 单词卡、复习、词库导入和学习进度同步。附 12 个示例词条，可在「词库」中导入自己的词表 |
| `apps/qq-web` | QQ 消息页前端，可接入自己的兼容后端 |
| `board-games` | 通用桌游房间服务、存档、成员权限和客户端 SDK。游戏插件在 `registry.js` 注册，初始列表为空 |
| `shared` | 共享配色、字体、邮件、请求处理和原子文件写入 |

### 体验登录与背单词

以下示例在同一台机器上运行主站、登录和背单词服务。主站保持运行，另外开两个终端，分别执行以下命令。

```sh
# 终端 2，macOS / Linux
AUTH_DOMAIN=localhost AUTH_COOKIE_DOMAIN= AUTH_INSECURE_COOKIE=1 node apps/auth/server.js
```

```powershell
# 终端 2，Windows PowerShell
$env:AUTH_DOMAIN = 'localhost'
$env:AUTH_INSECURE_COOKIE = '1'
node apps/auth/server.js
```

```sh
# 终端 3
node apps/cet4/src/build.js
node apps/cet4/server.js
```

安装带 `http_auth_request_module` 的 Nginx 后，在项目根目录启动示例代理。它通过登录服务验证会话，将身份和权限传递给主站。PowerShell 下用 `New-Item -ItemType Directory -Force logs,temp` 创建这两个目录，再运行 `nginx.exe`。

```sh
mkdir -p logs temp
nginx -p "$PWD/" -c examples/nginx.local.conf
```

打开 [本地登录页](http://localhost:8080/login) 注册。登录后可访问 [背单词](http://localhost:8080/cet4/)。为自己的账号开通后台，先在账户页绑定两步验证器，再执行 `node apps/auth/cli.js grant 用户名 admin`，用密码和动态验证码重新登录。停用示例代理可执行 `nginx -p "$PWD/" -c examples/nginx.local.conf -s stop`。

本地示例使用 HTTP 和回环地址。对公网部署时，在入口配置 HTTPS，启用 Secure Cookie，设置自己的 `AUTH_DOMAIN` 和 `AUTH_COOKIE_DOMAIN`，让后端继续只监听回环地址，并由代理覆盖全部 `X-Auth-*` 身份头。主站显示的联系邮箱可用 `SITE_CONTACT` 设置。

### 可选的 QQ 消息页

前端位于 `apps/qq-web/public`，通过 `/api/qq/` 读取消息。示例代理将这些请求交给本机 3210 端口，并要求账号具有 `qq.view` 权限。要使用这个页面，需要自行提供兼容后端。

## 测试

以下命令从项目根目录执行。背单词测试先构建页面，再验证导入、复习和同步。

```sh
npm test
node apps/site/test/tools.test.js
node apps/auth/test/run-all.js
node apps/cet4/src/build.js
node apps/cet4/test/run.js
node --test board-games/test/platform.test.js board-games/test/room-deletion.test.js
node apps/qq-web/test/run-all.js
```

## 许可与素材

项目原创源码采用 [MIT 许可证](LICENSE)。随仓库提供的字体采用 [SIL Open Font License 1.1](shared/fonts/OFL.txt)，各字体的版权人见 [字体署名](shared/fonts/NOTICE.txt)。首页古典诗句在 `apps/site/public/js/verses.js` 中逐条列出作者和作品名。

商业桌游的具体改编、卡面、规则资料和 Steam 创意工坊资源均未随本版分发。QQ 机器人后端有单独的上游许可，当前改编所用的版本尚未确认。[上游版本与许可说明](https://github.com/Derpyu520/qq-bridge/blob/main/NOTICE.md)

线上文章、账号、聊天记录和生产部署配置保留在站点自己的环境中。
