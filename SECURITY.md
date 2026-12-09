# 安全策略

## 报告漏洞

如果你发现安全漏洞，请**不要**在公开 Issue 里披露。请通过以下方式私下报告：

- GitHub 私密漏洞报告：仓库页 → Security → Report a vulnerability
- 或邮件联系仓库所有者（见 GitHub 主页资料）

我们会在收到后尽快响应（目标 72 小时内给出初步评估），修复后会发布补丁版本并在 Release 说明中致谢（除非你希望匿名）。

## 安全模型概要

- **会话**：HMAC 签名 Cookie（httpOnly / SameSite=lax / Secure 按 `PORTAL_COOKIE_SECURE` 或协议自动判定），内含代发的 Gitea 令牌；登出即吊销该令牌。
- **鉴权**：登录走 Gitea Basic 校验并代发会话令牌（scopes 最小化）；连续失败 5 次锁 10 分钟。
- **机器通道**：`PORTAL_API_TOKEN`（timingSafeEqual 验真）承载机器人 Bearer 与 Gitea webhook HMAC 验签；写请求按凭据限流（默认 120 次/分钟）。
- **传输**：设计上用于内网自托管。公网部署务必置于 HTTPS 反代之后，并设置 `PORTAL_COOKIE_SECURE=true` 与 `ORIGIN` / `PROTOCOL_HEADER` 环境变量（见 docs/reverse-proxy.md）。

## 范围外

- Gitea / 思源笔记 / AstrBot 自身的漏洞请向对应上游报告。
- 内网可达前提下的物理层攻击（本项目的威胁模型是「内网自托管 + 可选公网只读」）。
