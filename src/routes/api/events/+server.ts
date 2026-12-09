// ── /api/events ── Gitea webhook 接收 + 事件流水查询 ─────────────
// POST：Gitea webhook（issues / issue_comment / ping）。安全：HMAC-SHA256
// 验签（secret = PORTAL_API_TOKEN 环境变量，与 Gitea webhook 配置一致）。
// GET：最近事件（AstrBot 插件轮询播报用）。
import crypto from "node:crypto";

import type { RequestHandler } from "./$types";

import { insertEvent, listEvents, deleteEvents } from "#lib/server/db.ts";
import { applyAutomation } from "#lib/server/automation.ts";
import { requireIfPrivate, requestHasValidBearer } from "#lib/server/machineAuth.ts";
import { loadMilestones, roleToken } from "#lib/server/gitea.ts";

const MAX_BODY = 262144; // 256KB 上限

/**
 * 安2：按字节读取并当场截断。
 * 旧写法是 `request.text()` 读完整个 body 再判长度——这个端点必须匿名可达，
 * 于是任何人都能先让服务端把任意大的请求体读进内存，再收到一句 413。
 * 现在先看 content-length（声明超限直接拒），读取过程中累计字节，超限即取消流。
 */
async function readCapped(request: Request, cap: number): Promise<string | null> {
	const declared = Number(request.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > cap) return null;
	if (!request.body) return "";
	const reader = request.body.getReader();
	const parts: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > cap) {
			await reader.cancel();
			return null;
		}
		parts.push(value);
	}
	const buf = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		buf.set(p, off);
		off += p.byteLength;
	}
	return new TextDecoder().decode(buf);
}

function verifySignature(raw: string, signatureHeader: string | null): boolean {
	// 安6：webhook 密钥独立配置（PORTAL_WEBHOOK_SECRET）；未配置时回退机器 Bearer（旧行为）。
	// 共用一把钥匙时，能在 Gitea 后台看到 webhook 配置的人 = 持有制作人级 API 令牌。
	const secret = process.env.PORTAL_WEBHOOK_SECRET?.trim() || process.env.PORTAL_API_TOKEN;
	if (!secret) return false; // 未配置 secret 时拒绝所有写入
	if (!signatureHeader) return false;
	const mac = crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
	// Gitea 发裸 hex（X-Gitea-Signature）；兼容 GitHub 风格的 "sha256=" 前缀
	const given = signatureHeader.startsWith("sha256=") ? signatureHeader.slice(7) : signatureHeader;
	const a = Buffer.from(mac);
	const b = Buffer.from(given.toLowerCase());
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const POST: RequestHandler = async ({ request }) => {
	const raw = await readCapped(request, MAX_BODY);
	if (raw === null) return Response.json({ ok: false, error: "payload too large" }, { status: 413 });
	// 两条可信通道：Gitea webhook（HMAC 验签）与机器 Bearer（本机日报同步任务报警报等）。
	// 两者共用同一个 secret，权限模型一致（持 Bearer 者本就能经 /api/issues 建单）。
	if (!verifySignature(raw, request.headers.get("x-gitea-signature")) && !requestHasValidBearer(request)) {
		return Response.json({ ok: false, error: "invalid signature" }, { status: 401 });
	}

	let body: any;
	try {
		body = JSON.parse(raw);
	} catch {
		return Response.json({ ok: false, error: "bad json" }, { status: 400 });
	}

	const event = String(request.headers.get("x-gitea-event") ?? (body.event ? "system" : "unknown"));
	const action = String(body.action ?? "");
	const issue = body.issue ?? {};
	const number = Number(issue.number ?? 0);
	const title = String(issue.title ?? body.title ?? "").slice(0, 200);
	const actor = String(body.sender?.login ?? body.actor ?? "").slice(0, 60);
	// 多仓：仓库取自事件体 repository.full_name；部分事件（如 issue_label）不带该字段，
	// 兜底从 issue.url（.../repos/{owner}/{repo}/issues/{n}）解析
	let repo = String(body.repository?.full_name ?? "").slice(0, 120);
	if (!repo) {
		const m = String(issue.url ?? "").match(/\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\//);
		if (m) repo = m[1];
	}

	// 提取评论或工单正文中的 @提及（3.3 评论 @角色 优先提醒）
	const commentBody = typeof body.comment?.body === "string" ? body.comment.body : "";
	const sourceText = event === "issue_comment" ? commentBody : event === "issues" && action === "opened" ? String(issue.body ?? "") : "";
	const mentions: string[] = [];
	if (sourceText) {
		for (const m of sourceText.matchAll(/(?:^|[\s(（【,:;，：])@([A-Za-z0-9][A-Za-z0-9_.-]{0,38})/g)) {
			const name = m[1].toLowerCase();
			if (name !== actor.toLowerCase() && !mentions.includes(name)) mentions.push(name);
		}
	}
	const snippet = commentBody ? commentBody.replace(/\s+/g, " ").trim().slice(0, 120) : "";

	// ping / label / assign / comment 等事件也落库，便于确认链路与追溯。
	// 系统事件（本机同步任务报警报等）直接带 event/action/title/actor/snippet/ts，
	// 不带 Gitea 的 issue 结构；ts 不可信或缺省时取当前时间。
	const bodyTs = Date.parse(String(body.ts ?? ""));
	insertEvent({
		ts: Number.isFinite(bodyTs) ? new Date(bodyTs).toISOString() : new Date().toISOString(),
		event: event === "system" ? "system" : event,
		action,
		issueNumber: number,
		title,
		actor,
		repo,
		mentions: mentions.slice(0, 8),
		snippet
	});

	// 自动化规则：Gitea 事件 → 看板列（状态标签同步），异步应用不阻塞响应
	if (event === "issues" && number > 0 && repo && ["opened", "closed", "reopened"].includes(action)) {
		void applyAutomation(`issues.${action}`, number, repo).catch(() => {});
	}

	// 打版本标签 → 阶段出口检查：refs/tags/v0.5 与该仓未关闭里程碑标题对上时，
	// 检查阶段工单是否全部完成，结果落一条系统事件（机器人转 IM 播报）。异步做，不阻塞 webhook 响应。
	if (event === "push" && typeof body.ref === "string" && body.ref.startsWith("refs/tags/") && repo) {
		const tag = body.ref.slice("refs/tags/".length);
		void (async () => {
			try {
				const token = roleToken("制作人");
				if (!token) return;
				const tagLower = tag.toLowerCase();
				const hit = (await loadMilestones(repo, token)).find(
					(m) => m.state === "open" && m.title.toLowerCase().includes(tagLower)
				);
				if (!hit) return;
				const total = hit.open_issues + hit.closed_issues;
				insertEvent({
					ts: new Date().toISOString(),
					event: "system",
					action: "tag_check",
					issueNumber: 0,
					title:
						hit.open_issues === 0
							? `标签 ${tag}：阶段「${hit.title}」${hit.closed_issues}/${total} 张全部完成——对照出口标准，齐了就可以收口`
							: `标签 ${tag}：阶段「${hit.title}」还有 ${hit.open_issues}/${total} 张未完成——先收口再打标`,
					actor: "stage-guard",
					repo,
					mentions: [],
					snippet: ""
				});
			} catch {
				/* 里程碑查询失败：静默（push 本身已落库） */
			}
		})();
	}

	return Response.json({ ok: true });
};

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const { url } = event;
	const since = Number(url.searchParams.get("since") ?? "0") || 0;
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "20") || 20, 1), 100);
	const mention = (url.searchParams.get("mention") ?? "").trim().replace(/^@/, "");
	return Response.json({ events: listEvents(since, limit, mention || undefined) });
};

// DELETE：删除事件（仅【登录的 Gitea 管理员】）。不能只看 requireIfPrivate——
// 机器 Bearer 也能过那道闸，删除是破坏性操作，必须明确是人在管理界面操作。
export const DELETE: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可删除事件" }, { status: 403 });
	let body: { ids?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	if (!Array.isArray(body.ids) || !body.ids.length) {
		return Response.json({ ok: false, error: "ids 必须是非空数组" }, { status: 400 });
	}
	const deleted = deleteEvents(body.ids.map(Number));
	return Response.json({ ok: true, deleted });
};
