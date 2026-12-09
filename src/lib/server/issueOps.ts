// ── 工单写操作（统一入口：看板拖拽 / 抽屉按钮 / 建单 / 编辑 全走这里）──
// 实测事实（Gitea 1.27.3 OpenAPI + 实测）：
//   · POST /issues 的 labels 仅接受整数 ID 数组（传名称会 422）
//   · PATCH /issues/{n} 不含 labels 字段，仅改 state / title / body / assignees / due_date
//   · PUT /issues/{n}/labels 替换标签，可传名称或 ID；不在标签表里的名字会被静默丢弃
//   · 关单不改标签 → 完成态 = 换完成标签（PUT /labels）+ 关单（PATCH），两步
//   · 平台不拦越权 → 调用方必须先校验「只动自己的单」或登录态
import { BUCKET_TO_LABEL, STATE_LABEL_NAMES, REPO_DEFAULT, type GLabelFull } from "#lib/server/gitea.ts";
import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { getProject, listProjects } from "#lib/server/db.ts";

export interface IssueLabels {
	labels: string[];
}

/** 额外允许的仓库（逗号分隔环境变量，如规则仓）；与 projects 表白名单一并生效 */
function extraRepos(): string[] {
	return (process.env.PORTAL_EXTRA_REPOS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

/** 仓库是否在白名单内（projects 表 ∪ REPO_DEFAULT ∪ PORTAL_EXTRA_REPOS）——复审 T1 */
export function isAllowedRepo(repo: string): boolean {
	if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return false;
	if (repo === REPO_DEFAULT) return true;
	if (extraRepos().includes(repo)) return true;
	try {
		return listProjects().some((p) => p.repo === repo);
	} catch {
		return false;
	}
}

/**
 * 白名单版仓库解析（复审 T1）：?repo= 只接受 projects 表 / 默认仓 / 额外白名单里的仓库，
 * 不在名单 → 返回 null（调用方回 400）。堵住「公开模式匿名带 ?repo= 读制作人可访问的任意仓」。
 */
export function resolveRepo(url: URL): string | null {
	const p = url.searchParams.get("project");
	if (p) {
		const pr = getProject(p);
		if (pr) return pr.repo;
	}
	const r = url.searchParams.get("repo") ?? "";
	if (r) return isAllowedRepo(r) ? r : null;
	return REPO_DEFAULT || null;
}

/** ⚠️ 兼容旧签名：不做白名单校验（新代码一律用 resolveRepo，复审 T1）。 */
export function repoOfUrl(url: URL): string {
	return resolveRepo(url) ?? REPO_DEFAULT;
}

/** 读某单当前标签名 */
export async function readLabelNames(
	token: string,
	repo: string,
	n: number
): Promise<string[]> {
	const r = await giteaRepoAsUser(token, "GET", repo, `/issues/${n}`);
	if (r.status >= 300) throw new Error("Gitea " + r.status);
	return ((r.data as { labels?: Array<{ name: string }> }).labels ?? []).map((l) => l.name);
}

// ── 标签表 60s 缓存（速5）：换桶 / 建单 / 认领的高频前置查询，一页操作会打多次。
//    标签表变化很少；补建标签端点成功后会显式失效。 ──
const LABEL_TTL_MS = 60_000;
const labelIdCache = new Map<string, { at: number; map: Map<string, number> }>();

export function invalidateLabelCache(): void {
	labelIdCache.clear();
}

/** 校验标签都在仓库标签表里，并映射成整数 ID（供 POST /issues 与换标签使用） */
export async function resolveLabelIds(
	token: string,
	repo: string,
	want: string[]
): Promise<{ ids: number[]; error: string | null }> {
	if (!want.length) return { ids: [], error: null };
	let hit = labelIdCache.get(repo);
	if (!hit || Date.now() - hit.at > LABEL_TTL_MS) {
		const r = await giteaRepoAsUser(token, "GET", repo, "/labels?limit=100");
		if (r.status >= 300) return { ids: [], error: "读标签表失败（Gitea " + r.status + "）" };
		hit = { at: Date.now(), map: new Map(((r.data as GLabelFull[]) ?? []).map((l) => [l.name, l.id])) };
		labelIdCache.set(repo, hit);
	}
	const missing = want.filter((w) => !hit!.map.has(w));
	if (missing.length) return { ids: [], error: "仓库里没有这些标签：" + missing.join("、") };
	return { ids: want.map((w) => hit!.map.get(w)!), error: null };
}

/** 校验标签都在仓库标签表里（不在的被平台静默丢弃，先拦住） */
export async function assertLabelsExist(
	token: string,
	repo: string,
	want: string[]
): Promise<string | null> {
	return (await resolveLabelIds(token, repo, want)).error;
}

/** 替换某单全部标签（先校验存在并转 ID，走 PUT /issues/{n}/labels） */
export async function replaceLabels(
	token: string,
	repo: string,
	n: number,
	want: string[]
): Promise<string | null> {
	const { ids, error } = await resolveLabelIds(token, repo, want);
	if (error) return error;
	const r = await giteaRepoAsUser(token, "PUT", repo, `/issues/${n}/labels`, { labels: ids });
	return r.status >= 300 ? "Gitea 换标签失败 " + r.status : null;
}

/**
 * 换状态桶：替换状态标签，其余原样保留。
 * close 缺省时只有「已完成」桶关单；调用方可传入用户工作流列配置里的
 * 完成列标记（设置页可把任意列勾成完成列，拖入即关单）。
 * curLabels（速5）：调用方在读工单做归属校验时顺手拿到的标签名——传进来可省一次读取。
 * 返回给前端的错误文案或 null。
 */
export async function moveToBucket(
	token: string,
	repo: string,
	n: number,
	bucket: string,
	close?: boolean,
	curLabels?: string[]
): Promise<string | null> {
	const label = BUCKET_TO_LABEL[bucket];
	if (!label) return "未知状态：" + bucket;
	const prev = curLabels ?? (await readLabelNames(token, repo, n));
	const kept = prev.filter((l) => !STATE_LABEL_NAMES.includes(l) && !l.startsWith("status:"));
	const err = await replaceLabels(token, repo, n, [...kept, label]);
	if (err) return err;
	const willClose = close ?? bucket === "已完成";
	const state = willClose ? "closed" : "open";
	const r = await giteaRepoAsUser(token, "PATCH", repo, `/issues/${n}`, { state });
	if (r.status >= 300) {
		// 速5：换标签 + 关单是两步非原子操作——第二步失败时把标签滚回去，
		// 不留「带着完成标签却还开着」的中间态。
		const back = await replaceLabels(token, repo, n, prev);
		return "Gitea " + r.status + (back ? "（标签已回滚，状态未改）" : "（标签回滚也失败，请手动核对）");
	}
	return null;
}

/** 认领：状态 → 进行中 + 指派给自己。curLabels 同上（速5，省一次读取；失败回滚标签）。 */
export async function claimIssue(
	token: string,
	repo: string,
	n: number,
	login: string,
	curLabels?: string[]
): Promise<string | null> {
	const prev = curLabels ?? (await readLabelNames(token, repo, n));
	const kept = prev.filter((l) => !STATE_LABEL_NAMES.includes(l) && !l.startsWith("status:"));
	const err = await replaceLabels(token, repo, n, [...kept, BUCKET_TO_LABEL["进行中"]]);
	if (err) return err;
	const r = await giteaRepoAsUser(token, "PATCH", repo, `/issues/${n}`, {
		state: "open",
		assignees: [login]
	});
	if (r.status >= 300) {
		const back = await replaceLabels(token, repo, n, prev);
		return "Gitea " + r.status + (back ? "（标签已回滚，未指派）" : "（标签回滚也失败，请手动核对）");
	}
	return null;
}
