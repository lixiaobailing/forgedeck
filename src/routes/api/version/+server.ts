// ── GET /api/version ── 构建版本号（布局每 60s 轮询检测新版本）────
// 此前布局轮询 fetch("/") 打全量首页 SSR（每次都拉 Gitea 工单+SQLite），
// 改打这个零开销端点后，后台轮询不再产生任何 Gitea/外部请求。
import type { RequestHandler } from "./$types";

import { version } from "$app/env";

export const GET: RequestHandler = async () => Response.json({ ok: true, version });
