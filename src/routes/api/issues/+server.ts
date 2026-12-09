// ── POST /api/issues ── 建单（机器人 Bearer / 登录用户 均可）─────
// 标签经 resolveLabelIds 校验在目标仓库标签表内并转为整数 ID（Gitea POST /issues 要求 []int64）。
import type { RequestHandler } from "./$types";

import { apiToken, hasValidBearer } from "#lib/server/machineAuth.ts";
import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { resolveLabelIds, isAllowedRepo, type IssueLabels } from "#lib/server/issueOps.ts";
import { getProject } from "#lib/server/db.ts";
import { GITEA_BASE, REPO_DEFAULT, roleToken } from "#lib/server/gitea.ts";

const MAX_TITLE = 200;
const MAX_BODY = 8000;

export const POST: RequestHandler = async (event) => {
	// 机器 Bearer 或 登录会话 二选一
	const isMachine = !!apiToken() && hasValidBearer(event);
	const user = event.locals.user;
	if (!isMachine && !user) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	// 用谁的身份建：登录用户用自己（审计显示本人）；机器用制作人令牌
	const token = user ? user.token : roleToken("制作人");
	if (!token) return Response.json({ ok: false, error: "服务端未配置令牌" }, { status: 500 });

	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return Response.json({ ok: false, error: "bad json" }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const b = body as Record<string, unknown>;
	const title = typeof b.title === "string" ? b.title.trim().slice(0, MAX_TITLE) : "";
	if (!title) return Response.json({ ok: false, error: "title required" }, { status: 400 });
	const desc = typeof b.body === "string" ? b.body.trim().slice(0, MAX_BODY) : "";

	// 仓库：?project=<id> 或 body.repo（owner/repo，安7：必须过仓库白名单）；兜底 = GITEA_DEFAULT_REPO
	const projectId = event.url.searchParams.get("project") ?? (typeof b.project === "string" ? b.project : "");
	const project = projectId ? getProject(projectId) : null;
	const repo =
		project?.repo ?? (typeof b.repo === "string" && isAllowedRepo(b.repo) ? b.repo : REPO_DEFAULT);

	// 标签：过滤非法值与废弃的 status:*，以目标仓库真实标签表校验并映射整数 ID
	const rawLabels: string[] = Array.isArray(b.labels)
		? b.labels.filter((l): l is string => typeof l === "string" && l.length > 0 && l.length <= 40 && !l.startsWith("status:"))
		: ["⏳待认领"];
	// 同仓多项目：指定了 ?project= 且有筛选标签时自动补上项目标签，防止建出的单脱离该项目视图
	if (project?.label && !rawLabels.includes(project.label)) {
		rawLabels.push(project.label);
	}
	const labels: string[] = [...new Set(rawLabels)].slice(0, 12);
	const assignees: string[] = Array.isArray(b.assignees)
		? [...new Set(b.assignees.filter((a): a is string => typeof a === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(a)))].slice(0, 5)
		: [];

	const { ids: labelIds, error: bad } = await resolveLabelIds(token, repo, labels);
	if (bad) return Response.json({ ok: false, error: bad }, { status: 400 });

	const createPayload: Record<string, unknown> = {
		title,
		body: desc,
		labels: labelIds,
		assignees
	};
	if (typeof b.due === "string" && b.due.trim()) {
		const dt = new Date(b.due);
		if (!Number.isNaN(dt.getTime())) createPayload.due_date = dt.toISOString();
	}

	const r = await giteaRepoAsUser(token, "POST", repo, "/issues", createPayload);
	if (r.status >= 300) {
		// 401：登录用户的会话 token 已失效（例：在其它设备登录过），给出可操作提示
		const msg = "gitea " + r.status + (r.status === 401 && user ? "（你的 Gitea 登录凭据已失效，请退出后重新登录）" : "");
		return Response.json({ ok: false, error: msg }, { status: 502 });
	}
	const created = r.data as IssueLabels & { number: number };
	return Response.json({
		ok: true,
		number: created.number,
		repo,
		url: `${GITEA_BASE}/${repo}/issues/${created.number}`,
		labels: (created.labels ?? []).map((l) => (typeof l === "string" ? l : (l as { name: string }).name))
	});
};
