# 参与贡献

欢迎提交 Issue、规则误伤反馈或 Pull Request。

## 本地开发

- 部署脚本需要 Node.js 20+；运行单元测试需要支持内置 `node:sqlite` 的 Node.js（推荐 Node 24）。
- 安装依赖后运行：

```bash
npm ci
npm test
npm run build
npx wrangler deploy --dry-run
```

## Pull Request 约定

1. 不提交 `.dev.vars`、真实 Token、个人 D1 UUID 或安装后的 `wrangler.json`。
2. 修改风控或验证链路时请补测试，特别是权限边界、越权、重放、误伤和 fail-closed 场景。
3. 新增简介/发言默认关键词时请说明误伤风险；高置信自动封禁规则应优先采用多信号组合，而不是容易日常误用的单词。
4. 若修改 `scripts/install.ps1`，请保留 **UTF-8 BOM** 编码并用 Windows PowerShell 5.1 解析验证；同时确保写回 `wrangler.json` 不带 BOM。
