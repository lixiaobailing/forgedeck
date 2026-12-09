// ── /api/issues/[n] ── 工单详情 + 门户内全部操作 ────────────────
// GET   详情 + 评论 + 关联单摘要（可见性关闭时需 Bearer）
// PATCH 编辑：title / body / due / assignees / addLabels / bucket / state / claim
// POST  评论（body 文本；@账号 会原样发给 Gitea，产生提及）
// 🔴 只动自己的单：平台不拦越权（实测），所以这里显式校验。
//    例外：Gitea 管理员可以动任何单（制作人清「待拍板」单需要）。
import type { RequestHandler } from "./$types";

import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { hasValidBearer, requireIfPrivate } from "#lib/server/machineAuth.ts";
import { claimIssue, moveToBucket, replaceLabels, resolveRepo } from "#lib/server/issueOps.ts";
import { getUserPrefs } from "#lib/server/db.ts";
import { roleToken, bucketOf, extractRefs, extractIssueRefs, loadIssues, type GIssue } from "#lib/server/gitea.ts";
import { toIssueViews, type IssueView } from "#lib/server/issueView.ts";
import { isDemo, demoIssueDetail, demoSeedOf } from "#lib/server/demo.ts";

const MAX_TITLE = 200;
const MAX_BODY = 8000;
const MAX_COMMENT = 4000;

/** Gitea 错误文案：401 时给出可操作提示（会话 token 失效多因在其它设备登录过） */
const giteaErr = (status: number): string =>
	"gitea " + status + (status === 401 ? "（你的 Gitea 登录凭据已失效，请退出后重新登录）" : "");

// ── GET：详情 ──
export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const { params, url } = event;
	const n = Number(params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(url);
	if (!repo) return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });

	// ── 演示模式：夹具详情，零网络（写请求已被 hooks 层统一拦截）──
	if (isDemo()) {
		const d = demoIssueDetail(n, repo || null);
		if (!d) return Response.json({ ok: false, error: "演示数据里没有这张单" }, { status: 404 });
		const relatedNums = extractIssueRefs(d.issue.body, n);
		const related: Array<{ n: number; title: string; state: string; bucket: string }> = [];
		for (const rn of relatedNums) {
			const s = demoSeedOf(rn, d.repo);
			if (s) related.push({ n: rn, title: s.title, state: s.state, bucket: bucketOf(s.labels, s.state) });
		}
		return Response.json({
			ok: true,
			repo: d.repo,
			authStale: false,
			defaultBranch: "main",
			issue: {
				number: d.issue.number,
				title: d.issue.title,
				body: d.issue.body,
				state: d.issue.state,
				labels: d.issue.labels,
				labelColors: d.issue.labelColors,
				assignees: d.issue.assignees,
				author: d.issue.author,
				refs: extractRefs(d.issue.body),
				related,
				children: [],
				created: d.issue.created,
				updated: d.issue.updated,
				due: d.issue.due
			},
			comments: d.issue.comments
		});
	}
	const userToken = event.locals.user?.token ?? "";
	const producerToken = roleToken("制作人") ?? "";
	const machine = hasValidBearer(event);

	/** 详情三连（工单 / 评论 / 仓库信息）——凭据回退时需要整组重试 */
	const fetchCore = (t: string) =>
		Promise.all([
			giteaRepoAsUser(t, "GET", repo, `/issues/${n}`),
			giteaRepoAsUser(t, "GET", repo, `/issues/${n}/comments`),
			// 仓库信息拿默认分支：正文里的相对链接（rules/xxx.md、/attachments/…）要重写回 Gitea
			giteaRepoAsUser(t, "GET", repo, "").catch(() => null)
		]);

	const token = machine || !event.locals.user ? producerToken || userToken : userToken || producerToken;
	let [issueR, commentsR, repoR] = await fetchCore(token);
	// 复审 P0-1：登录用户 401 不再静默提权到制作人令牌——返回 401 让前端提示重新登录
	//（静默提权会让「看起来是自己的数据」实际以制作人权限打开；机器 Bearer 与匿名公开读不受影响）
	const authStale = false;
	if (issueR.status === 401 && !machine && event.locals.user) {
		return Response.json({ ok: false, error: giteaErr(401), code: "auth_stale" }, { status: 401 });
	}
	if (issueR.status >= 300) {
		return Response.json({ ok: false, error: giteaErr(issueR.status) }, { status: 502 });
	}
	const defaultBranch =
		repoR && repoR.status < 300 ? ((repoR.data as { default_branch?: string }).default_branch ?? "") : "";
	const issue = issueR.data as {
		number: number; title: string; body: string; state: string;
		created_at: string; updated_at: string; due_date?: string | null;
		labels: Array<{ name: string; color: string }>; assignees: Array<{ login: string }> | null;
		user: { login: string };
	};
	const labels = (issue.labels ?? []).map((l) => l.name);

	// 关联单 / 反向子单：从工单快照算（速4）——与列表页同一份 toIssueViews 解析。
	// 此前最多 8 次逐单 GET + 1 次搜索（12 次往返），现在一次快照读（命中 15s 缓存时零往返）。
	// 快照按制作人令牌的范围取（与列表页同口径）；快照不可用时回退逐单拉取。
	const relatedNums = extractIssueRefs(issue.body ?? "", n);
	let related: Array<{ n: number; title: string; state: string; bucket: string }> = [];
	let children: Array<{ n: number; title: string; state: string; bucket: string }> = [];
	const snap = await loadIssues(repo, "all", roleToken("制作人") || token).catch(() => null as GIssue[] | null);
	if (snap && snap.length) {
		const views = toIssueViews(snap, repo);
		const byNum = new Map(views.map((v) => [v.n, v] as const));
		const selfKey = repo + "#" + n;
		related = relatedNums
			.slice(0, 8)
			.map((rn) => byNum.get(rn))
			.filter((v): v is IssueView => !!v)
			.map((v) => ({ n: v.n, title: v.title, state: v.state, bucket: v.bucket }));
		children = views
			.filter((v) => v.refKeys.includes(selfKey))
			.slice(0, 8)
			.map((v) => ({ n: v.n, title: v.title, state: v.state, bucket: v.bucket }));
		related.sort((a, b) => a.n - b.n);
		children.sort((a, b) => a.n - b.n);
	} else {
		// 快照不可用（Gitea 拉取失败等）：维持旧逐单路径，能拿多少算多少
		await Promise.all(
			relatedNums.slice(0, 8).map(async (rn) => {
				const r = await giteaRepoAsUser(token ?? "", "GET", repo, `/issues/${rn}`).catch(() => null);
				if (r && r.status < 300) {
					const d = r.data as { number: number; title: string; state: string; labels: Array<{ name: string }> };
					related.push({
						n: d.number,
						title: d.title,
						state: d.state,
						bucket: bucketOf((d.labels ?? []).map((l) => l.name), d.state)
					});
				}
			})
		);
		related.sort((a, b) => a.n - b.n);
		try {
			const lr = await giteaRepoAsUser(token ?? "", "GET", repo, `/issues?state=all&type=issues&limit=50&q=${encodeURIComponent("#" + n)}`);
			if (lr.status < 300) {
				for (const d of lr.data as Array<{ number: number; title: string; state: string; body: string; labels: Array<{ name: string }> }>) {
					if (extractIssueRefs(d.body ?? "", d.number).includes(n)) {
						children.push({ n: d.number, title: d.title, state: d.state, bucket: bucketOf((d.labels ?? []).map((l) => l.name), d.state) });
					}
				}
			}
		} catch {
			/* 反向引用是辅助信息，失败不影响详情 */
		}
		children.sort((a, b) => a.n - b.n);
	}

	return Response.json({
		ok: true,
		repo,
		authStale,
		defaultBranch: defaultBranch || "main",
		issue: {
			number: issue.number,
			title: issue.title,
			body: issue.body ?? "",
			state: issue.state,
			labels,
			labelColors: issue.labels ?? [],
			assignees: (issue.assignees ?? []).map((a) => a.login),
			author: issue.user?.login ?? "",
			refs: extractRefs(issue.body ?? ""),
			related,
			children,
			created: issue.created_at,
			updated: issue.updated_at,
			due: issue.due_date ?? null
		},
		comments: ((commentsR.status < 300 ? commentsR.data : []) as Array<{ id: number; user: { login: string }; created_at: string; updated_at?: string; body: string }>).map(
			(c) => ({ id: c.id, login: c.user?.login ?? "?", created: c.created_at, updated: c.updated_at ?? c.created_at, body: c.body })
		)
	});
};

// ── PATCH：编辑 / 操作 ──
export const PATCH: RequestHandler = async (event) => {
	const user = event.locals.user;
	const machine = hasValidBearer(event); // 机器 Bearer（机器人插件/执行器）：以制作人令牌全权操作
	if (!user && !machine) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const { params, request, url } = event;
	const n = Number(params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(url);
	if (!repo) return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });
	const token = user?.token ?? roleToken("制作人");
	if (!token) return Response.json({ ok: false, error: "服务端未配置令牌" }, { status: 500 });

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	if (!body || typeof body !== "object") {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}

	// 🔴 只动自己的单：先读当前单核对指派人（管理员/机器令牌除外）
	// 机器 Bearer 的操作者账号：PORTAL_MACHINE_LOGIN（未配置时为 portal，仅用于标注与认领归属）
	const actorLogin = user?.login ?? (process.env.PORTAL_MACHINE_LOGIN?.trim() || "portal");
	const actorAdmin = user?.isAdmin ?? true;
	let curLabelNames: string[] = [];
	// 归属校验对【所有写操作】生效，包括 claim（复审 P1-4：普通用户不得抢认领他人的单）
	{
		const cur = await giteaRepoAsUser(token, "GET", repo, `/issues/${n}`);
		if (cur.status >= 300) return Response.json({ ok: false, error: giteaErr(cur.status) }, { status: 502 });
		const curAssignees = (((cur.data as { assignees?: Array<{ login: string }> | null }).assignees) ?? []).map((a) => a.login);
		// 速5：这次读到的标签直接带给 moveToBucket / claimIssue，省一次重复读取
		curLabelNames = (((cur.data as { labels?: Array<{ name: string }> }).labels) ?? []).map((l) => l.name);
		// 无人认领的单，任何登录用户都可以动（制作人代操作、测试关单等）；有人认领则只有本人或管理员
		if (curAssignees.length && !curAssignees.includes(actorLogin) && !actorAdmin) {
			return Response.json(
				{
					ok: false,
					error: body.claim === true
						? "这张单已由 " + curAssignees.join("、") + " 认领，只有本人或管理员能操作"
						: "这张单指派给了 " + curAssignees.join("、") + "，只能由本人或管理员操作",
					code: "not_assignee"
				},
				{ status: 403 }
			);
		}
	}

	// 认领
	if (body.claim === true) {
		const err = await claimIssue(token, repo, n, actorLogin, curLabelNames);
		return err ? Response.json({ ok: false, error: err }, { status: 502 }) : Response.json({ ok: true, claimed: true });
	}

	// 拖列 / 换状态桶：是否关单看操作者工作流列配置里的「完成列」标记
	// （设置页可把任意列勾成完成列；没配置时退回默认规则：仅「已完成」关单）
	if (typeof body.bucket === "string" && Object.hasOwn(BUCKET_SAFE, body.bucket)) {
		let close: boolean | undefined;
		try {
			const raw = user ? getUserPrefs(user.login)["columns"] : undefined;
			const cols = typeof raw === "string" ? (JSON.parse(raw) as Array<{ name: string; done?: boolean }>) : null;
			const col = cols?.find((c) => c && c.name === body.bucket);
			if (col) close = !!col.done;
		} catch {
			/* 配置损坏时走默认规则 */
		}
		const err = await moveToBucket(token, repo, n, body.bucket, close, curLabelNames);
		return err ? Response.json({ ok: false, error: err }, { status: 502 }) : Response.json({ ok: true, bucket: body.bucket });
	}

	// 通用编辑：title / body / due / assignees / state（走 PATCH）+ labels（走 PUT /labels）
	const payload: Record<string, unknown> = {};
	if (typeof body.title === "string") {
		const t = body.title.trim().slice(0, MAX_TITLE);
		if (!t) return Response.json({ ok: false, error: "标题不能为空" }, { status: 400 });
		payload.title = t;
	}
	if (typeof body.body === "string") payload.body = body.body.slice(0, MAX_BODY);
	if ("due" in body) payload.due_date = typeof body.due === "string" && body.due ? body.due : null;
	if (Array.isArray(body.assignees)) {
		payload.assignees = body.assignees.filter((a): a is string => typeof a === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(a)).slice(0, 5);
	}
	if (typeof body.state === "string" && (body.state === "open" || body.state === "closed")) payload.state = body.state;

	const hasLabels = Array.isArray(body.labels);
	if (Object.keys(payload).length === 0 && !hasLabels) {
		return Response.json({ ok: false, error: "无可执行操作" }, { status: 400 });
	}
	if (Object.keys(payload).length > 0) {
		const r = await giteaRepoAsUser(token, "PATCH", repo, `/issues/${n}`, payload);
		if (r.status >= 300) return Response.json({ ok: false, error: giteaErr(r.status) }, { status: 502 });
	}
	if (hasLabels) {
		const want = (body.labels as unknown[])
			.filter((l): l is string => typeof l === "string" && l.length > 0 && l.length <= 40)
			.slice(0, 12);
		const err = await replaceLabels(token, repo, n, want);
		if (err) return Response.json({ ok: false, error: err }, { status: 400 });
	}
	return Response.json({ ok: true });
};

/** 桶名安全表（防原型链：用 hasOwn 不用 in） */
const BUCKET_SAFE: Record<string, true> = {
	待认领: true, 进行中: true, 待拍板: true, 挂起: true, 升级: true, 已完成: true
};

// ── POST：评论 ──
export const POST: RequestHandler = async (event) => {
	const user = event.locals.user;
	const machine = hasValidBearer(event);
	if (!user && !machine) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const { params, request, url } = event;
	const n = Number(params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(url);
	if (!repo) return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });
	const token = user?.token ?? roleToken("制作人");
	if (!token) return Response.json({ ok: false, error: "服务端未配置令牌" }, { status: 500 });

	let body: { body?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const text = typeof body.body === "string" ? body.body.trim().slice(0, MAX_COMMENT) : "";
	if (!text) return Response.json({ ok: false, error: "评论不能为空" }, { status: 400 });

	const r = await giteaRepoAsUser(token, "POST", repo, `/issues/${n}/comments`, { body: text });
	if (r.status >= 300) return Response.json({ ok: false, error: giteaErr(r.status) }, { status: 502 });
	return Response.json({ ok: true });
};
