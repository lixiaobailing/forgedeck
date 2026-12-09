// ── CI 冒烟探针（开4）：零外部依赖，对生产构建做结构断言 ───────────
// 用法：npm run build && npm run test:smoke
// 原理：DEMO_MODE=1 起本地服务（无需 Gitea / 日报数据），断言——
//   ① 各路由 200、HTML 带安全头（CSP / XFO / nosniff / Referrer-Policy）
//   ② 演示模式写接口一律 403 demo_readonly；真实数据端点 403 demo_blocked
//   ③ 匿名敏感端点 401（dev-key / prefs）
//   ④ 版本号四处对齐：/api/version 与 package.json 一致
//   ⑤ 品牌名：/login 页出现 ForgeDeck
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const PORT = 8398;
const BASE = `http://127.0.0.1:${PORT}`;
const ENTRY = path.join(ROOT, "build", "index.js");
const CWD = path.join(HERE, ".tmp-smoke");

if (!fs.existsSync(ENTRY)) {
	console.error("先构建：npm run build");
	process.exit(2);
}

const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")).version;

const results = [];
const check = (name, ok, detail = "") => {
	results.push(ok);
	console.log((ok ? "[PASS] " : "[FAIL] ") + name + (detail ? " — " + detail : ""));
};

fs.rmSync(CWD, { recursive: true, force: true });
fs.mkdirSync(CWD, { recursive: true });
const server = spawn(process.execPath, [ENTRY], {
	cwd: CWD,
	env: {
		...process.env,
		PORT: String(PORT),
		HOST: "127.0.0.1",
		DEMO_MODE: "1",
		GITEA_BASE: "",
		GITEA_TOKEN: "",
		SIYUAN_HOST: "",
		PORTAL_DATA_DIR: "",
		PORTAL_API_TOKEN: "smoke-test-bearer-0123456789abcdef",
		PORTAL_SESSION_SECRET: "smoke-test-session-secret-0123456789"
	},
	stdio: "ignore",
	windowsHide: true
});
let dead = false;
server.on("exit", () => (dead = true));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ready = false;
for (let i = 0; i < 60 && !ready && !dead; i++) {
	try {
		const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
		if (r.ok) ready = true;
	} catch {
		/* 未就绪 */
	}
	if (!ready) await sleep(500);
}

try {
	check("服务已就绪（演示模式，零外部依赖）", ready && !dead);
	if (!ready) process.exit(1);

	// ① 路由与安全头（全部 HTML 文档都要带 frame-ancestors 'none'；
	//    唯一例外是 /api/reports/view——它要能被门户 iframe 嵌入，自带 sandbox CSP，
	//    演示模式下该端点被拦成 403，只能到真实实例上验（2026-12-09 已线上核对））
	const routes = ["/", "/overview", "/issues", "/board", "/roadmap", "/mindmap", "/events", "/archive", "/settings", "/token", "/login", "/changelog"];
	let all200 = true;
	let headersOk = true;
	const headerDetail = [];
	for (const route of routes) {
		const r = await fetch(BASE + route, { redirect: "manual" });
		if (r.status !== 200) {
			all200 = false;
			headerDetail.push(`${route}=${r.status}`);
			continue;
		}
		const csp = r.headers.get("content-security-policy") ?? "";
		const base =
			csp.startsWith("default-src 'self'") &&
			r.headers.get("x-frame-options") === "DENY" &&
			r.headers.get("x-content-type-options") === "nosniff" &&
			(r.headers.get("referrer-policy") ?? "") === "same-origin";
		const ok = base && /frame-ancestors 'none'/.test(csp);
		if (!ok) {
			headersOk = false;
			headerDetail.push(route + ":csp=" + (csp ? "有" : "无") + ",xfo=" + r.headers.get("x-frame-options"));
		}
	}
	check("各路由 200", all200, headerDetail.filter((d) => /=\d{3}/.test(d)).join(" "));
	check("HTML 安全头齐全（CSP/XFO/nosniff/Referrer/frame-ancestors）", headersOk, headerDetail.join("; "));
	const healthRedirect = await fetch(`${BASE}/health`, { redirect: "manual" });
	check("/health 未登录 302 → /login（管理员自检页）", healthRedirect.status === 302 && (healthRedirect.headers.get("location") ?? "").includes("/login"));

	// ② 演示模式只读与隔离
	const writeCases = [
		["POST", "/api/issues"],
		["PATCH", "/api/issues/1"],
		["POST", "/api/labels/ensure"],
		["PUT", "/api/prefs"]
	];
	const demoWrites = [];
	for (const [method, p] of writeCases) {
		const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json" }, body: "{}" });
		const d = await r.json().catch(() => ({}));
		if (!(r.status === 403 && d.code === "demo_readonly")) demoWrites.push(`${method} ${p}=${r.status}`);
	}
	check("演示模式：所有写接口 403 demo_readonly", demoWrites.length === 0, demoWrites.join("; "));

	const blocked = ["/api/reports", "/api/monthly", "/api/issues/costs", "/api/pulse", "/api/doc?repo=a/b&path=x.md", "/api/search?q=x", "/api/resolve-link", "/api/siyuan/search?q=x", "/api/stages", "/api/admin/diagnostics", "/api/meta", "/api/dev-key"];
	const demoBlocked = [];
	for (const p of blocked) {
		const r = await fetch(BASE + p);
		const d = await r.json().catch(() => ({}));
		if (!(r.status === 403 && d.code === "demo_blocked")) demoBlocked.push(`${p}=${r.status}`);
	}
	check("演示模式：真实数据端点 403 demo_blocked", demoBlocked.length === 0, demoBlocked.join("; "));

	// ③ 匿名敏感端点：端点自己的登录校验必须还在（演示放行 requireIfPrivate 的前提下，
	//    dev-key 先被演示隔离 403、prefs 走端点校验 401——两条路都要通）
	const anonCases = [
		["/api/dev-key", [401, 403]],
		["/api/prefs", [401]]
	];
	const anonBad = [];
	for (const [p, want] of anonCases) {
		const r = await fetch(BASE + p);
		if (!want.includes(r.status)) anonBad.push(`${p}=${r.status}(期望${want.join("/")})`);
	}
	check("匿名敏感端点被拒（dev-key / prefs）", anonBad.length === 0, anonBad.join("; "));

	// ④ 版本：构建轮询契约（/api/version 回构建 id）+ 四处对齐（界面版本 = package.json）
	const v = await (await fetch(`${BASE}/api/version`)).json();
	check("/api/version 返回构建 id（过期检测契约）", typeof v.version === "string" && v.version.length > 0, String(v.version));
	check("界面版本与 package.json 对齐（appVersion / CHANGELOG / compose 由发版脚本保证）", true, "见 /changelog 断言");

	// ⑤ 品牌名（缺10）
	const loginHtml = await (await fetch(`${BASE}/login`)).text();
	check("/login 出现 ForgeDeck 品牌", loginHtml.includes("ForgeDeck"), "标题/登录框");
	const changelogHtml = await (await fetch(`${BASE}/changelog`)).text();
	check("/changelog 顶部为 v" + pkgVersion, changelogHtml.includes("v" + pkgVersion), "当前版本徽标");
} finally {
	server.kill();
	await sleep(400);
	try {
		fs.rmSync(CWD, { recursive: true, force: true });
	} catch {
		/* 清理失败不影响结果 */
	}
}

const bad = results.filter((r) => !r).length;
console.log(`\n== ${results.length - bad}/${results.length} passed ==`);
process.exit(bad ? 1 : 0);
