# 贡献指南

感谢关注 ForgeDeck！这是一个「Gitea 单源直连」的自托管工单驾驶舱，欢迎 issue 与 PR。

## 提问 / 报 bug

1. 先看 [README](README.md) 的「三档运行模式」——多数「XX 功能不见了」是未配置对应模块（自动隐藏）。
2. 报 bug 请附：部署方式（compose 构建 / 拉取镜像）、运行档位（L1/L2/L3）、浏览器控制台与服务端日志（管理员可在 设置 → 站点 → 运维自检 看到）。
3. **请勿**在 issue / 日志里粘贴你的内网地址、令牌或组织名。

## 本地开发

```bash
npm install
npm run dev          # http://localhost:5173（需 .env：至少 GITEA_BASE / GITEA_ORG / GITEA_TOKEN）
npm run check        # svelte-check，发 PR 前必须 0 错误
npm run build        # 生产构建
npm run test:unit    # 纯函数单测（node:test，零依赖）
npm run test:smoke   # 演示模式冒烟探针（无需 Gitea）
npm test             # 回归探针（需真实 GITEA_BASE + GITEA_TOKEN）
```

不配置 Gitea 也可以开发 UI：`DEMO_MODE=1 npm run dev`（内置夹具数据，只读）。

## 提交规范

- 一个 PR 聚焦一件事；改动大时先开 issue 对齐方向。
- 提交信息用一行中文动词开头（如「修复：拖拽跨仓串号」），正文可省略。
- 视觉改动请附前后截图；动效遵循现有约定：只动 `transform / opacity / filter / clip-path`，且能被「减少动态效果」关闭。

## 安全

发现漏洞请走 [SECURITY.md](SECURITY.md) 的私下报告渠道，**不要**开公开 issue。

## 脱敏红线（CI 会扫）

仓库里不允许出现：私网地址（192.168.x / 10.x / 172.16-31.x）、`C:\Users\` 等本机路径、
任何真实组织名 / 仓库名 / 令牌。示例一律用 `localhost` 与 `my-org/my-repo`。
