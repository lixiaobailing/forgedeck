import { redirect } from "@sveltejs/kit";
import type { Handle, HandleServerError } from "@sveltejs/kit/hooks";

// ── 会话中间件 + 可见性拦截 + 服务端错误日志 ────────────────────
import crypto from "node:crypto";

import { appendError } from "#lib/server/logger.ts";
import { getSetting } from "#lib/server/db.ts";
import { SESSION_COOKIE, readSession, sessionTokenValid } from "#lib/server/auth.ts";
import { hasValidBearer } from "#lib/server/machineAuth.ts";
import { invalidateIssues } from "#lib/server/gitea.ts";
import { initAutoBackup } from "#lib/server/autobackup.ts";
import { isDemo } from "#lib/server/demo.ts";
import { runMigrations } from "#lib/server/migrations.ts";
import { restoreGateActive } from "#lib/server/restoreGate.ts";
import { SIYUAN_ENABLED, SIYUAN_HOST } from "#lib/server/siyuan.ts";
import { tokenDataPresent } from "#lib/server/usage.ts";
import { GITEA_BASE } from "#lib/server/gitea.ts";

// schema 迁移水位（复审 A1/T6）：启动即对齐（幂等；建库 DDL 在 openDb 内已完成）
runMigrations();

// ── 只读模式（复审 F6/T7）：PORTAL_READ_ONLY=1 → 真实数据可见但全部 API 写 403。
//    与 DEMO_MODE 的区别：数据是真的（维护窗口 / 对外展示用），不存在 P0-1 那类数据面问题。
const READ_ONLY = (process.env.PORTAL_READ_ONLY ?? "").trim() === "1";

// ── 演示模式启动自检（复审 P0-1 的兜底 C）：demo 与真实数据源共存时给醒目警告。
//    非夹具端点已在下方统一 403，但仍然建议正式部署不要开 DEMO_MODE。
if (isDemo() && (tokenDataPresent() || SIYUAN_ENABLED || GITEA_BASE || SIYUAN_HOST)) {
	const msg =
		"⚠️ DEMO_MODE 已开启，但检测到真实数据源（日报数据 / GITEA_BASE / 思源）。" +
		"非演示端点已在中间件层隔离（403），建议正式实例移除 DEMO_MODE。";
	console.warn(msg);
	appendError("demo", msg);
}

// ── 演示模式不提供真实数据的端点（复审 P0-1）：非夹具数据一律 403 + 结构化说明 ──
const DEMO_BLOCKED_PREFIXES = [
	"/api/reports",
	"/api/monthly",
	"/api/issues/costs",
	"/api/pulse",
	"/api/doc",
	"/api/search",
	"/api/resolve-link",
	"/api/siyuan/",
	"/api/stages",
	"/api/admin/",
	"/api/meta",
	"/api/dev-key"
];

// ── 机器通道限流（清单 3.4）：Bearer / webhook 的写请求按凭据计次 ──
// 默认 120 次/分钟（正常机器人/webhook 远低于此）；可用 PORTAL_MACHINE_RATE_LIMIT 调整。
// 内存态、按自然分钟窗口，重启清零——定位是「凭据泄漏后的高速滥用刹车」，不是配额系统。
const MACH_LIMIT = Math.max(10, Number(process.env.PORTAL_MACHINE_RATE_LIMIT ?? 120)) || 120;
const machHits = new Map<string, { n: number; win: number }>();
function machAllow(key: string): boolean {
	const win = Math.floor(Date.now() / 60_000);
	const rec = machHits.get(key);
	// 容量护栏：超 2000 键按插入序淘汰最旧（防单窗口内海量假键撑爆内存，复审 P1-1）
	if (machHits.size > 2000) {
		let over = machHits.size - 2000;
		for (const k of machHits.keys()) {
			machHits.delete(k);
			if (--over <= 0) break;
		}
	}
	if (!rec || rec.win !== win) {
		machHits.set(key, { n: 1, win });
		return true;
	}
	rec.n += 1;
	return rec.n <= MACH_LIMIT;
}

// 每日自动备份（应用内定时器；服务启动即注册，启动时会补备当天）
initAutoBackup();
// docs → 思源镜像同步（每日 04:30 + 启动补跑；无变更时快速跳过）
// 未配置 SIYUAN_HOST（能力开关关闭）时不注册：不发网络请求、不写错误日志
import { initDocsSync } from "#lib/server/docsSync.ts";
if (SIYUAN_ENABLED) initDocsSync();
// 工单预算告警（每小时对账；超预算自动在 Gitea 评论 @制作人）
import { initCostAlerts } from "#lib/server/costAlerts.ts";
initCostAlerts();

// 可见性关闭（public_access=0）时，未登录仅允许这些前缀
// （/changelog 是版本更新内容页：右下角版本小字游客也可点进去看，不含敏感信息）
const PUBLIC_PATHS = ["/login", "/auth/", "/api/log-error", "/_app/", "/favicon", "/changelog"];

/**
 * 可见性关闭时匿名可访问的 API（只读、无敏感信息）：
 *  - GET  /api/version   布局版本过期检测用
 *  - GET  /api/settings  登录页需要知道公开访问开关（否则无法隐藏访客按钮）
 *  - GET  /api/health    容器 HEALTHCHECK 探针（只回活性 + 版本号）
 * 机器凭据规则：
 *  - 正确 Bearer（= PORTAL_API_TOKEN，timingSafeEqual 验真）→ 放行任意 /api/*
 *    （机器人插件建单 / 摘要 / 水位 / 事件轮询都靠它；端点内仍有各自的鉴权收口）
 *  - X-Gitea-Signature → 仅放行 POST /api/events，由端点做严格 HMAC 验签
 *  - 页面路由永不认机器头（防止带个假头就看全站）
 */
const PUBLIC_API_GET = new Set(["/api/version", "/api/settings", "/api/health"]);

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.user = readSession(event.cookies.get(SESSION_COOKIE)) ?? null;

	const path = event.url.pathname;
	const isApi = path.startsWith("/api/");
	const isWrite = event.request.method !== "GET" && event.request.method !== "HEAD";

	// ── 演示模式：只读 —— 所有 API 写请求统一拦掉（浏览不受影响）──
	if (isDemo() && isApi && isWrite) {
		return Response.json({ ok: false, error: "演示模式只读，不可执行写操作", code: "demo_readonly" }, { status: 403 });
	}
	// ── 只读模式（复审 F6/T7）：真实数据可见但不可写 ──
	if (READ_ONLY && isApi && isWrite) {
		return Response.json({ ok: false, error: "门户处于只读模式（PORTAL_READ_ONLY=1）", code: "read_only" }, { status: 403 });
	}
	// ── 恢复闸门（清单 安9）：覆盖 portal.db 期间除恢复接口自身外一律 503，
	//    否则并发请求会在半途重新打开旧库连接，覆盖完就往已被替换的文件里写 ──
	if (isApi && isWrite && restoreGateActive() && path !== "/api/admin/restore") {
		return Response.json({ ok: false, error: "备份恢复进行中，请稍后重试", code: "restoring" }, { status: 503 });
	}
	// ── 演示模式：非夹具的真实数据端点一律 403（复审 P0-1）──
	if (isDemo() && isApi && event.request.method === "GET" && DEMO_BLOCKED_PREFIXES.some((pre) => path.startsWith(pre))) {
		return Response.json({ ok: false, error: "演示模式不提供该数据（真实数据已隔离）", code: "demo_blocked" }, { status: 403 });
	}

	// ── 机器通道限流：带 Bearer / webhook 签名的写请求按凭据（哈希）或来源 IP 计次。
	//    键的取法（复审 P1-1）：webhook（有签名头）一律用来源 IP——否则攻击者每次换随机
	//    Authorization 就能换键绕过；纯 Bearer 用凭据哈希（验真已由 hasValidBearer 完成）。
	if (isApi && isWrite && (hasValidBearer(event) || event.request.headers.get("x-gitea-signature"))) {
		const auth = event.request.headers.get("authorization") ?? "";
		let ip = "";
		try {
			ip = event.getClientAddress();
		} catch {
			ip = "?";
		}
		const key = event.request.headers.get("x-gitea-signature")
			? "w:" + ip
			: "t:" + crypto.createHash("sha256").update(auth).digest("hex").slice(0, 16);
		if (!machAllow(key)) {
			appendError("machine-ratelimit", path + " " + key.slice(0, 20));
			return Response.json({ ok: false, error: "rate limited" }, { status: 429 });
		}
	}

	// ── 写接口 Origin 校验（清单 3.5 + 复审 P1-2）：带会话 Cookie 的写请求与 /auth/* 写请求。
	//    浏览器会带 Origin；跨站伪造即便带上 Cookie（SameSite=lax 已基本挡住）也过不了这关。
	//    /auth/login 纳入是为了防「登录 CSRF」（把受害者登进攻击者账号）。
	//    机器 Bearer / webhook 不受影响（无 Cookie）；无 Origin 的非浏览器调用放行（限流兜底）。
	if (isWrite && (path.startsWith("/auth/") || isApi && event.locals.user)) {
		const origin = event.request.headers.get("origin");
		if (origin) {
			try {
				if (new URL(origin).host !== event.url.host) {
					return Response.json({ ok: false, error: "cross origin" }, { status: 403 });
				}
			} catch {
				return Response.json({ ok: false, error: "bad origin" }, { status: 403 });
			}
		}
	}

	// ── 会话写前验真（复审 P0-3）：Cookie 里的 Gitea 令牌若已在 Gitea 侧失效/被删，
	//    写操作前拒绝（5 分钟缓存；Gitea 不可达时放行不锁人）。机器 Bearer 不走此路径。
	if (isApi && isWrite && event.locals.user && !hasValidBearer(event)) {
		const ok = await sessionTokenValid(event.locals.user.login, event.locals.user.token);
		if (!ok) {
			event.cookies.delete(SESSION_COOKIE, { path: "/" });
			return Response.json(
				{ ok: false, error: "会话已失效（Gitea 凭据不可用），请重新登录", code: "auth_stale" },
				{ status: 401 }
			);
		}
	}

	// 可见性：关闭公开访问时，未登录一律拦（登录/静态资源除外）。
	// 页面 → 302 跳登录；API → 401 JSON（不能 302，否则机器人/webhook 会拿到登录页 HTML）。
	// 机器凭据必须在中间件层【验真】，不能只看头存在（伪造 Bearer 也能带）：
	//   · Bearer  → 必须与 PORTAL_API_TOKEN timingSafeEqual 相等
	//   · webhook → 仅 POST /api/events 放行到端点，由端点做 HMAC 验签
	// 页面路由永不认机器头（防止带个假头就看全站）。
	if (!event.locals.user && getSetting("public_access") === "0" && !isDemo()) {
		const allowed =
			PUBLIC_PATHS.some((pre) => path.startsWith(pre)) || path === "/favicon.svg";
		if (!allowed) {
			const anonymousOk = isApi && event.request.method === "GET" && PUBLIC_API_GET.has(path);
			const machineOk = anonymousOk
				? true
				: isApi
					? path === "/api/events" && event.request.method === "POST"
						? // webhook：带签名头放行到端点做严格 HMAC 验签；机器 Bearer 同样放行
							// （本机日报同步任务插系统事件走 Bearer，端点内各自验真）
							!!event.request.headers.get("x-gitea-signature") || hasValidBearer(event)
						: hasValidBearer(event)
					: false;
			if (!machineOk) {
				if (isApi) {
					return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
				}
				redirect(302, "/login");
			}
		}
	}

	const res = await resolve(event);
	// 工单快照失效（见 gitea.ts 的 loadIssues）：门户自己的写操作（建单 / 改状态 / 评论）和
	// Gitea webhook 事件落地后立刻清快照，下一次加载重新拉——改完马上能看到。
	// 其余写接口（偏好 / 设置 / 别名 / 阶段配置）不动工单，不清。
	// 只认成功的写：被拒的请求（验签失败 401、参数错误 400）没有改任何东西，不该把缓存冲掉。
	if (
		res.status < 400 &&
		event.request.method !== "GET" &&
		event.request.method !== "HEAD" &&
		(event.url.pathname.startsWith("/api/issues") || event.url.pathname === "/api/events")
	) {
		invalidateIssues();
	}
	// HTML 文档一律 no-store：部署会更换 /_app/immutable 的内容哈希，浏览器或"云加速"代理
	// 一旦缓存旧 HTML，引用的旧哈希 CSS/JS 已被部署清掉（NAS 每次部署 rm -rf 重建），
	// 整页就退化成无样式裸 HTML（2026-12-05 平板端实录）。HTML 只有十几 KB，局域网直取无压力；
	// /_app/immutable 静态资源保持一年 immutable 缓存不受影响。
	if ((res.headers.get("content-type") ?? "").includes("text/html")) {
		res.headers.set("cache-control", "private, no-store");
		// no-store 之下 etag 永远不会被再验证，留着只会误导
		res.headers.delete("etag");
		res.headers.set("X-Content-Type-Options", "nosniff");
		res.headers.set("Referrer-Policy", "same-origin");
		// ── /api/reports/view 例外（安1 的落地缺口，2026-12-09 线上实录）──
		// 这个响应必须被门户自己的 <iframe sandbox> 嵌入，且它自带 `sandbox allow-scripts` CSP
		// （把日报变成不透明源）。全局头里的 frame-ancestors 'none' + X-Frame-Options: DENY
		// 会把它盖成「禁止嵌入」，日报 iframe 直接显示成「拒绝连接」错误页。
		if (path === "/api/reports/view") return res;
		// ── 安全头（复审 P1-6）：防点击劫持 / CSP ──
		// img-src 放行 Gitea 与思源源：工单正文附件图、思源资源都从那两个源直出。
		const extraOrigins = [GITEA_BASE, SIYUAN_HOST].filter(Boolean).map((o) => new URL(o).origin);
		const imgSrc = ["'self'", "data:", "blob:", ...new Set(extraOrigins)].join(" ");
		const csp = `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src ${imgSrc}; font-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
		res.headers.set("Content-Security-Policy", csp);
		res.headers.set("X-Frame-Options", "DENY");
	}
	return res;
};

export const handleError: HandleServerError = ({ kind, error, event }) => {
	// Kit 3 起，预期内的错误（404 等 framework 错误、error() 抛出的 app 错误、校验错误）也会进这里。
	// 只有真正意外的错误才写错误日志并改写文案；其余保留各自的 status 与 message，别把 404 说成 500。
	if (kind !== "unknown") return;
	appendError(
		"server",
		(event.route?.id ?? "?") + " " + (error instanceof Error ? error.stack ?? error.message : String(error))
	);
	return { status: 500, message: "服务器内部错误（已记录日志）" };
};
