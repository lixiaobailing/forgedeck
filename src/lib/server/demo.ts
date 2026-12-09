// ── 演示模式（DEMO_MODE=1）───────────────────────────────────────
// 无 Gitea 也能浏览全部视图：内存夹具数据走与真实环境完全相同的解析管线
//（标签→桶、里程碑、正文 #引用、拍板单解析）。只读：hooks 层会拦掉所有 API 写。
// 夹具为通用软件项目题材，不含任何真实项目信息。

const DEMO_REPOS = ["acme/garden", "acme/orchard"] as const;
export const DEMO_ORG = "acme";

export function isDemo(): boolean {
	const v = (process.env.DEMO_MODE ?? "").trim().toLowerCase();
	return v === "1" || v === "true" || v === "yes";
}

const COLORS: Record<string, string> = {
	待拍板: "#8b5cf6",
	"🔄进行中": "#3b82f6",
	"⏸挂起": "#f59e0b",
	升级: "#ef4444",
	"⏳待认领": "#10b981",
	"✅完成": "#22c55e",
	程序: "#0ea5e9",
	策划: "#84cc16",
	美术: "#ec4899",
	测试: "#f97316",
	用户: "#eab308",
	P0: "#dc2626",
	P1: "#f59e0b",
	P2: "#64748b"
};

// NOW / 相对时间函数必须在最前：MILESTONES 等模块级常量在初始化时就调用 isoDays
// （声明顺序在后会触发 TDZ「Cannot access 'NOW' before initialization」，构建期炸）
const NOW = Date.now();
function isoDays(days: number): string {
	return new Date(NOW + days * 86_400_000).toISOString();
}
function isoAgo(days: number, hours = 0): string {
	return new Date(NOW - (days * 86_400_000 + hours * 3_600_000)).toISOString();
}

const MILESTONES: Record<string, Array<{ id: number; title: string; due_on: string | null; open: number; closed: number }>> = {
	"acme/garden": [
		{ id: 101, title: "一 · 内测版", due_on: isoDays(21), open: 5, closed: 4 },
		{ id: 102, title: "二 · 公测版", due_on: isoDays(63), open: 0, closed: 0 }
	],
	"acme/orchard": [
		{ id: 201, title: "一 · 首个可玩", due_on: isoDays(14), open: 3, closed: 2 }
	]
};

interface DemoIssueSeed {
	repo: string;
	n: number;
	title: string;
	labels: string[];
	assignees: string[];
	author: string;
	state: "open" | "closed";
	createdDaysAgo: number;
	updatedHoursAgo: number;
	dueInDays?: number;
	comments: number;
		milestoneId?: number;
		body: string;
	}

const B = {
	decision: [
		"## 拍什么",
		"深色主题优先还是浅色主题优先上线？",
		"",
		"## 选项与推荐",
		"- **A 先深色**（推荐）：园艺场景夜间使用多，深色对比度更好做",
		"- **B 先浅色**：设计稿浅色已齐，深色要补 12 张图",
		"",
		"## 拍板之后",
		"- 选 A：美术单 #4 按深色规范重出图",
		"- 选 B：程序单 #5 直接接入现有主题表"
	].join("\n"),
	refGarden5: "参照 #5 的浇水算法，避免重复实现。",
	refCross: "界面文案对齐 acme/orchard#2 的术语表。",
	bodyChecklist: [
		"- [x] 收集 20 种植物数据",
		"- [ ] 生长曲线建模",
		"- [ ] 浇水/施肥事件"
	].join("\n")
};

const SEEDS: DemoIssueSeed[] = [
	{ repo: "acme/garden", n: 1, title: "搭建项目基础并接入看板流程", labels: ["✅完成", "程序", "P1"], assignees: ["dev-1"], author: "producer", state: "closed", createdDaysAgo: 30, updatedHoursAgo: 26, comments: 2, milestoneId: 101, body: "初始化仓库、CI 与看板标签。" },
	{ repo: "acme/garden", n: 2, title: "植物数据库建模与生长曲线", labels: ["🔄进行中", "程序", "P1"], assignees: ["dev-1"], author: "plan-1", state: "open", createdDaysAgo: 12, updatedHoursAgo: 3, comments: 4, milestoneId: 101, body: B.bodyChecklist },
	{ repo: "acme/garden", n: 3, title: "浇水与施肥事件系统", labels: ["⏳待认领", "程序", "P2"], assignees: [], author: "plan-1", state: "open", createdDaysAgo: 6, updatedHoursAgo: 30, comments: 0, milestoneId: 101, body: B.refGarden5 },
	{ repo: "acme/garden", n: 4, title: "植物立绘风格探索（12 张）", labels: ["🔄进行中", "美术", "P1"], assignees: ["art-1"], author: "art-1", state: "open", createdDaysAgo: 9, updatedHoursAgo: 8, comments: 3, milestoneId: 101, body: "风格参考板已出，先做 4 张打样。" },
	{ repo: "acme/garden", n: 5, title: "浇水量与土壤湿度公式", labels: ["✅完成", "程序"], assignees: ["dev-2"], author: "plan-1", state: "closed", createdDaysAgo: 20, updatedHoursAgo: 60, comments: 1, milestoneId: 101, body: "线性衰减 + 天气修正。" },
	{ repo: "acme/garden", n: 6, title: "深浅主题取舍（拍板单）", labels: ["待拍板", "用户", "P1"], assignees: [], author: "plan-1", state: "open", createdDaysAgo: 2, updatedHoursAgo: 1, comments: 1, milestoneId: 101, body: B.decision },
	{ repo: "acme/garden", n: 7, title: "主界面布局三套初稿", labels: ["⏸挂起", "美术", "P2"], assignees: ["art-1"], author: "plan-1", state: "open", createdDaysAgo: 15, updatedHoursAgo: 90, comments: 2, milestoneId: 102, body: "等 #6 拍板后继续。" },
	{ repo: "acme/garden", n: 8, title: "种植引导流程走查", labels: ["⏳待认领", "测试"], assignees: [], author: "test-1", state: "open", createdDaysAgo: 1, updatedHoursAgo: 5, dueInDays: -1, comments: 0, milestoneId: 101, body: "覆盖新玩家前 10 分钟。" },
	{ repo: "acme/garden", n: 9, title: "成就系统框架", labels: ["升级", "程序", "P2"], assignees: ["dev-2"], author: "producer", state: "open", createdDaysAgo: 4, updatedHoursAgo: 20, comments: 1, milestoneId: 102, body: B.refCross },
	{ repo: "acme/garden", n: 10, title: "图标与配色规范表", labels: ["⏳待认领", "美术"], assignees: [], author: "art-1", state: "open", createdDaysAgo: 3, updatedHoursAgo: 40, comments: 0, milestoneId: 102, body: "含深浅两套色板。" },
	{ repo: "acme/garden", n: 11, title: "内测走查：手感与卡顿清单", labels: ["⏸挂起", "测试", "用户"], assignees: [], author: "producer", state: "open", createdDaysAgo: 8, updatedHoursAgo: 55, dueInDays: -3, comments: 5, milestoneId: 101, body: "走查记录见评论区。" },
	{ repo: "acme/garden", n: 12, title: "音效占位包接入", labels: ["✅完成", "测试"], assignees: ["test-1"], author: "dev-1", state: "closed", createdDaysAgo: 18, updatedHoursAgo: 100, comments: 0, milestoneId: 101, body: "临时占位，后续替换。" },
	{ repo: "acme/orchard", n: 1, title: "术语表与文案基调", labels: ["✅完成", "策划"], assignees: ["plan-1"], author: "plan-1", state: "closed", createdDaysAgo: 22, updatedHoursAgo: 80, comments: 2, milestoneId: 201, body: "全项目文案以此为准。" },
	{ repo: "acme/orchard", n: 2, title: "果园地块编辑器", labels: ["🔄进行中", "程序", "P0"], assignees: ["dev-2"], author: "producer", state: "open", createdDaysAgo: 10, updatedHoursAgo: 2, comments: 6, milestoneId: 201, body: "网格交互与撤销栈。" },
	{ repo: "acme/orchard", n: 3, title: "果树品种图鉴（20 种）", labels: ["⏳待认领", "美术", "P2"], assignees: [], author: "plan-1", state: "open", createdDaysAgo: 5, updatedHoursAgo: 26, comments: 0, milestoneId: 201, body: "数据源整理中。" },
	{ repo: "acme/orchard", n: 4, title: "季节轮换数值表", labels: ["⏸挂起", "策划", "P1"], assignees: ["plan-1"], author: "plan-1", state: "open", createdDaysAgo: 14, updatedHoursAgo: 70, comments: 3, milestoneId: 201, body: "等 #2 编辑器出后实测调参。" },
	{ repo: "acme/orchard", n: 5, title: "复验 #2：地块编辑器（逻辑层）", labels: ["⏳待认领", "测试"], assignees: [], author: "test-1", state: "open", createdDaysAgo: 1, updatedHoursAgo: 6, comments: 0, milestoneId: 201, body: "复验 acme/garden#2 的同构实现思路。" }
];

function toGIssue(s: DemoIssueSeed): Record<string, unknown> {
	const ms = Object.values(MILESTONES).flat().find((m) => m.id === s.milestoneId);
	return {
		number: s.n,
		title: s.title,
		body: s.body,
		state: s.state,
		created_at: isoAgo(s.createdDaysAgo),
		updated_at: isoAgo(0, s.updatedHoursAgo),
		due_date: s.dueInDays != null ? isoDays(s.dueInDays) : null,
		labels: s.labels.map((name) => ({ name, color: (COLORS[name] ?? "#8ab4ff").replace("#", "") })),
		assignees: s.assignees.map((login) => ({ login })),
		user: { login: s.author },
		comments: s.comments,
		milestone: ms
			? { id: ms.id, title: ms.title, due_on: ms.due_on, open_issues: ms.open, closed_issues: ms.closed }
			: null
	};
}

/** loadIssues 的演示数据源：按仓库 + 状态过滤 */
export function demoIssuesOfRepo(repo: string, state: "open" | "closed" | "all"): Array<Record<string, unknown>> {
	return SEEDS.filter((s) => s.repo === repo && (state === "all" || s.state === state)).map(toGIssue);
}

export function demoMilestones(repo: string): Array<Record<string, unknown>> {
	return (MILESTONES[repo] ?? []).map((m) => ({
		id: m.id,
		title: m.title,
		due_on: m.due_on,
		state: m.open > 0 ? "open" : "closed",
		open_issues: m.open,
		closed_issues: m.closed
	}));
}

export function demoLabels(repo: string): Array<{ id: number; name: string; color: string }> {
	if (!DEMO_REPOS.includes(repo as (typeof DEMO_REPOS)[number])) return [];
	const used = new Set<string>();
	for (const s of SEEDS.filter((x) => x.repo === repo)) for (const l of s.labels) used.add(l);
	return [...used].map((name, i) => ({ id: 1000 + i, name, color: (COLORS[name] ?? "#8ab4ff").replace("#", "") }));
}

export const demoMemberRows: Array<{ login: string; full_name: string; avatar_url: string }> = [
	{ login: "producer", full_name: "制作人", avatar_url: "" },
	{ login: "dev-1", full_name: "程序", avatar_url: "" },
	{ login: "dev-2", full_name: "程序2", avatar_url: "" },
	{ login: "plan-1", full_name: "策划", avatar_url: "" },
	{ login: "art-1", full_name: "美术", avatar_url: "" },
	{ login: "test-1", full_name: "测试", avatar_url: "" }
];

/** 演示项目（虚拟返回，不写库——演示可在任何已有数据的实例上安全开启） */
export const demoProjects: Array<{ id: string; name: string; repo: string; label: string; sort: number; archived: boolean }> = [
	{ id: "all", name: "工单总看板", repo: "acme/garden", label: "", sort: 0, archived: false },
	{ id: "garden", name: "Garden 演示项目", repo: "acme/garden", label: "", sort: 1, archived: false },
	{ id: "orchard", name: "Orchard 演示项目", repo: "acme/orchard", label: "", sort: 2, archived: false }
];

// ── 详情（只读）：按编号定位夹具，组装与真实端点同形的返回 ──
const REF_RE = /(?:^|[^\d])#(\d+)\b/g;

/** 详情端点组装 related/children 用：编号 → 夹具种子（只认同仓，避免跨仓编号混淆——复审 P2） */
export function demoSeedOf(n: number, repo?: string | null) {
	if (repo) return SEEDS.find((s) => s.repo === repo && s.n === n) ?? null;
	return SEEDS.find((s) => s.n === n && !SEEDS.some((o) => o.n === n && o !== s)) ?? null;
}

export function demoIssueDetail(n: number, repo: string | null): {
	repo: string;
	issue: {
		number: number;
		title: string;
		body: string;
		state: "open" | "closed";
		labels: string[];
		labelColors: Array<{ name: string; color: string }>;
		assignees: string[];
		author: string;
		created: string;
		updated: string;
		due: string | null;
		comments: Array<{ id: number; login: string; created: string; body: string }>;
	};
} | null {
	const s = (repo ? SEEDS.find((x) => x.repo === repo && x.n === n) : null) ?? demoSeedOf(n, repo);
	if (!s) return null;
	const ms = Object.values(MILESTONES).flat().find((m) => m.id === s.milestoneId);
	const comments = Array.from({ length: Math.min(s.comments, 3) }, (_, i) => ({
		id: s.n * 10 + i,
		login: (["plan-1", "test-1", "dev-1"] as const)[i % 3],
		created: isoAgo(0, s.updatedHoursAgo + (i + 1) * 5),
		body: ["补个截图复现路径", "排期排进本阶段，先做主干", "复验时按这条标准来"][i % 3]
	}));
	const refs: Array<{ text: string; url: string }> = [];
	for (const m of s.body.matchAll(REF_RE)) {
		const num = Number(m[1]);
		const target = SEEDS.find((x) => x.repo === s.repo && x.n === num) ?? SEEDS.find((x) => x.n === num);
		refs.push({ text: `#${num}${target ? " " + target.title.slice(0, 18) : ""}`, url: `https://example.com/${(target ?? s).repo}/issues/${num}` });
	}
	return {
		repo: s.repo,
		issue: {
			number: s.n,
			title: s.title,
			body: s.body,
			state: s.state,
			labels: s.labels,
			labelColors: s.labels.map((name) => ({ name, color: COLORS[name] ?? "#8ab4ff" })),
			assignees: s.assignees,
			author: s.author,
			created: isoAgo(s.createdDaysAgo),
			updated: isoAgo(0, s.updatedHoursAgo),
			due: s.dueInDays != null ? isoDays(s.dueInDays) : ms?.due_on ?? null,
			comments
		}
	};
}
