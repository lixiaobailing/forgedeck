// 本地回归探针：对「本地生产构建」做整页断言，部署前跑一遍。
// 用法：npm run build && npm test
// 环境变量：GITEA_TOKEN（必填，读工单数据用）；GITEA_BASE / PORTAL_API_TOKEN 可选（本地默认值即可）。
// 原则（踩坑 55）：断言断结构、断关系（子集 / 一致性 / 日历不变量），不断会变的文案与数量。
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const PORT = 8299;
const BASE = `http://127.0.0.1:${PORT}`;
const GITEA = (process.env.GITEA_BASE ?? "").replace(/\/+$/, "");
const TOKEN = process.env.GITEA_TOKEN ?? "";
const SECRET = process.env.PORTAL_SESSION_SECRET ?? "local-test-session-secret-0123456789";
const TMP = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), ".tmp");

if (!TOKEN || !GITEA) {
	console.error("缺少环境变量 GITEA_TOKEN / GITEA_BASE（对准你的 Gitea 实例）");
	process.exit(2);
}

const results = [];
const check = (name, ok, detail = "") => {
	results.push(ok);
	console.log((ok ? "[PASS] " : "[FAIL] ") + name + (detail !== "" ? " — " + detail : ""));
};

function curl(url, { cookie = "", out = null, method = "", body = "", head = false } = {}) {
	const args = ["-s", "--max-time", "60", "-H", `Cookie: portal_session=${cookie}`, "-w", "\n%{http_code}"];
	if (method) args.push("-X", method);
	if (body) args.push("-H", "Content-Type: application/json", "-d", body);
	if (head) args.push("-o", "/dev/null");
	else if (out) args.push("-o", out);
	const r = spawnSync("curl", [...args, url], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
	if (r.error) throw r.error;
	const stdout = r.stdout ?? "";
	const nl = stdout.lastIndexOf("\n");
	const code = Number(stdout.slice(nl + 1).trim()) || 0;
	// 带 out 时正文写进了文件，读回来供断言使用
	const text = head ? "" : out && fs.existsSync(out) ? fs.readFileSync(out, "utf8") : stdout.slice(0, nl);
	return { code, text };
}

// 与 src/lib/server/auth.ts 的 signSession 同构（仅本地测试服务用，密钥不落盘）。
// ep = 会话吊销纪元：新库无 session_epoch 设置 → 纪元 1（缺7：旧探针缺此字段，
// 之前靠「无 ep 的旧 Cookie 放行」的过渡逻辑才能通过；v1.1 起无 ep 一律拒）。
function mintCookie(me) {
	const payload = {
		login: me.login,
		email: me.email,
		avatarUrl: me.avatar_url,
		isAdmin: !!me.is_admin,
		token: TOKEN,
		ep: 1,
		exp: Date.now() + 3600_000
	};
	const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const sig = crypto.createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
	return body + "." + sig;
}

const REL = /data-relkey="([^"]+)"/g;
const keys = (html) => {
	const out = new Set();
	for (const m of html.matchAll(REL)) out.add(m[1]);
	return out;
};

// ── 启动本地服务 ──
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
const server = spawn(process.execPath, ["build/index.js"], {
	// PORTAL_API_TOKEN 也给上：机器通道（Bearer/webhook）需要（本地测试值即可，不落盘）
	env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", PORTAL_SESSION_SECRET: SECRET, PORTAL_API_TOKEN: process.env.PORTAL_API_TOKEN || "local-test-bearer-0123456789abcdef" },
	stdio: "ignore",
	windowsHide: true
});
let serverDead = false;
server.on("exit", () => (serverDead = true));

const deadline = Date.now() + 20000;
while (Date.now() < deadline && !serverDead) {
	const ping = curl(`${BASE}/api/version`, { head: true });
	if (ping.code === 200) break;
	await new Promise((r) => setTimeout(r, 500));
}

try {
	check("本地服务已就绪", !serverDead, `端口 ${PORT}`);

	const meAuth = spawnSync(
		"curl",
		["-s", "--max-time", "20", "-H", `Authorization: token ${TOKEN}`, `${GITEA}/api/v1/user`],
		{ encoding: "utf8", windowsHide: true }
	);
	const user = JSON.parse(meAuth.stdout ?? "{}");
	check("Gitea 令牌可用", !!user.login, user.login ?? (meAuth.stderr || "").slice(0, 80));
	const cookie = mintCookie(user);

	// ── 页面与数据 ──
	const issuesAll = curl(`${BASE}/issues?state=all`, { cookie, out: path.join(TMP, "issues.html") });
	const issuesBodyQ = curl(`${BASE}/issues?state=closed&q=${encodeURIComponent("的")}`, { cookie, out: path.join(TMP, "issues_body_q.html") });
	const issuesNone = curl(`${BASE}/issues?state=all&q=zzz_no_such_word`, { cookie, out: path.join(TMP, "issues_none.html") });
	const issuesQ2 = curl(`${BASE}/issues?state=closed&q=${encodeURIComponent("程序2")}`, { cookie, out: path.join(TMP, "issues_q2.html") });
	const board = curl(`${BASE}/board`, { cookie, out: path.join(TMP, "board.html") });
	const roadmap = curl(`${BASE}/roadmap`, { cookie, out: path.join(TMP, "roadmap.html") });
	const login = curl(`${BASE}/login`, { head: true });

	check("页面全部 200", [issuesAll, board, roadmap, issuesNone].every((r) => r.code === 200), [issuesAll.code, board.code, roadmap.code, issuesNone.code].join(","));
	check("HTML 响应头 no-store", login.text === "" && login.code === 200);
	const headResp = spawnSync("curl", ["-s", "-o", "/dev/null", "-D", "-", "--max-time", "20", `${BASE}/login`], { encoding: "utf8", windowsHide: true });
	check("HTML 响应头 private, no-store", /cache-control:\s*private,\s*no-store/i.test(headResp.stdout ?? ""), (headResp.stdout ?? "").match(/cache-control:[^\r\n]*/i)?.[0] ?? "无");

	// ── 搜索关系 ──
	const all = keys(issuesAll.text);
	const q2 = keys(issuesQ2.text);
	const none = keys(issuesNone.text);
	check("全量列表非空", all.size > 10, String(all.size));
	check("无匹配词 → 0 行", none.size === 0, String(none.size));
	check("关键词命中 ⊆ 全量", q2.size === 0 || [...q2].every((k) => all.has(k)), `q2=${q2.size}`);

	// ── 载荷瘦身：正文只随 /issues 下发 ──
	const bodyHit = issuesBodyQ.text.match(/body:"((?:[^"\\]|\\.){300,})"/);
	check("列表页仍含正文（客户端按正文搜索）", !!bodyHit, bodyHit ? `${bodyHit[1].length} 字符` : "未找到长正文");
	if (bodyHit) {
		// 取该正文去转义后的一段特征片段，在其它页面里不应出现
		const frag = bodyHit[1]
			.slice(200, 260)
			.replace(/\\n/g, " ")
			.replace(/\s+/g, " ")
			.slice(0, 40);
		const inBoard = frag && board.text.includes(frag);
		const summary = curl(`${BASE}/api/summary?project=all`, { cookie, out: path.join(TMP, "summary.json") });
		check("看板页不下发正文", !inBoard, frag.slice(0, 24));
		check("summary 不含正文", frag === "" || !(summary.text ?? "").includes(frag));
	}

	// ── 阶段图日历不变量（按运行当月实时计算）──
	const now = new Date();
	const y = now.getUTCFullYear();
	const m = now.getUTCMonth();
	const first = new Date(Date.UTC(y, m, 1));
	const shift = (first.getUTCDay() + 6) % 7;
	const expectedLabels = [];
	for (let i = 0; i < 42; i++) expectedLabels.push(new Date(Date.UTC(y, m, 1 - shift + i)).getUTCDate());
	const cells = [...roadmap.text.matchAll(/<div class="min-h-\[86px\][^"]*"/g)];
	const labels = [...roadmap.text.matchAll(/font-mono text-\[10px\][^>]*>(\d+)<\/span>/g)].map((x) => Number(x[1]));
	check("月历 42 格", cells.length === 42, String(cells.length));
	check("月历首格 = 当月 1 日所在周的周一", JSON.stringify(labels.slice(0, 3)) === JSON.stringify(expectedLabels.slice(0, 3)), `实际 ${labels.slice(0, 3)} 期望 ${expectedLabels.slice(0, 3)}`);
	check("月历日号序列与真实日历一致（前 10 格）", JSON.stringify(labels.slice(0, 10)) === JSON.stringify(expectedLabels.slice(0, 10)), `实际 ${labels.slice(0, 10)}`);
	check("「今天」高亮存在", roadmap.text.includes("ring-acc/30"), `今天 = ${now.getUTCDate()} 号`);
	check("阶段图口径为 Token（无「执行墙钟」）", roadmap.text.includes("Token") && !roadmap.text.includes("执行墙钟"));

	// ── 看板文案 ──
	check("看板无「刚刚前更新」", !board.text.includes("刚刚前更新"));

	// ── 日报摘要接口 ──
	const digest = curl(`${BASE}/api/digest`, { cookie, out: path.join(TMP, "digest.json") });
	check("digest 可用", digest.code === 200 && digest.text.includes('"ok":true'));

	// ── 登录限流：假账号连错 5 次后应 429 ──
	const codes = [];
	for (let i = 1; i <= 6; i++) {
		const r = curl(`${BASE}/auth/login`, {
			method: "POST",
			body: JSON.stringify({ login: "zzz_rate_limit_probe", password: "wrong-" + i }),
			head: true
		});
		codes.push(r.code);
	}
	check("登录限流生效（第 5~6 次 429）", codes[4] === 429 && codes[5] === 429, codes.join(","));
	const other = curl(`${BASE}/auth/login`, {
		method: "POST",
		body: JSON.stringify({ login: "zzz_other_probe", password: "x" }),
		head: true
	});
	check("其他账号不受影响（401）", other.code === 401, String(other.code));
} finally {
	server.kill();
	try {
		fs.rmSync(TMP, { recursive: true, force: true });
	} catch {}
}

const bad = results.filter((r) => !r).length;
console.log(`\n== ${results.length - bad}/${results.length} passed ==`);
process.exit(bad ? 1 : 0);
