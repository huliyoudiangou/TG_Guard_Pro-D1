<div align="center">

# 🛡️ Telegram Guard Pro

### 会看简介、隐藏昵称归属、支持一键部署的 Telegram 入群验证机器人

[![CI](https://github.com/huliyoudiangou/TG_Guard_Pro-D1/actions/workflows/test.yml/badge.svg)](https://github.com/huliyoudiangou/TG_Guard_Pro-D1/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Telegram Bot API](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4?logo=telegram&logoColor=white)](https://core.telegram.org/bots/api)

**基于 Cloudflare Workers + D1 · 简介组合计分风控 · 昵称防曝光 · 24h 新手观察期 · 私聊面板管理**

[一键安装](#30-秒一键安装跨平台) · [更新与重配](#更新与重新配置) · [功能介绍](#功能特点) · [使用说明](#部署后准备) · [许可证](#许可证)

</div>

---

## 简介

Telegram Guard Pro 是一个部署在 **Cloudflare Workers + D1** 上的 Telegram 入群验证与反广告机器人。

很多人机验证机器人只检查用户能否答对验证码，但广告账号可以找人代过验证、通过换简介绕过初次检查，甚至一句话不说——**昵称和个人简介本身就是广告**。Guard Pro 在验证之外增加了简介预审、二次复查、昵称防曝光提示、新手观察期和人工复核流程，并提供 Windows、macOS、Linux 一键安装与免提问快速更新。

## 功能特点

- **简介组合计分风控**：进群通过 `getChat(user_id)` 读取简介，支持空格、标点、emoji 和零宽字符归一化。高置信简介直接封禁，疑似简介保持禁言并进入管理员待复核列表。
- **防“过验证后换简介”**：验证通过、准备解禁前重新拉取一次最新简介；定时任务分批复查已验证成员的简介变更。
- **昵称防曝光验证提示**：群消息绝不打印新成员的昵称或 `username`，也不引用回复进群消息。统一使用可点开资料的中性「这位成员」链接和 4 位验证编号，让对方知道归属而不替广告昵称做二次曝光。
- **24 小时新手观察期**：观察期内正常聊天可以发言，外部链接、`t.me` 链接和常见裸域名会被删除并累计 strike（含 `edited_message`），累计 3 次自动封禁。
- **题库 / 人机双独立开关 + 三平台可选**：默认只开题库（内置 50 题）；人机验证支持极验 4、Cloudflare Turnstile、Google reCAPTCHA v2 三选一。支持只开题库、只开人机、两者同开三种组合，三家密钥分开保存，禁止双关。
- **安全验证会话**：群内普通 URL 按钮跳转机器人私聊，私聊内使用 `web_app` 按钮打开验证页；校验 Telegram WebApp `initData` 官方签名、有效期和本人 UID，配合 HMAC 签名会话与 D1 原子一次性消费，转发链接或并发重放无法冒领。
- **本群独立验证状态**：验证状态按 `(chat_id, user_id)` 独立保存并带有效期，不因在其他群验证过而直接放行。
- **原地面板与人工复核**：私聊 `/start` 打开控制台，子菜单在同一条消息上原地更新；输入错误可原地重试；待复核记录支持一键放行/封禁、失败自动回滚和并发认领保护。
- **一键安装与快速更新**：本地浏览器 OAuth 登录 Cloudflare，自动创建或复用 D1、执行迁移、原子部署代码与 Secrets、绑定 Webhook 并做健康检查。

```mermaid
flowchart LR
    A[用户进群 / chat_member] --> B[D1 原子租约去重<br/>立即禁言]
    B --> C{getChat 读取简介<br/>归一化组合计分}
    C -->|高置信 ≥80 分| D[自动封禁<br/>不进入验证]
    C -->|中置信 ≥30 分| E[保持禁言<br/>管理员待复核]
    C -->|正常简介| F[群 URL 按钮跳私聊<br/>私聊 WebApp 验证]
    E -->|管理员放行| F
    F --> G[解禁前复查简介]
    G --> H[通过验证<br/>开启 24h 观察期]
    H --> I[禁外链 / 裸域名 / t.me<br/>累计 strike 自动封禁]
```

---

## 30 秒一键安装（跨平台）

### 前置条件

- **Windows 10/11、macOS（Intel / Apple Silicon 均可）或 Linux**（Ubuntu / Debian 等）
- 已安装 **Node.js 20 或更高版本**（推荐 22 / 24 LTS）
  - Mac 可直接从 [Node.js 官网](https://nodejs.org/zh-cn/download) 下载安装 `.pkg`（装完重新打开一次终端）；macOS 自带 `curl` 和 `unzip`。
  - Linux 需有 `curl` 和 `unzip`（Debian/Ubuntu 可执行 `sudo apt install -y curl unzip`）。
- 可登录的 Cloudflare 账号（脚本通过浏览器 OAuth 登录，无需手动创建 API Token）

> **请勿使用 `sudo` 运行安装脚本**：否则 Cloudflare 登录缓存和安装目录会写到 root 的目录下，后续普通用户更新会很麻烦。

### Windows：PowerShell 一行命令

打开 **PowerShell**，复制下面这一整行并回车：

```powershell
$f="$env:TEMP\tg-guard-install.ps1";curl.exe -L --fail -sS -H "Accept: application/vnd.github.raw" -H "User-Agent: tg-guard-installer" "https://api.github.com/repos/huliyoudiangou/TG_Guard_Pro-D1/contents/scripts/install.ps1" -o $f;powershell -NoProfile -ExecutionPolicy Bypass -File $f -Repository "huliyoudiangou/TG_Guard_Pro-D1"
```

### macOS / Linux：终端一行命令

打开 macOS **终端（Terminal）**（或 Linux 终端，默认 zsh/bash 均可），复制下面这一整行并回车：

```bash
( tmp=$(mktemp -d) || exit 1; curl -fL --retry 3 -sS -H "Accept: application/vnd.github.raw" -H "User-Agent: tg-guard-installer" "https://api.github.com/repos/huliyoudiangou/TG_Guard_Pro-D1/contents/scripts/install.sh" -o "$tmp/install.sh" && bash "$tmp/install.sh" --repository "huliyoudiangou/TG_Guard_Pro-D1"; code=$?; rm -rf "$tmp"; exit $code )
```

如果终端需要代理才能访问 GitHub 或 Telegram，可先执行（端口按你本机代理软件修改）：

```bash
export HTTPS_PROXY="http://127.0.0.1:7890"
export HTTP_PROXY="http://127.0.0.1:7890"
```

Mac 上如果开启了系统网络代理但没有设置环境变量，`install.sh` 也会尝试读取 `scutil --proxy` 的系统代理设置并传给 Wrangler 和 `curl`。

### 安装时你只需做什么？

两个平台完全一样，只需两步：

1. 浏览器自动弹出 Cloudflare 授权页时点击 **Allow（允许）**；Mac 如果终端没有自动打开网页，终端会打印一个链接，复制到浏览器打开即可。
2. 在终端粘贴 BotFather 的 `BOT_TOKEN` 和你的 Telegram 数字 `ADMIN_ID`（其余直接回车用默认值）。

脚本会自动完成：

1. 下载代码到持久目录（Windows：`$HOME\TG_Guard_Pro`；macOS / Linux：`~/TG_Guard_Pro`）并安装依赖；
2. 检查/完成 Cloudflare OAuth 登录；
3. 创建或复用 D1 数据库（默认 `tg-guard-db`），通过 `d1 list --json` 回查真实 UUID 并写入本地配置；
4. 执行远程 D1 migrations，初始化默认规则和 **50 道内置题**（30 道简答 + 20 道单选）；
5. 自动生成 `SESSION_SECRET`（会话签名与 Webhook 密钥派生根）和 `ADMIN_API_KEY`（保护云端初始化接口）；
6. 使用 `wrangler deploy --secrets-file` 一次性原子发布代码与 Secrets；
7. 调用受保护的 `/api/setup` 绑定 `https://你的域名/webhook`、注册管理员命令菜单并检查 `getMe`；
8. 检查 `/healthz` 状态并打印机器人链接。

本地配置保存在安装目录的 `.dev.vars`（权限设为仅当前用户可读写，且已加入 `.gitignore`），请妥善保管，不要公开分享。

如果你已经克隆了源码，也可以在项目目录直接运行：

```bash
git clone https://github.com/huliyoudiangou/TG_Guard_Pro-D1.git
cd TG_Guard_Pro-D1
npm run setup
```

## 更新与重新配置

### 快速更新代码（免提问）

- **Windows PowerShell**：
  ```powershell
  cd $HOME\TG_Guard_Pro
  npm run deploy:quick
  ```
- **macOS / Linux 终端**：
  ```bash
  cd ~/TG_Guard_Pro
  npm run deploy:quick
  ```

也可以**直接重跑首次那条一键安装命令**：只要上次初始化（含 Webhook 绑定）成功完成且本地已有真实 `database_id`，脚本会自动进入快速更新；只更新代码、跑必要的数据库迁移和检查 `/healthz`，不重问 Token、不改动线上 Secrets 或 Webhook。

### 重新配置 Token、管理员或 Worker/D1 名称

在持久安装目录运行完整向导（会重新询问参数，已保存的值可回车保留）：

```bash
npm run setup -- --fresh
```

常用参数：

```bash
# 指定 Worker 名、D1 名或自定义域名
node scripts/setup-local.mjs --worker-name my-guard --db-name my-guard-db
node scripts/setup-local.mjs --url https://guard.example.com

# 非交互方式（适合服务器或脚本环境）
BOT_TOKEN="123456:你的Token" ADMIN_ID="123456789" node scripts/setup-local.mjs
```

---

## 部署后准备

### 1. 把机器人加入超级群并授权

请使用**超级群（supergroup）**——Telegram 的 `restrictChatMember` 禁言接口只支持超级群，普通基础群无法可靠禁言。

将机器人设为群管理员，并勾选：

- **封禁用户 / 限制成员**（`can_restrict_members`）
- **删除消息**（`can_delete_messages`）

机器人是群管理员后才会收到 `chat_member` 成员状态更新。若机器人权限不完整，它会通过 `my_chat_member` 事件在群内提示缺少哪些权限。

### 2. 打开管理控制台

在机器人私聊中发送：

```text
/start
```

面板采用**单条消息原地更新**：进入子菜单、修改开关、提交参数后都会留在对应页面，不会反复跳回首页；输入格式错误时可以直接重发正确内容。

常用按钮入口：

- **简介风控规则**：查看、添加、删除规则，调整复核和封禁阈值；
- **发言广告词**：管理群消息中的广告词规则；
- **待复核**：查看简介快照、风险分和命中规则，选择放行或封禁；
- **拦截记录**：查看最近的风控与封禁日志；
- **验证与观察期**：极验和题库两个独立开关、配置极验密钥、修改观察期与禁外链；
- **授权群白名单**：限制只在指定群 ID 启用保护；
- **题库管理**：导入题库 JSON 或清空题库；
- **系统体检 / 修复**：重新检查数据库并绑定 Webhook。

---

## 简介计分规则说明

### `+数字` 的含义

面板中每条规则前面的 `[+数字]` 表示命中后累加的**风险分**：

```text
[+35] 双向号
```

表示简介包含「双向号」时，该账号简介总分增加 35 分。所有命中的规则分数相加，再与阈值比较。

默认阈值：

- **低于 30 分**：正常进入验证流程；
- **30～79 分**：保持禁言并进入待复核列表；
- **80 分及以上**：自动封禁。

阈值可在「简介风控规则 → 调整阈值(默认80/30)」修改。

### 规则里的 `+`

```text
[+15] 相册 + @
```

- 前面的 **`[+15]`** 是这条规则的分值；
- 中间的 **`相册 + @`** 表示同一条规则内的 **AND（同时包含）**：简介里必须同时出现「相册」和 `@` 才加这 15 分。

不同规则之间各自判断、分数累加。例如：

| 简介内容 | 命中分数 | 默认结果 |
|---|---:|---|
| `相册：@xxx 分享日常` | `相册 + @` = 15 分 | 正常验证 |
| `可上门` | 30 分 | 待复核 |
| `双向号` | 35 分 | 待复核 |
| `双向号 @xxx，约课号 @yyy` | 35 + 35 = 70 分 | 待复核（未达 80 分） |
| `双向号 约课号 可上门` | 35 + 35 + 30 = 100 分 | 自动封禁 |

默认简介规则（全部可在面板修改）：

| 规则 | 分值 |
|---|---:|
| `双向号` | 35 |
| `约课号` | 35 |
| `可上门` | 30 |
| `上门服务` | 30 |
| `兼职上门` | 40 |
| `同城可约` | 35 |
| `相册` 且 `@` | 15 |
| `约课` 且 `@` | 20 |
| `备用号` 且 `@` | 20 |

补充规则：如果简介已有正向风险分，且包含 `http(s)://`、`t.me/` 或 `telegram.me/` 链接，会额外加 **15 分**。

匹配前会做 NFKC 规范化、转小写并去除空白、标点、emoji 和零宽字符，因此 `可 上 门`、`可🤝上\u200B门` 等拆字干扰仍会命中。单一弱词默认只转人工复核，多信号组合才自动封禁，以降低误伤。

### 添加自定义规则的格式

在面板点击「添加规则」，按下面格式回复：

```text
30|词1+词2
```

- `30`：分值（1～200 整数）；
- `词1+词2`：同一行内的多个词用 `+` 分隔，表示全部同时出现才加这一条分。

### 昵称防曝光验证消息样式

群消息示例（编号每次会话生成）：

```text
🛡️ 新成员安全验证

验证编号：B7K4
这位成员 请在 3 分钟内完成验证（仅本人可操作）。
...
```

- 「这位成员」是可点击打开该用户资料的中性链接，群消息不显示昵称；
- 本人进入私聊后会看到同一个编号 `B7K4` 和「这是你的安全验证」提示；
- 别人误点链接会被提示入口不属于自己，且无法领取验证页；
- 验证通过后的群公告同样只显示编号和中性链接。

---

## 验证模式与三平台人机验证（题库 + 人机双独立开关）

人机验证支持三家平台：**极验 4（行为验）**、**Cloudflare Turnstile**、**Google reCAPTCHA v2（“我不是机器人”复选框）**。与题库验证组合使用，不再用循环按钮盲目切换。

### 默认只开题库

全新部署后默认状态为：

- **题库验证：开启**（内置 50 题）
- **人机验证：关闭**（首次部署还没有任何人机密钥；预选平台为极验 4）

新人第一次进群验证只加载题目，验证页**不加载任何外部验证码脚本、不要求任何验证码 token**，填入或选中答案后「提交验证」立即可点击。已在使用中的极验开启状态和密钥在更新时会被保留。

### 三种验证组合（对三家人机验证都适用）

| 组合 | 题库开关 | 人机总开关 | 用户看到的页面与通过条件 |
|---|---|---|---|
| **只开题库（默认）** | 开 | 关 | 只显示一道随机题；答案非空即可提交，服务端核对答案 |
| **只开人机验证** | 关 | 开 | 只显示当前选中平台的验证码组件，不显示题目输入框；完成验证即可提交 |
| **题库 + 人机验证** | 开 | 开 | 上方当前平台的验证码组件、下方随机题，底部统一一个「提交验证」；两项都通过才放行 |

### 平台选择与密钥保护规则

- **平台三选一，各自密钥独立保存**：面板上可点 `极验 4`、`CF Turnstile`、`Google reCAPTCHA v2` 三个按钮单选当前平台（`✅` 表示当前选中）。极验、CF、Google 的密钥分别存在 D1 各自的配置字段中，**切换平台不会覆盖或清除另一家已填写的密钥**。面板还会显示三家各自的密钥状态（`✅` 已配齐 / `⚪` 未配齐）。
- **怎么给某一家填密钥**：当前平台可以直接点下方的两个密钥按钮；也可以点「**管理全部平台密钥**」进入六字段子页，随时给任意备用平台提前填写密钥，**不会影响当前正在使用的平台和开关状态**。私钥消息发送后 Bot 会尝试撤回。
- **开启人机前检查所选平台密钥**：当前选中平台的两个密钥未配齐时，点击「开启人机验证」会被拒绝并提示先填密钥，不会生成空白组件和灰按钮。
- **已开启人机时的切平台保护**：如果人机验证正开着，直接点切换到另一家但未配齐密钥的平台会被拒绝，防止线上验证突然卡死。正确做法是先在「管理全部平台密钥」里把新平台密钥填齐（当前验证不中断），返回后直接点目标平台即可平滑切换。
- **禁止两个同时关闭**：题库验证和人机总开关不能同时为关。
- **加载失败、过期与失败重置**：脚本加载失败或组件异常时显示明确错误和「重新加载验证组件」按钮。CF 和 Google 的 token 过期会自动清空并重新锁住提交；服务端返回验证码校验失败时会调用对应组件的 `reset`，答错题目则**不消耗**刚拿到的验证码 token。
- **空题库兜底**：手动清空题库但仍开着题库验证时，新成员保持禁言并提醒管理员补题，绝不回退到固定算术或默认答案。

### 三家密钥获取与域名配置对照

注意三家后台填写的“域名格式”不同，填错是最常见的组件不显示原因：

| 平台 | 后台与类型 | 域名 / 应用地址怎么填 | 两个密钥字段 | 对应 Worker Secrets |
|---|---|---|---|---|
| **极验 4** | 极验行为验证 4.0 → 开通「行为验」→ 创建 Web/H5 场景 | 应用地址填**完整 URL**：`https://xxx.workers.dev` | `captcha_id`、`captcha_key` | `GEETEST_ID`、`GEETEST_KEY` |
| **Cloudflare Turnstile** | Cloudflare 控制台 → Turnstile → Add site（Managed） | **Hostname 只填域名、不带 `https://`**：`xxx.workers.dev`（自定义域名也加上） | `Site Key`、`Secret Key` | `TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY` |
| **Google reCAPTCHA v2** | Google reCAPTCHA 管理控制台 → 创建 **reCAPTCHA v2「复选框：“我不是机器人”」** | 域名列表只填域名：`xxx.workers.dev`（不带 `https://`） | `Site Key`、`Secret Key` | `RECAPTCHA_SITE_KEY`、`RECAPTCHA_SECRET_KEY` |

> Google 这里明确接入的是 **reCAPTCHA v2 复选框**，不是 v3 无感评分版本。极验接入的是 **4.0（GT4）** 规范。

密钥优先级为：**D1 中面板保存的值 → Worker Secrets 环境变量**。也可以在部署前设置上述环境变量，安装脚本会在首次部署时一并上传为 Secrets。

服务端校验标准：
- **极验**：请求 `https://gcaptcha4.geetest.com/validate?captcha_id=...`，按 `HMAC-SHA256(captcha_key, lot_number)` 计算 `sign_token`，要求 `status=success`、`result=success` 且 `reason` 不为 `bypass status`。
- **Turnstile / reCAPTCHA v2**：分别请求两家官方 `siteverify` 接口，除要求 `success=true` 外，还会严格核对返回的 `hostname` 属于当前验证页域名或已配置的 `WORKER_URL`，防止拿其他网站的验证码 token 冒用。

密钥错误、缺密钥或第三方服务异常时一律 fail-closed，不会静默放行。网页 HTML 中只包含公开 Site Key / `captcha_id`，**绝不包含任何私钥**。

---

## 题库与验证规则

### 题库导入格式

支持私聊 `/import_qa` 附带/回复 JSON，或在题库管理中直接发送 JSON 文本或 `.json` 文件：

```json
[
  { "q": "3+4=?", "a": "7" },
  { "q": "地球围绕什么转？", "options": ["月亮", "太阳", "火星"], "a": "太阳" },
  { "q": "哪个是偶数？", "options": ["3", "4", "5"], "a": "B" }
]
```

- 单题形式支持 `{q, a}`、`{question, answer}`；
- 选择题的 `a` 可以是选项文字，也可以是选项字母（`A` 对应第一个选项）；
- 抽题时会打乱选项顺序并保存在该用户的会话中，刷新页面顺序不变；
- 相同题目和答案会去重，单次最多导入 500 题；
- 内置题库为 **50 题**（30 道数字/逻辑简答 + 20 道常识/科普单选）。「一键补齐 / 恢复内置 50 题」会自动补齐缺失的内置题、去重，并保留管理员自行导入的题目。
- `/clear_qa` 或面板「清空题库」后，系统**不会自动重灌**；空库且题库验证开启时新成员保持禁言并提醒管理员补题。需要恢复时点面板的 **「一键补齐 / 恢复内置 50 题」**（或命令 `/restore_qa`），只会补入缺少的内置题并去重。

### 验证安全设计

- 群里的按钮是 `https://t.me/机器人?start=v_...` 普通 URL 深链（符合 Telegram 对 `start` 参数 ≤64 字符的要求）；
- 私聊里的「开始验证」才是 `web_app` 按钮，符合 Telegram 仅允许私聊内联 `web_app` 按钮的规则；
- 交接 token 只允许目标本人领取，绑定目标 UID；
- 完整会话令牌使用 HMAC 签名，包含 `sid / uid / cid / purpose / exp`；
- 页面有效期 3 分钟；`initData` 的 `auth_date` 允许窗口为 15 分钟且拒绝未来时间戳与重复参数；
- 提交时强制 `initData.user.id == session.user_id`，并使用 `UPDATE ... WHERE consumed_at=0 RETURNING *` 原子消费会话，并发提交只有一个能成功。

---

## 私聊命令与群内管理命令

### 私聊主管理员命令

| 命令 | 说明 |
|---|---|
| `/start` 或 `/admin` | 打开原地更新的管理面板 |
| `/doctor` 或 `/setup` | 初始化数据库、绑定 Webhook、注册命令菜单并体检 |
| `/import_qa` | 导入题库 JSON（可附带/回复内容，或随后发送 `.json` 文件） |
| `/clear_qa` | 清空题库（不会自动重灌；空库时新成员保持禁言等待补题） |
| `/restore_qa` | 补齐/恢复内置 50 题（去重并保留自定义题） |
| `/bio_add 30|词1+词2` | 添加全局简介规则 |
| `/bio_threshold 80 30` | 设置全局封禁分与复核分 |
| `/watch 24` | 设置默认观察期小时数（0–720） |
| `/key <字段名> 值` | 命令行方式设置任一平台密钥（可用字段名见下） |
| `/cancel` | 取消当前输入状态 |

`/key` 支持的字段名：`geetest_id`、`geetest_key`、`turnstile_site_key`、`turnstile_secret_key`、`recaptcha_site_key`、`recaptcha_secret_key`。

### 群内管理员命令

群主和群管理员可在群内使用：

| 命令 | 说明 |
|---|---|
| 回复消息发送 `/kill` | 删除广告与命令、封禁目标用户、记录广告哈希 |
| `/g_info` | 查看本群生效的风控参数与自定义规则数量 |
| `/g_rule 50|词1+词2` | 为本群追加简介规则 |
| `/g_srule 40|发言词` | 为本群追加发言广告词规则 |
| `/g_threshold 80 30` | 覆盖本群简介封禁/复核阈值 |
| `/g_watch 24` | 覆盖本群观察期小时数（支持 `0` 关闭） |
| `/g_watch_links on` 或 `off` | 覆盖本群观察期禁外链开关 |
| `/g_clear_rules` / `/g_clear_srules` | 清空本群自定义简介规则 / 发言规则（保留全局规则） |

本群配置中的 `0` 和 `off` 会正确覆盖全局设置。群级规则叠加在全局规则之上。

---

## 授权群白名单

默认所有拉入机器人并授权管理的群都会受到保护。

如果你只想让指定群启用保护：

1. 私聊面板进入 **授权群白名单**；
2. 添加群 ID（超级群通常为 `-100` 开头的数字）；
3. 打开「仅白名单群保护」。

开启后，不在名单中的群不会执行自动禁言或发言拦截，简介复查也不会处罚其中的成员。面板显示的白名单与代码执行逻辑完全一致。

---

## 系统接口、定时任务与数据存储

### 公开与管理接口

- `GET /healthz`：只读健康检查，检查 D1 绑定、`BOT_TOKEN`、`ADMIN_ID` 和核心数据表，就绪返回 HTTP 200。
- `GET /setup`：初始化/修复网页，必须输入 `.dev.vars` 中的 `ADMIN_API_KEY` 才能执行，无匿名初始化窗口。
- `POST /api/setup`：要求请求头 `Authorization: Bearer <ADMIN_API_KEY>`，用于初始化表结构、绑定 Webhook 与自检。
- `POST /webhook`：Telegram Webhook 入口（同时接受根路径 `/`），强制校验 `X-Telegram-Bot-Api-Secret-Token`。
- `allowed_updates`：`message`、`edited_message`、`callback_query`、`chat_member`、`my_chat_member`。

### Cron 任务（每 5 分钟）

`wrangler.json` 配置了 `*/5 * * * *` Cron Trigger，串行小批量执行以控制外连数和子请求预算：

1. 处理最多 4 个超时未验证会话：封禁成功后迁移终态并累加失败次数；首次超时封禁 10 分钟，累计 3 次永久封禁；封禁 API 失败时保留状态供后续重试。
2. 复查最多 3 位已验证成员的简介，失败项采用约 1 小时退避重试，并尊重群白名单和管理员豁免。
3. 清理过期限流记录、过期深链交接 token，以及超过保留期的旧日志和非活跃会话。

---

## 项目结构

```text
.
├── src/
│   ├── index.js       # Worker 入口、路由、Webhook 鉴权与定时任务
│   ├── config.js      # 默认阈值、权限矩阵、内置简介/发言规则与题库
│   ├── security.js    # HMAC 会话令牌、WebApp initData 验签与安全比较
│   ├── db.js          # D1 表结构、配置与群级覆盖、原子消费与输入状态
│   ├── rules.js       # 简介归一化、组合计分与链接提取
│   ├── actions.js     # 禁言/恢复/封禁、验证提示、深链交接与超时结算
│   ├── lifecycle.js   # 进群、发言门禁、简介复查与验证提交逻辑
│   ├── verify.js      # 极验 4 / CF Turnstile / Google v2 校验与三模式验证页
│   ├── admin.js       # 原地更新的私聊管理面板与复核处置
│   └── setup.js       # 健康检查与云端初始化自检
├── migrations/        # D1 版本化 SQL 迁移
├── scripts/
│   ├── install.ps1    # Windows PowerShell 一键安装与配置保留
│   ├── install.sh     # macOS / Linux Bash 一键安装与配置保留
│   ├── setup-local.mjs# 跨平台 OAuth、D1、原子 Secrets 部署与快速更新
│   ├── http-util.mjs  # 系统代理解析与 curl 封装
│   └── build.mjs      # 打包单文件 dist/worker.js
└── test/              # 基于 Node SQLite 与模拟 Telegram API 的测试
```

## 本地开发与测试

运行测试推荐 Node.js 24（测试使用内置 `node:sqlite`）：

```bash
npm install
npm test
npm run build
npx wrangler deploy --dry-run
```

测试不需要真实 Telegram 或 Cloudflare 账号，覆盖简介计分与归一化、昵称隐私保护、会话并发重放、本人身份绑定、验证码失败策略、24h 观察期、超时封禁重试、后台原地导航、权限豁免与双平台安装脚本等场景。GitHub Actions 在 **Ubuntu、macOS、Windows** 三个系统上并行执行测试与构建检查。

## 使用注意事项

- **必须在 Telegram 内完成最终验证页**：外部浏览器没有 Telegram 签发的 `initData`，服务端会拒绝提交。如果用户之前屏蔽过机器人，需要先解除屏蔽才能接收私聊验证页。
- **简介规则可按群类型调整**：默认词表适合广告多发的社交类群组；其他类型群组若常用相关词语，建议删除或修改对应规则、调整阈值，或开启仅白名单群保护。
- **关键词与规则不是绝对防御**：广告号可能使用谐音、图片或养号策略，建议搭配人机验证（极验 4 / CF Turnstile / Google v2 任一）、观察期禁外链和后台人工复核使用。
- **注意 Cloudflare 免费额度**：定时复查采用小批量设计，适合中小群组；超大群请关注 Workers、D1 和 Telegram API 限流情况。

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
