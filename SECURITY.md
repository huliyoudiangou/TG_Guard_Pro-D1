# 安全与漏洞报告

## 报告安全问题

请不要在公开 Issue 中直接披露可被利用的漏洞细节或你自己的 Bot Token。请通过 GitHub 仓库的 **Security → Report a vulnerability** 提交私密报告：

https://github.com/huliyoudiangou/TG_Guard_Pro-D1/security/advisories/new

请尽量附上：受影响的文件/版本、复现步骤、实际影响和建议修复方式。

## 部署者安全须知

- 不要把 `.dev.vars`、`.guard-state.json`、临时 Secrets 文件或真实 `wrangler.json` 的部署配置提交到公开仓库。
- `.dev.vars` 包含 `BOT_TOKEN`、`SESSION_SECRET` 和 `ADMIN_API_KEY`；一旦泄露，请立即在 BotFather `/revoke` 轮换 Token，并重新运行完整 `npm run setup` 生成新的会话与初始化密钥。
- `ADMIN_API_KEY` 保护 `/api/setup`；请只在 Telegram 私聊或本机终端使用，不要放到公开网页链接的查询参数里。
- 机器人需要群管理员权限执行禁言、删除消息和封禁。只在你信任的群授予权限；未授权群可通过面板「授权群白名单」限制。
- 建议在广告高发群开启 Turnstile，而不是长期依赖纯算术题或关闭验证码模式。
- 覆盖已有 Worker 或迁移数据库前，请先使用 `wrangler d1 export` 备份 D1。
