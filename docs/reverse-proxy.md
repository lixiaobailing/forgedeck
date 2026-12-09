# ForgeDeck · 反向代理与 HTTPS 部署指南

> 单容器本身是 HTTP（默认 8200）。公网或跨网段部署时，建议在前面加一层 HTTPS 反代。
> 本文给出 Caddy（最简，自动证书）与 Nginx 两个示例，以及容器侧需要配套的环境变量。

## 容器侧环境变量（反代场景必读）

| 变量 | 说明 |
|---|---|
| `ORIGIN` | **必设**。对外完整地址，如 `https://portal.example.com`。SvelteKit 用它构造绝对 URL 与 CSRF 校验基准 |
| `PROTOCOL_HEADER` | 设为 `x-forwarded-proto`，让框架信任反代传来的协议 |
| `HOST_HEADER` | 设为 `x-forwarded-host`（多域名时） |
| `XFF_DEPTH` | 反代层数（一般 1）。影响 `getClientAddress()`：不设时登录限流/错误日志限流拿到的是反代 IP，限流会"一锅端" |
| `PORTAL_COOKIE_SECURE` | 设 `true`（HTTPS 部署）；留空则 auto（按 `x-forwarded-proto` 自动判定，本指南的示例配了该头，auto 也能正确工作） |

以上变量加进 `.env` 或 compose 的 `environment:` 即可（示例均为 adapter-node 官方约定）。

## Caddy（推荐，自动证书）

```
portal.example.com {
    reverse_proxy 127.0.0.1:8200
}
```

Caddy 自动转发 `X-Forwarded-Proto/For/Host` 并签发证书，零额外配置。

## Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name portal.example.com;

    # 证书自行准备（certbot / acme.sh）
    ssl_certificate     /etc/ssl/certs/portal.example.com.pem;
    ssl_certificate_key /etc/ssl/private/portal.example.com.key;

    location / {
        proxy_pass http://127.0.0.1:8200;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Real-IP $remote_addr;
    }
}

server {
    listen 80;
    server_name portal.example.com;
    return 301 https://$host$request_uri;
}
```

## 验证清单

- [ ] `curl -s https://portal.example.com/api/health` 返回 `{"ok":true,...}`
- [ ] 登录成功且浏览器 Cookie 带 `Secure` 标记（DevTools → Application → Cookies）
- [ ] 设置页「门户链接」显示的是 HTTPS 域名
- [ ] 登录连错 5 次会 429，且计数的是**真实来源 IP**（`XFF_DEPTH` 正确）
