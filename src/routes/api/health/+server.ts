// ── /api/health ── 容器 HEALTHCHECK 探针 ─────────────────────────
// 免鉴权：只回活性与版本号，无任何敏感信息。加入 hooks.server.ts 的
// PUBLIC_API_GET 白名单，公开/私有两种模式下 Docker 健康检查都可用。
import type { RequestHandler } from "./$types";

import { APP_VERSION } from "#lib/appVersion.ts";

export const GET: RequestHandler = () => Response.json({ ok: true, version: APP_VERSION });
