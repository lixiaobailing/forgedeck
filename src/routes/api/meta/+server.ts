// ── /api/meta ── 站点元信息（设置页 / 抽屉编辑用）────────────────
// GET：工作区、项目列表（含仓库）、成员、仓库标签表、数据源状态
//      ?project=<id> 按项目取标签表；?repo=owner/name 直接按仓库取（抽屉跨仓编辑用）
// PUT /api/meta/projects：保存项目（仅管理员）
// DELETE /api/meta/projects?id=：删除项目（仅管理员；内置项目不可删）
import type { RequestHandler } from "./$types";

import { roleToken, loadLabels, type GLabelFull } from "#lib/server/gitea.ts";
import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { listProjects, getProject, saveProject, deleteProject, withAliases, type Project } from "#lib/server/db.ts";
import { loadMembers } from "#lib/server/members.ts";
import { SIYUAN_HOST } from "#lib/server/siyuan.ts";
import { reportRoot } from "#lib/server/reports.ts";

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const GET: RequestHandler = async ({ url }) => {
	const token = roleToken("制作人");

	// 标签表：?repo= 优先（抽屉跨仓编辑），否则按 ?project= 的仓库
	const repoParam = url.searchParams.get("repo") ?? "";
	const pid = url.searchParams.get("project") ?? "all";
	const repo = REPO_RE.test(repoParam) ? repoParam : (getProject(pid)?.repo ?? "");
	let labels: GLabelFull[] = [];
	if (repo) {
		try {
			labels = await loadLabels(repo, token);
		} catch {
			labels = [];
		}
	}

	// 成员（5 分钟缓存）+ 实时别名
	let members: Array<{ login: string; fullName: string; avatarUrl: string; alias: string; displayName: string }> = [];
	const raw = await loadMembers();
	members = withAliases(raw);

	let reportDataOk = false;
	try {
		reportDataOk = !!reportRoot() && !!(await import("node:fs")).existsSync(reportRoot());
	} catch {
		reportDataOk = false;
	}

	return Response.json({
		ok: true,
		projects: listProjects(),
		labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
		members,
		gitea: { ok: raw.length > 0 },
		reportData: { ok: reportDataOk },
		siyuan: { url: SIYUAN_HOST }
	});
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	// 项目增删改是站点级配置，仅管理员（workspace 字段已废弃，保持兼容可传可不传）
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可管理项目" }, { status: 403 });
	let body: Partial<Project> & { isNew?: boolean };
	try {
		body = (await request.json()) as typeof body;
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const p: Project = {
		id: String(body.id ?? "").trim(),
		name: String(body.name ?? "").trim(),
		repo: String(body.repo ?? "").trim(),
		label: String(body.label ?? "").trim(),
		sort: 0,
		archived: !!body.archived
	};
	if (!ID_RE.test(p.id) || !REPO_RE.test(p.repo)) {
		return Response.json({ ok: false, error: "项目标识只能用小写字母/数字/-/_；仓库要写成 owner/repo" }, { status: 400 });
	}
	// 仓库必须真实存在且当前令牌可访问
	const token = roleToken("制作人");
	if (!token) return Response.json({ ok: false, error: "服务端未配置令牌" }, { status: 500 });
	const probe = await giteaRepoAsUser(token, "GET", p.repo, "/labels").catch(() => null);
	if (!probe || probe.status >= 300) {
		return Response.json({ ok: false, error: "仓库不存在或无权访问：" + p.repo }, { status: 400 });
	}
	const isNew = !getProject(p.id);
	const err = saveProject(p, isNew);
	return err ? Response.json({ ok: false, error: err }, { status: 400 }) : Response.json({ ok: true, project: getProject(p.id) });
};

export const DELETE: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可删除项目" }, { status: 403 });
	const id = url.searchParams.get("id") ?? "";
	if (!id) return Response.json({ ok: false, error: "缺少 id" }, { status: 400 });
	const err = deleteProject(id);
	return err ? Response.json({ ok: false, error: err }, { status: 400 }) : Response.json({ ok: true });
};
