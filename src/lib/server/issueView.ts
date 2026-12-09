// ── 工单视图转换（总览页 / 看板页 / 汇总 API 共用）────────────────
import {
	bucketOf,
	roleOf,
	extractRefs,
	extractIssueRefs,
	extractIssueRefKeys,
	isOverdue,
	isStale,
	GITEA_BASE,
	type GIssue,
	type RefLink
} from "#lib/server/gitea.ts";
import { listProjects } from "#lib/server/db.ts";

export interface IssueView {
	n: number;
	repo: string; // owner/repo（多仓聚合时区分抽屉/操作目标仓库）
	title: string;
	body: string;
	bucket: string;
	role: string;
	project: string;
	labels: string[];
	labelColors: Array<{ name: string; color: string }>;
	assignees: string[];
	refs: RefLink[]; // 正文 markdown 链接（文本 + 目标，抽屉资源区可点击）
	related: number[]; // 正文里引用的其它工单号（同仓编号，旧字段）
	refKeys: string[]; // 本单引用的工单键 `repo#n`（正向关联，看板连线用）
	subKeys: string[]; // 引用本单的工单键（反向 = 子任务/复验单；issuePage 装载后回填）
	dayKey: string;
	createdShort: string;
	ago: string;
	url: string;
	// ISO 时间（排期/超期计算用）
	created: string;
	updated: string;
	state: string;
	due: string | null; // ISO 或 null
	milestone: number | null; // 所属阶段（Gitea 里程碑 id），阶段进度卡点进来按它过滤
	milestoneTitle: string;
	overdue: boolean; // 有截止且已过且未完成
	stale: boolean; // 进行中且超 4h 没动
	comments: number;
}

function localDay(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ── 项目名解析：标签 → 项目名（旧同仓标签体系兜底）+ 仓库 → 项目名（拆库后主路径）──
const PROJ_TTL_MS = 60_000;
let projCache: { at: number; labelToName: Map<string, string>; repoToName: Map<string, string> } | null = null;
function projectMaps(): { labelToName: Map<string, string>; repoToName: Map<string, string> } {
	if (projCache && Date.now() - projCache.at < PROJ_TTL_MS) return projCache;
	const labelToName = new Map<string, string>();
	const repoToName = new Map<string, string>();
	try {
		for (const p of listProjects()) {
			if (p.archived) continue;
			if (p.label) labelToName.set(p.label, p.name);
			// 独立仓项目（label 为空）：仓库 → 项目名；跳过 all（总看板不占用仓库名）
			if (!p.label && p.id !== "all" && !repoToName.has(p.repo)) repoToName.set(p.repo, p.name);
		}
	} catch {
		/* 库不可用时退化为 "—" */
	}
	projCache = { at: Date.now(), labelToName, repoToName };
	return projCache;
}

export function toIssueViews(list: GIssue[], repo: string): IssueView[] {
	const now = Date.now();
	const { labelToName, repoToName } = projectMaps();
	return list.map((it) => {
		const labels = (it.labels ?? []).map((l) => l.name);
		const created = new Date(it.created_at);
		const diffDays = Math.floor((now - created.getTime()) / 86400000);
		const diffHours = Math.floor((now - created.getTime()) / 3600000);
		const ago =
			diffDays >= 1 ? `${diffDays} 天` : diffHours >= 1 ? `${diffHours} 小时` : "刚刚";
		const bucket = bucketOf(labels, it.state);
		const due = it.due_date ?? null;
		const ms = (it as { milestone?: { id?: number; title?: string } | null }).milestone ?? null;
		// 项目名：优先旧标签体系；否则按仓库映射（repo 短名 → 项目名）
		const projectName = labels.map((l) => labelToName.get(l)).find(Boolean) ?? repoToName.get(repo) ?? "—";
		return {
			n: it.number,
			repo,
			title: it.title,
			body: it.body ?? "",
			bucket,
			role: roleOf(labels),
			project: projectName,
			labels,
			labelColors: (it.labels ?? []).map((l) => ({ name: l.name, color: l.color })),
			// assignees / refs / related 去重：展示型列表以内容为 key，重复值会中止水合（each_key_duplicate）
			assignees: [...new Set((it.assignees ?? []).map((a) => a.login))],
			refs: extractRefs(it.body ?? ""), // extractRefs 内部已按文本去重
			related: [...new Set(extractIssueRefs(it.body ?? "", it.number))],
			refKeys: extractIssueRefKeys(it.body ?? "", repo, it.number),
			subKeys: [], // issuePage 装载完整视图后回填（反向索引）
			dayKey: localDay(created),
			createdShort: it.created_at.slice(0, 10),
			ago,
			url: `${GITEA_BASE}/${repo}/issues/${it.number}`,
			created: it.created_at,
			updated: it.updated_at,
			state: it.state,
			due,
			milestone: ms?.id ?? null,
			milestoneTitle: ms?.title ?? "",
			overdue: isOverdue(due, it.state),
			stale: isStale(it.updated_at, bucket),
			comments: (it as { comments?: number }).comments ?? 0
		};
	});
}

/** 按项目过滤：项目配置的 label 为空 = 不过滤（整仓）；否则只留带该标签的 */
export function filterByProject(views: IssueView[], label: string): IssueView[] {
	if (!label) return views;
	return views.filter((v) => v.labels.includes(label));
}

/** 多项目列表去重：同仓只加载一次后按 repo+编号判重 */
export function dedupeViews(views: IssueView[]): IssueView[] {
	const seen = new Set<string>();
	return views.filter((v) => {
		const k = v.repo + "#" + v.n;
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

export { localDay };
