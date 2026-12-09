<script lang="ts">
	// ── 工单列表页（/issues）：搜索与特殊筛选分离，常用筛选各占独立一行 ──
	// 筛选条件实时同步到 URL（刷新/分享不丢）；支持 quick/f 直达参数：
	//   ?quick=problems  超期 ∪ 停滞（侧边栏告警条、总览胶囊入口）
	//   ?issue=123&repo=… 自动打开工单抽屉（通知中心直达）
	//   ?f=overdue,stale,… 快捷筛选叠加；其余 q/state/time/sort/bucket/role/prio/assignee 一一对应
	import type { PageProps } from "./$types";
	import { refreshAll, goto } from "$app/navigation";
	import { fly } from "svelte/transition";
	import { dur } from "#lib/motion.ts";
	import { page } from "$app/state";
	import NewIssueModal from "#lib/components/NewIssueModal.svelte";
	import RelationOverlay from "#lib/components/RelationOverlay.svelte";
	import { display, pref, isColPinnable } from "#lib/stores/prefs.svelte.ts";
	import { bucketTier } from "#lib/buckets.ts";
	import BucketBadge from "#lib/components/BucketBadge.svelte";
	import StateIcon from "#lib/components/StateIcon.svelte";
	import { makeNameLookup } from "#lib/members.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { ALL_BUCKETS } from "#lib/buckets.ts";
	import { showProjectChip, showRoleChip, roleStyle } from "#lib/issueChips.ts";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { todayIso } from "#lib/dates.ts";
	import { fmtAgo, fmtCompact as fmtCost } from "#lib/format.ts";
	import type { IssueView } from "#lib/server/issueView.ts";

	let { data }: PageProps = $props();

	const projectId = $derived(page.url.searchParams.get("project") ?? "all");
	const nameOf = $derived(makeNameLookup(data.members));

	function dayLabel(day: string): string {
		if (day === "__pinned__") return "📌 置顶";
		const today = new Date();
		const p = (n: number) => String(n).padStart(2, "0");
		const t = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
		if (day === t) return "今天";
		const y = new Date(today);
		y.setDate(y.getDate() - 1);
		const ty = `${y.getFullYear()}-${p(y.getMonth() + 1)}-${p(y.getDate())}`;
		if (day === ty) return "昨天";
		return day.slice(5);
	}

	// ── 筛选状态（初值取自 URL：分享/刷新直达同一筛选视图）──
	type StateFilter = "open" | "closed" | "all";
	type TimeFilter = "all" | "today" | "3d" | "7d" | "30d";
	type SortBy = "updated_desc" | "created_desc" | "priority" | "number_desc" | "number_asc";

	const buckets = ["全部", "待认领", "进行中", "待拍板", "挂起", "升级", "已完成"] as const;
	const roles = ["全部", "程序", "测试", "美术", "策划", "用户"] as const;
	const priorities = ["全部", "P0", "P1", "P2"] as const;

	const initSp = page.url.searchParams;
	// f= 快捷筛选叠加；quick= 是语义化别名（告警条 / 兼容旧链接），problems 映射到 f=
	// Kit 3 里 page.url.searchParams 只读，这里只需要 get
	function flagList(sp: { get(name: string): string | null }): string[] {
		const quick = sp.get("quick");
		const raw = sp.get("f") ?? (quick === "problems" ? "problems" : "");
		return raw.split(",").filter(Boolean);
	}

	let searchText = $state(initSp.get("q") ?? "");
	let stateFilter = $state<StateFilter>((initSp.get("state") as StateFilter || "open") satisfies StateFilter);
	let timeFilter = $state<TimeFilter>((initSp.get("time") as TimeFilter || "all") satisfies TimeFilter);
	let sortBy = $state<SortBy>((initSp.get("sort") as SortBy || "updated_desc") satisfies SortBy);
	let bucket = $state(initSp.get("bucket") ?? "全部");
	let role = $state(initSp.get("role") ?? "全部");
	let priority = $state(initSp.get("prio") ?? "全部");
	let assignee = $state(initSp.get("assignee") ?? "全部");
	// 阶段（Gitea 里程碑 id）：从总览的阶段卡点进来带的；只收 URL，筛选面板里没有它的下拉
	let milestone = $state(initSp.get("milestone") ?? "");

	// 特殊快捷筛选（可叠加）
	const initF = flagList(initSp);
	let onlyProblems = $state(initF.includes("problems")); // 超期 ∪ 停滞
	let onlyOverdue = $state(initF.includes("overdue"));
	let onlyStale = $state(initF.includes("stale"));
	let onlyCommented = $state(initF.includes("commented"));
	let onlyUnassigned = $state(initF.includes("unassigned"));
	let onlyMine = $state(initF.includes("mine"));

	const initOpenIssue = (): { n: number; repo?: string } | null => {
		const n = Number(initSp.get("issue"));
		return n > 0 ? { n, repo: initSp.get("repo") ?? undefined } : null;
	};
	// 抽屉只在客户端打开（?issue= 直达在挂载后生效）：避免 SSR/水合在抽屉内部
	// 丰富内容上的差异触发路由器 $set 崩溃。
	// 「关不掉」的修复与「同页再跳另一张单」要同时成立：记住「已经应用过的直达签名」——
	// URL 上的 issue/repo 与已应用的不同（通知铃跳来新单）→ 打开它；
	// 相同（用户刚关掉抽屉，URL 参数还没清）→ 不重开。
	const initialIssue = initOpenIssue();
	let appliedSig = "";
	let openIssue = $state<{ n: number; repo?: string | undefined } | null>(null);
	$effect(() => {
		const cur = initOpenIssue();
		if (!cur) return; // 无直达参数
		const sig = `${cur.n}@${cur.repo ?? ""}`;
		if (sig === appliedSig) return; // 已应用过：关闭后不重开
		appliedSig = sig;
		openIssue = cur;
	});
	let showNew = $state(false);

	const assigneeOptions = $derived(["全部", ...new Set(data.issues.flatMap((i) => i.assignees))]);

	const hasActiveFilter = $derived(
		!!searchText.trim() ||
			stateFilter !== "open" ||
			timeFilter !== "all" ||
			bucket !== "全部" ||
			role !== "全部" ||
			priority !== "全部" ||
			assignee !== "全部" ||
			milestone !== "" ||
			onlyProblems ||
			onlyOverdue ||
			onlyStale ||
			onlyCommented ||
			onlyUnassigned ||
			onlyMine
	);

	function applyFilters(sp: URLSearchParams) {
		searchText = sp.get("q") ?? "";
		stateFilter = (sp.get("state") as StateFilter || "open") satisfies StateFilter;
		timeFilter = (sp.get("time") as TimeFilter || "all") satisfies TimeFilter;
		sortBy = (sp.get("sort") as SortBy || "updated_desc") satisfies SortBy;
		bucket = sp.get("bucket") ?? "全部";
		role = sp.get("role") ?? "全部";
		priority = sp.get("prio") ?? "全部";
		assignee = sp.get("assignee") ?? "全部";
		milestone = sp.get("milestone") ?? "";
		const f = flagList(sp);
		onlyProblems = f.includes("problems");
		onlyOverdue = f.includes("overdue");
		onlyStale = f.includes("stale");
		onlyCommented = f.includes("commented");
		onlyUnassigned = f.includes("unassigned");
		onlyMine = f.includes("mine");
	}

	function resetFilters() {
		applyFilters(new URLSearchParams());
		syncNow();
	}

	function pickBucket(b: string) {
		bucket = b;
		// 已关闭单几乎都带「已完成」桶：查看它时放开状态范围；
		// 「全部」不改动状态范围（负责人筛选打开的 all 不被重置）
		if (b === "已完成") stateFilter = "all";
		else if (b !== "全部") stateFilter = "open";
		syncNow();
	}

	function priorityOf(i: IssueView): string {
		for (const p of ["P0", "P1", "P2"]) {
			if (i.labels.includes(p)) return p;
		}
		const m = i.title.match(/#(P[0-2])\b/i);
		return m ? m[1].toUpperCase() : "";
	}

	function matchTime(iso: string, tf: TimeFilter): boolean {
		if (tf === "all") return true;
		const t = new Date(iso).getTime();
		if (Number.isNaN(t)) return true;
		if (tf === "today") {
			const now = new Date();
			const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
			return t >= start;
		}
		const days = tf === "3d" ? 3 : tf === "7d" ? 7 : 30;
		return Date.now() - t <= days * 86_400_000;
	}

	// 状态计数基于当前「开关范围」以外的同级基准（反映各状态实际数量）
	const bucketCounts = $derived.by(() => {
		const m: Record<string, number> = { 全部: 0 };
		for (const i of data.issues) {
			if (stateFilter === "open" && i.state !== "open" && i.bucket !== "已完成") continue;
			if (stateFilter === "closed" && i.state !== "closed") continue;
			if (stateFilter === "open" && i.state !== "open") {
				// 「已完成」桶单独统计，其余按 open
				m["已完成"] = (m["已完成"] ?? 0) + 1;
				continue;
			}
			m["全部"] += 1;
			m[i.bucket] = (m[i.bucket] ?? 0) + 1;
		}
		return m;
	});

	// 当前筛选排序下的比较函数（列表、抽屉翻页队列、CSV 导出共用）
	function cmpIssues(a: IssueView, b: IssueView): number {
		const rank = (i: IssueView) => {
			const p = priorityOf(i);
			return p === "P0" ? 0 : p === "P1" ? 1 : p === "P2" ? 2 : 9;
		};
		// 完全打平时按仓库名定序（跨仓同号很常见）：顺序固定，不随 Gitea 返回顺序 / 自动刷新抖动
		const byRepo = a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0;
		switch (sortBy) {
			case "updated_desc":
				return b.updated === a.updated ? b.n - a.n || byRepo : b.updated > a.updated ? 1 : -1;
			case "created_desc":
				return b.created === a.created ? b.n - a.n || byRepo : b.created > a.created ? 1 : -1;
			case "priority":
				return rank(a) - rank(b) || b.n - a.n || byRepo;
			case "number_asc":
				return a.n - b.n || byRepo;
			default:
				return b.n - a.n || byRepo;
		}
	}

	const filtered = $derived.by(() => {
		const q = searchText.trim().toLowerCase();
		const qNum = q.startsWith("#") ? Number(q.slice(1)) : Number(q);
		const myLogin = data.user?.login ?? "";
		const list = data.issues.filter((i) => {
			if (stateFilter === "open" && i.state !== "open") return false;
			if (stateFilter === "closed" && i.state !== "closed") return false;
			if (bucket !== "全部" && i.bucket !== bucket) return false;
			if (role !== "全部" && i.role !== role) return false;
			if (priority !== "全部" && priorityOf(i) !== priority) return false;
			if (assignee !== "全部" && !i.assignees.includes(assignee)) return false;
			if (milestone && i.milestone !== Number(milestone)) return false;
			if (!matchTime(i.updated, timeFilter)) return false;
			if (onlyProblems && !(i.overdue || i.stale)) return false;
			if (onlyOverdue && !i.overdue) return false;
			if (onlyStale && !i.stale) return false;
			if (onlyCommented && i.comments === 0) return false;
			if (onlyUnassigned && i.assignees.length > 0) return false;
			if (onlyMine && (!myLogin || !i.assignees.includes(myLogin))) return false;
			if (q) {
				const hitNum = Number.isInteger(qNum) && qNum > 0 && i.n === qNum;
				const hitTitle = i.title.toLowerCase().includes(q);
				const hitBody = i.body.toLowerCase().includes(q);
				// 标签 / 工作人员也参与搜索：登录名 + 中文显示名（如「程序」「程序2」）都认
				const hitTags = i.labels.some((t) => t.toLowerCase().includes(q));
				const hitWho = i.assignees.some((a) => a.toLowerCase().includes(q) || nameOf(a).toLowerCase().includes(q));
				if (!hitNum && !hitTitle && !hitBody && !hitTags && !hitWho) return false;
			}
			return true;
		});
		return [...list].sort(cmpIssues);
	});

	// ── 抽屉「上一张 / 下一张」的队列：当前筛选排序结果；当前单不在其中（通知直达的已关闭单等）
	//    时退回本项目全部工单按同一排序，保证从任何入口进来都能连续看 ──
	const navList = $derived.by(() => {
		const pick = (list: IssueView[]) => list.map((i) => ({ n: i.n, repo: i.repo, title: i.title }));
		const cur = openIssue;
		if (cur && !filtered.some((i) => i.n === cur.n && i.repo === (cur.repo ?? i.repo))) {
			return pick([...data.issues].sort(cmpIssues));
		}
		return pick(filtered);
	});

	// ── CSV 导出：当前筛选排序结果（周报 / 汇报用；带 BOM，Excel 直接开不乱码）──
	function exportCsv() {
		const cell = (v: unknown) => {
			let s = String(v ?? "");
			// 防 CSV 公式注入：以 = + - @ 开头的单元格前置单引号
			if ((/^[=+\-@\t\r]/).test(s)) s = "'" + s;
			return (/[",\r\n]/).test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
		};

		const local = (iso: string) => iso
			? new Date(iso).toLocaleString("zh-CN", { hour12: false })
			: "";

		const head = [
			"仓库",
			"编号",
			"标题",
			"状态",
			"开闭",
			"角色",
			"优先级",
			"负责人",
			"标签",
			"阶段",
			"截止",
			"创建",
			"更新",
			"评论数",
			"超期",
			"停滞",
			"Token(近30天)",
			"链接"
		];

		const rows = filtered.map((i) => [
			i.repo,
			i.n,
			i.title,
			i.bucket,
			i.state === "open" ? "开启" : "已关闭",
			i.role,
			priorityOf(i),
			i.assignees.map(nameOf).join("、"),
			i.labels.join("、"),
			i.milestoneTitle,
			i.due ? local(i.due).slice(0, 10) : "",
			local(i.created),
			local(i.updated),
			i.comments,
			i.overdue ? "是" : "",
			i.stale ? "是" : "",
			data.costs[keyOf(i)]?.total ?? "",
			`${data.urls.gitea}/${i.repo}/issues/${i.n}`
		]);
		const csv = "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
		const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
		const a = document.createElement("a");
		a.href = url;
		a.download = `工单_${data.project.id}_${todayIso()}.csv`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	// 时间排序按日分组展示；优先级/编号排序平铺（否则组内顺序与全局排序矛盾）
	// 📌 固定的工单（本地偏好）插一个置顶伪分组排最前；列的「可固定」开关只约束看板列顶，
	// 列表置顶区始终展示，便于跨列跟踪阶段性目标
	const pinnedSet = $derived(new Set(pref.v.pinned ?? []));
	const pinnedItems = $derived(filtered.filter((i) => pinnedSet.has(keyOf(i))));
	const timeGrouped = $derived(sortBy === "updated_desc" || sortBy === "created_desc");
	const groups = $derived.by(() => {
		const rest = filtered.filter((i) => !pinnedSet.has(keyOf(i)));
		if (!timeGrouped) {
			return pinnedItems.length ? [["__pinned__", pinnedItems], ["", rest]] as Array<[string, IssueView[]]> : [["", rest]] as Array<[string, IssueView[]]>;
		}
		const m = new Map<string, IssueView[]>();
		for (const i of rest) {
			const k = sortBy === "updated_desc" ? i.updated.slice(0, 10) : i.dayKey;
			const arr = m.get(k) ?? [];
			arr.push(i);
			m.set(k, arr);
		}

		const dayGroups = [...m.entries()].sort((a, b) => a[0] < b[0] ? 1 : -1);

		return pinnedItems.length
			? [
				["__pinned__", pinnedItems] as [string, IssueView[]],
				...dayGroups
			]
			: dayGroups;
	});

	// ── URL 双向同步：状态变 → replaceState（不触发 load）；外部导航带参 → 应用到状态 ──
	// 签名口径统一为「纯筛选参数」（issue/repo/project 单独透传，不参与相等比较）
	function statesToParams(): URLSearchParams {
		const sp = new URLSearchParams();
		if (searchText.trim()) sp.set("q", searchText.trim());
		if (stateFilter !== "open") sp.set("state", stateFilter);
		if (timeFilter !== "all") sp.set("time", timeFilter);
		if (sortBy !== "updated_desc") sp.set("sort", sortBy);
		if (bucket !== "全部") sp.set("bucket", bucket);
		if (role !== "全部") sp.set("role", role);
		if (priority !== "全部") sp.set("prio", priority);
		if (assignee !== "全部") sp.set("assignee", assignee);
		if (milestone) sp.set("milestone", milestone);
		const f: string[] = [];
		if (onlyProblems) f.push("problems");
		if (onlyOverdue) f.push("overdue");
		if (onlyStale) f.push("stale");
		if (onlyCommented) f.push("commented");
		if (onlyUnassigned) f.push("unassigned");
		if (onlyMine) f.push("mine");
		if (f.length) sp.set("f", f.join(","));
		return sp;
	}
	// ── URL 同步：用户改筛选 → 立即由 handler 调 syncNow() 推送到地址栏；
	//    effect 只负责「地址栏被外部改变」（告警条/胶囊/通知跳转、前进后退）→ 应用到筛选状态。
	//    旧实现把「推送」也放在 effect 里、靠 lastUrlSig 启发式区分内外：外部落地链接的参数顺序
	//    与内部签名不一致时（如胶囊 ?bucket=…&state=all），下一次交互会被误判为外部变更，
	//    把刚选的条件回退成「全部」——表现就是点第一下变全部、第二下才生效。新实现消除这一类竞态。
	let lastUrlSig = "";
	let pendingSig: string | null = null; // syncNow 刚推送、路由器尚未反映的签名
	function syncNow() {
		const sp = statesToParams();
		const cur = page.url.searchParams;
		const proj = cur.get("project");
		if (proj && proj !== "all") sp.set("project", proj);
		const iss = cur.get("issue");
		if (iss) sp.set("issue", iss);
		const rep = cur.get("repo");
		if (rep) sp.set("repo", rep);
		pendingSig = sp.toString();
		// 仅由用户交互路径调用（挂载后），路由器必然就绪
		goto(`/issues${pendingSig ? "?" + pendingSig : ""}`, {
			shallow: true,
			replace: true
		});
	}
	$effect(() => {
		if (page.url.pathname !== "/issues") return;
		const cur = new URL(page.url.href).searchParams;
		cur.delete("issue");
		cur.delete("repo");
		const urlSig = cur.toString();
		if (pendingSig !== null) {
			// 我们自己的推送在途：生效则提交；地址栏尚旧则等待，绝不把旧地址栏倒灌回筛选状态
			if (urlSig === pendingSig) {
				pendingSig = null;
				lastUrlSig = urlSig;
			}
			return;
		}
		const sp = statesToParams();
		const proj = page.url.searchParams.get("project");
		if (proj && proj !== "all") sp.set("project", proj);
		const filterSig = sp.toString();
		if (filterSig === urlSig) {
			lastUrlSig = urlSig;
			return;
		}
		if (urlSig !== lastUrlSig) {
			// 地址栏被外部改变（告警条/胶囊/通知/前进后退）→ 应用到筛选状态
			applyFilters(new URLSearchParams(urlSig));
			// quick= 别名归一化为 f=：只动地址栏（原生 API，不惊动路由器/水合）
			if (page.url.searchParams.has("quick")) {
				const out = new URLSearchParams(sp);
				const iss = page.url.searchParams.get("issue");
				const rep = page.url.searchParams.get("repo");
				if (iss) out.set("issue", iss);
				if (rep) out.set("repo", rep);
				try {
					window.history.replaceState(history.state, "", `/issues${out.toString() ? "?" + out.toString() : ""}`);
				} catch {
					/* 忽略 */
				}
			}
			lastUrlSig = urlSig;
		}
	});

	// ── 批量操作（多选换状态 / 指派）──
	let selecting = $state(false);
	let selected = $state<string[]>([]);
	let batchBucket = $state("");
	let batchAssignee = $state("");
	let batchBusy = $state(false);
	let toast = $state("");
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	function showToast(msg: string) {
		toast = msg;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => toast = "", 6000);
	}
	const keyOf = (i: IssueView) => i.repo + "#" + i.n;

	// ── 关联连线（列表页与看板共用 RelationOverlay 组件）──
	// 悬停任一行，把它引用的 / 引用它的工单行用彩色曲线连起来（天蓝=本单引用，紫=子任务/复验单）。
	let listEl: HTMLElement | undefined = $state();
	let rel: RelationOverlay | undefined = $state();
	function toggleSelect(i: IssueView) {
		const k = keyOf(i);
		selected = selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k];
	}
	function toggleSelecting() {
		selecting = !selecting;
		selected = [];
	}
	async function applyBatch() {
		const targets = data.issues.filter((i) => selected.includes(keyOf(i)));
		if (!targets.length) return;
		const body: Record<string, unknown> = {};
		if (batchBucket) body.bucket = batchBucket;
		if (batchAssignee) body.assignees = [batchAssignee];
		if (!Object.keys(body).length) {
			showToast("先选择要应用的「状态」或「指派」");
			return;
		}
		batchBusy = true;
		let ok = 0;
		const fails: string[] = [];
		for (const it of targets) {
			try {
				// 聚合视图跨仓编号会重复（repoA#1 / repoB#1）：必须按单自己的仓库发请求，
				// 否则 project=all 会落到默认仓，误改另一个仓库的同编号工单
				const q = it.repo
					? "repo=" + encodeURIComponent(it.repo)
					: "project=" + encodeURIComponent(projectId);
				const r = await fetch(`/api/issues/${it.n}?${q}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body)
				});
				const d = await r.json().catch(() => ({ ok: false }));
				if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
				ok += 1;
			} catch {
				fails.push("#" + it.n);
			}
		}
		batchBusy = false;
		showToast(`已更新 ${ok} 张${fails.length ? " · 失败：" + fails.join("、") : ""}`);
		selected = [];
		selecting = false;
		batchBucket = "";
		batchAssignee = "";
		await refreshAll();
	}

	// ── 快捷键：/ 聚焦搜索、n 新建工单（输入框内不触发）──
	let searchInput: HTMLInputElement | undefined = $state();
	// 搜索框：防抖 300ms 推送到地址栏（避免每个键入都 replaceState）
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	function onSearchInput() {
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(syncNow, 300);
	}
	function onKeydown(e: KeyboardEvent) {
		const t = e.target as HTMLElement | null;
		const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
		if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === "/") {
			e.preventDefault();
			searchInput?.focus();
		} else if (e.key === "n" && data.user) {
			e.preventDefault();
			showNew = true;
		}
	}

	// ── 手机端筛选面板默认折叠：只留搜索框 + 「筛选」按钮（带激活条件数角标）──
	let showFilters = $state(false);
	const activeFilterCount = $derived.by(() => {
		let n = 0;
		if (stateFilter !== "open") n += 1;
		if (timeFilter !== "all") n += 1;
		if (bucket !== "全部") n += 1;
		if (role !== "全部") n += 1;
		if (priority !== "全部") n += 1;
		if (assignee !== "全部") n += 1;
		if (milestone) n += 1;
		if (onlyProblems || onlyOverdue || onlyStale || onlyCommented || onlyUnassigned || onlyMine) n += 1;
		return n;
	});

	// 打开抽屉时清掉地址栏里的 issue/repo 参数（关闭后刷新不再弹）
	function closeDrawer() {
		openIssue = null;
		const sp = new URL(page.url.href).searchParams;
		if (sp.has("issue") || sp.has("repo")) {
			sp.delete("issue");
			sp.delete("repo");

			goto(`/issues${[...sp.keys()].length ? "?" + sp.toString() : ""}`, {
				shallow: true,
				replace: true
			});
		}
	}
</script>

<svelte:head>
	<title>ForgeDeck · 工单列表{data.project.id === "all" ? "" : ` · ${data.project.name}`}</title>
</svelte:head>

<svelte:window onkeydown={onKeydown}></svelte:window>

{#if !data.giteaOk}
	<div class="mb-4 rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-2.5 text-[13px] text-red-300">
		Gitea 工单源不可达，工单列表暂时为空。其余模块不受影响。
	</div>
{/if}

<section>
	<!-- 标题栏 -->
	<div class="mb-3 flex flex-wrap items-center gap-3">
		<h2 class="text-[15px] font-semibold">工单动态{data.project.label ? ` · ${data.project.name}` : ""}{data.aggregate ? " · 全仓聚合" : ""}</h2>
		<span class="text-xs text-mut">显示 {filtered.length} / 共 {data.issues.length} 张</span>
		{#if filtered.length}
			<button
				type="button"
				class="text-[11px] text-mut2 transition-colors hover:text-acc"
				onclick={exportCsv}
				title="把当前筛选排序结果导出为 CSV（Excel 可直接打开）"
			>⬇ 导出 CSV</button>
		{/if}
			{#if milestone}
				<button
					type="button"
					class="flex items-center gap-1 rounded bg-acc/15 px-1.5 py-0.5 text-[11px] text-acc transition-colors hover:bg-acc/25"
					onclick={() => {
						milestone = "";
						syncNow();
					}}
					title="清除阶段筛选"
				>阶段：{data.issues.find((i) => String(i.milestone) === milestone)?.milestoneTitle || "#" + milestone} ✕</button>
			{/if}
		{#if data.issues.some((i) => i.overdue) || data.issues.some((i) => i.stale)}
			<span class="flex items-center gap-2 text-[11px]">
				{#if data.issues.some((i) => i.overdue)}
					<span class="rounded bg-red-400/20 px-1.5 py-0.5 text-red-300">{data.issues.filter((i) => i.overdue).length} 超期</span>
				{/if}
				{#if data.issues.some((i) => i.stale)}
					<span class="rounded bg-amber-400/20 px-1.5 py-0.5 text-amber-300">{data.issues.filter((i) => i.stale).length} 停滞</span>
				{/if}
			</span>
		{/if}
		<div class="ml-auto flex items-center gap-2 text-xs max-sm:w-full max-sm:justify-end">
			{#if data.user}
				<button
					type="button"
					class="rounded-md border border-line2 bg-panel2 px-3 py-1 text-[12px] text-txt2 transition-colors {selecting
						? 'border-acc/40 bg-acc/15 text-acc'
						: 'hover:border-acc/40 hover:text-txt'}"
					onclick={toggleSelecting}
					title="多选后可批量换状态 / 批量指派"
				>{selecting ? "✕ 退出多选" : "☑ 批量"}</button>
				<button
					type="button"
					class="btn-primary px-3 py-1 text-[12px]"
					onclick={() => showNew = true}
					title="快捷键 n"
				>+ 新建工单</button>
			{/if}
			<a href="{data.urls.gitea}/{data.repo}/issues" class="text-acc/80 hover:text-acc" target="_blank" rel="noreferrer">
				在 Gitea 中打开 ↗
			</a>
		</div>
	</div>

	<!-- 搜索 + 筛选面板（搜索独占一行；时间/排序随状态行右侧；清空在快捷行末尾）
	     手机端：筛选区默认折叠，点「筛选」展开 -->
	<div class="mb-4 space-y-2.5 rounded-xl border border-line bg-panel p-3 sm:p-3.5">
		<!-- 搜索框（独立一行，快捷键 /）+ 手机端筛选开关 -->
		<div class="flex items-center gap-2">
			<input
				type="text"
				class="min-w-0 flex-1 rounded-lg border border-line bg-panel2 px-3 py-2 text-[13px] text-txt placeholder-mut2 outline-none focus:border-acc/40 max-sm:text-[16px]"
				placeholder="搜索工单：标题 / 正文 / 标签 / 人员 或 #编号"
				bind:this={searchInput}
				bind:value={searchText}
				oninput={onSearchInput}
			/>
			<button
				type="button"
				class="relative shrink-0 rounded-lg border px-3 py-2 text-[13px] transition-colors md:hidden {showFilters || activeFilterCount
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel2 text-txt2'}"
				onclick={() => showFilters = !showFilters}
				aria-expanded={showFilters}
			>
				☰ 筛选
				{#if activeFilterCount}
					<span class="absolute -right-1.5 -top-1.5 grid min-w-4 place-items-center rounded-full bg-acc px-1 text-[10px] font-medium leading-4 text-bg">{activeFilterCount}</span>
				{/if}
			</button>
		</div>

		<!-- 筛选区：PC（md 以上）始终显示；手机端由「筛选」按钮控制展开 -->
		<div class="{showFilters ? 'block' : 'hidden'} space-y-2.5 md:block">
			<!-- 常用筛选第 1 行：状态（全部展示）+ 右侧时间/排序 -->
			<div class="flex flex-wrap items-center gap-1.5">
			<span class="mr-1 w-10 shrink-0 text-[11px] font-medium text-mut2">状态</span>
				{#each buckets as b (b)}
					{@const cnt = bucketCounts[b] ?? 0}
					<button
						type="button"
						class="flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors {bucket === b
							? 'border-acc/40 bg-acc/15 text-acc'
							: 'border-line2 bg-panel2 text-txt2 hover:border-line2 hover:text-txt'}"
						onclick={() => pickBucket(b)}
					>
						<span>{b}</span>
						{#if cnt > 0}
						<span class="font-mono text-[10px] {bucket === b ? 'text-acc/80' : 'text-mut2'}">{cnt}</span>
						{/if}
					</button>
				{/each}
				<span class="mx-1.5 h-4 w-px bg-line"></span>
				<select
					aria-label="时间范围"
					bind:value={timeFilter}
					onchange={syncNow}
					class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none"
				>
					<option value="all">全部时间</option>
					<option value="today">今天更新</option>
					<option value="3d">近 3 天</option>
					<option value="7d">近 7 天</option>
					<option value="30d">近 30 天</option>
				</select>
				<span class="mx-1.5 h-4 w-px bg-line"></span>
				<select
					aria-label="排序方式"
					bind:value={sortBy}
					onchange={syncNow}
					class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none"
				>
					<option value="updated_desc">最近更新</option>
					<option value="created_desc">最新创建</option>
					<option value="priority">优先级 P0→P2</option>
					<option value="number_desc">编号 新→旧</option>
					<option value="number_asc">编号 旧→新</option>
				</select>
			</div>

			<!-- 常用筛选第 2 行：角色 + 优先级 + 负责人（全部展示） -->
			<div class="flex flex-wrap items-center gap-1.5">
			<span class="mr-1 w-10 shrink-0 text-[11px] font-medium text-mut2">角色</span>
				{#each roles as r (r)}
					<button
						type="button"
						class="rounded-full border px-3 py-1 text-xs transition-colors {role === r
							? 'border-acc/40 bg-acc/15 text-acc'
							: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
					onclick={() => { role = r; syncNow(); }}
					>{r}</button>
				{/each}
				<span class="mx-1.5 h-4 w-px bg-line"></span>
				<span class="text-[11px] text-mut2">优先级</span>
				{#each priorities as p (p)}
					<button
						type="button"
						class="rounded-full border px-2.5 py-1 text-xs transition-colors {priority === p
							? 'border-acc/40 bg-acc/15 text-acc'
							: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
					onclick={() => { priority = p; syncNow(); }}
					>{p}</button>
				{/each}
				<span class="mx-1.5 h-4 w-px bg-line"></span>
				<label class="flex items-center gap-1.5 text-[11px] text-mut2">
					负责人
					<select
						bind:value={assignee}
						onchange={() => {
							// 选了具体负责人时自动看 TA 的全部单（含已关闭——否则像“没反应”）；
							// 选回「全部」恢复默认的进行中视图
							if (assignee === "全部") stateFilter = "open";
							else stateFilter = "all";
							syncNow();
						}}
						class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none"
					>
						{#each assigneeOptions as a (a)}
							<option value={a}>{nameOf(a)}</option>
						{/each}
					</select>
				</label>
		</div>

			<!-- 特殊快捷筛选（可叠加） -->
		<div class="flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2.5">
			<span class="mr-1 w-10 shrink-0 text-[11px] font-medium text-mut2">快捷</span>
				<button
					type="button"
					class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyProblems
						? 'border-red-400/50 bg-red-400/15 text-red-200'
						: 'border-line bg-panel2 text-mut hover:text-txt'}"
				onclick={() => { onlyProblems = !onlyProblems; syncNow(); }}
					title="超期或停滞的问题单（告警条入口）"
				>⚠ 问题单</button>
				<button
					type="button"
					class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyOverdue
						? 'border-red-400/50 bg-red-400/15 text-red-200'
						: 'border-line bg-panel2 text-mut hover:text-txt'}"
				onclick={() => { onlyOverdue = !onlyOverdue; syncNow(); }}
				>🔴 仅超期</button>
				<button
					type="button"
					class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyStale
						? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
						: 'border-line bg-panel2 text-mut hover:text-txt'}"
				onclick={() => { onlyStale = !onlyStale; syncNow(); }}
				>🟡 仅停滞</button>
				<button
					type="button"
					class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyCommented
						? 'border-acc/40 bg-acc/15 text-acc'
						: 'border-line bg-panel2 text-mut hover:text-txt'}"
				onclick={() => { onlyCommented = !onlyCommented; syncNow(); }}
				>💬 有评论</button>
				<button
					type="button"
					class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyUnassigned
						? 'border-acc/40 bg-acc/15 text-acc'
						: 'border-line bg-panel2 text-mut hover:text-txt'}"
					onclick={() => {
						onlyUnassigned = !onlyUnassigned;
						if (onlyUnassigned) onlyMine = false;
						syncNow();
					}}
				>👤 无人认领</button>
				{#if data.user}
					<button
						type="button"
						class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyMine
							? 'border-acc/40 bg-acc/15 text-acc'
							: 'border-line bg-panel2 text-mut hover:text-txt'}"
						onclick={() => {
							onlyMine = !onlyMine;
							if (onlyMine) onlyUnassigned = false;
							syncNow();
						}}
					>⭐ 指派给我</button>
				{/if}
				{#if hasActiveFilter}
					<button
						type="button"
						class="ml-auto rounded-md border border-line2 px-2.5 py-0.5 text-[11px] text-mut hover:border-acc/40 hover:text-txt"
						onclick={resetFilters}
					>↺ 清空</button>
				{/if}
			</div>
		</div>

		<!-- 手机端：筛选展开时给个「收起」 -->
		{#if showFilters}
			<button
				type="button"
				class="w-full rounded-lg border border-line2 py-2 text-[12px] text-mut transition-colors hover:text-txt md:hidden"
				onclick={() => showFilters = false}
			>▲ 收起筛选</button>
		{/if}
	</div>

	<!-- 工单时间线列表 -->

	{#if groups.length === 0 || groups.length === 1 && groups[0][1].length === 0}
		<div
			class="rounded-xl border border-line bg-panel px-4 py-10 text-center text-sm text-mut"
		>
			没有符合条件的工单
			{#if hasActiveFilter}
				<button type="button" class="ml-2 text-acc hover:underline" onclick={resetFilters}>清空筛选</button>
			{/if}
		</div>
	{:else}
		<div class="relative {timeGrouped ? 'pl-4 sm:pl-6' : ''}" bind:this={listEl}>
			{#if timeGrouped}<div class="absolute bottom-2 left-[5px] top-2 w-px bg-line sm:left-[7px]"></div>{/if}
			{#each groups as [day, items] (day || "__flat__")}
				<div class="relative {timeGrouped ? 'mb-5' : 'space-y-2'}">
					{#if timeGrouped}
						<span class="absolute -left-4 top-1.5 size-[9px] rounded-full border-2 border-bg bg-mut sm:-left-6"></span>
						<div class="mb-2 text-xs font-medium text-mut">{dayLabel(day)} <span class="text-mut2">{items.length} 张</span></div>
					{/if}
						<div class="space-y-2">
							{#each items as it (it.repo + "#" + it.n)}
								{@const urgCls = bucketTier(it.bucket) === "L3"
									? it.bucket === "待拍板"
										? "border-l-[3px] border-l-warn border-warn/50 bg-warn/[0.06]"
										: "border-l-[3px] border-l-danger border-danger/50 bg-danger/[0.06]"
									: it.overdue
										? "border-l-[3px] border-l-danger"
										: it.stale
											? "border-l-[3px] border-l-stall"
											: ""}
								{@const baseBorder = selected.includes(keyOf(it))
									? "border-acc/60 ring-1 ring-acc/40"
									: it.overdue
										? "border-red-400/40"
										: it.stale
											? "border-amber-400/40"
											: "border-line hover:border-line2"}
								<button
									type="button"
									data-relkey={keyOf(it)}
									class="block w-full cursor-pointer rounded-xl border bg-panel p-3.5 text-left transition-all {selecting
										? 'hover:bg-panel2'
										: 'hover:-translate-y-px hover:bg-panel2'} {urgCls} {baseBorder} {rel?.classFor(keyOf(it))}"
									onmouseenter={() => {
										if (!selecting) rel?.enter(it); // 批量选择时不弹关联浮窗，免得挡住下一行
									}}
									onmouseleave={() => rel?.leave()}
									onclick={() => {
										if (selecting) {
											toggleSelect(it);
										} else {
											rel?.dismiss(); // 开抽屉前收起连线与浮窗
											openIssue = { n: it.n, repo: it.repo };
										}
									}}
								>
								<div class="flex items-center gap-2">
									{#if selecting}
										<span
											class="flex size-4 shrink-0 items-center justify-center rounded border text-[10px] leading-none {selected.includes(keyOf(it))
												? 'border-acc bg-acc text-bg'
												: 'border-line2 bg-panel2 text-transparent'}"
										>✓</span>
									{/if}
									{#if display.showNumber}<span class="font-mono text-xs text-mut2">#{it.n}</span>{/if}
									<span class="issue-title min-w-0 flex-1 truncate text-[13px] font-medium {it.state === 'closed' ? 'text-mut' : 'text-txt'}">{@html renderTitle(it.title, searchText)}</span>
									{#if it.comments}<span class="shrink-0 text-[11px] text-mut2">💬 {it.comments}</span>{/if}
									{#if display.showAgo}
										<span class="ml-auto shrink-0 text-[11px] text-mut2">{fmtAgo(it.updated)}</span>
									{/if}
								</div>
								<div class="mt-2 flex flex-wrap items-center gap-1.5">
									{#if pinnedSet.has(keyOf(it))}
										<span class="rounded bg-acc/15 px-1.5 py-0.5 text-[11px] text-acc" title="已固定在列表置顶区（📌 在卡片快捷键或抽屉里取消）">📌 已固定</span>
									{/if}
									<BucketBadge bucket={it.bucket} />
									{#if data.costs[keyOf(it)]}
										<span
											class="rounded bg-amber-400/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300/90"
											title="近 30 天 AI 会话归集 Token（按单计，随日报刷新）"
										>⚡ {fmtCost(data.costs[keyOf(it)].total)}</span>
									{/if}
									{#if showProjectChip(it, data.aggregate)}<span class="rounded bg-white/5 px-1.5 py-0.5 text-[11px] text-mut">{it.project}</span>{/if}
									{#if showRoleChip(it, nameOf, display.showAssignee)}<span class="rounded border px-1.5 py-0.5 text-[11px] {roleStyle(it.role) || 'border-line2 bg-panel2 text-txt2'}">{it.role}</span>{/if}
									{#if display.showAssignee}
										{#each it.assignees as a, ai (ai)}
											<span class="rounded-full px-1.5 py-0.5 text-[11px] {roleStyle(nameOf(a), a) || 'bg-acc/10 text-acc/90'}" title="@{a}">@{nameOf(a)}</span>
										{/each}
									{/if}
									{#if it.due}<span class="text-fd-xs {it.overdue ? 'font-semibold text-red-300' : 'text-mut2'}">截止 {it.due.slice(5, 10)}{it.overdue ? " · 超期" : ""}</span>{/if}
									{#if it.stale}<span class="fd-badge fd-badge-l2 bg-stall/20 text-stall border-stall/45"><StateIcon bucket="停滞" />停滞</span>{/if}
									{#each it.refs as ref, ri (ri)}<span class="max-w-full truncate rounded bg-white/5 px-1.5 py-0.5 text-[11px] text-mut" title="关联产物：{ref.url}">📄 {ref.text}</span>{/each}
								</div>
							</button>
						{/each}
					</div>
				</div>
			{/each}
			<RelationOverlay bind:this={rel} container={listEl} issues={data.issues} keyOf={keyOf} onOpen={(v) => { rel?.dismiss(); openIssue = { n: v.n, repo: v.repo }; }} />
		</div>
	{/if}
</section>

<!-- 批量操作浮条（手机端限宽 + 贴底部安全区） -->
{#if selecting && selected.length > 0}
	<div class="fixed bottom-3 left-1/2 z-50 flex w-[calc(100vw-1.5rem)] max-w-xl -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-acc/40 bg-panel/95 px-4 py-2.5 shadow-2xl backdrop-blur sm:bottom-5 sm:w-auto" transition:fly={{ y: 12, duration: dur(200) }}>
		<span class="text-[13px] text-txt">已选 <span class="font-mono font-semibold text-acc">{selected.length}</span> 张</span>
		<span class="h-4 w-px bg-line"></span>
		<label class="flex items-center gap-1.5 text-[12px] text-mut">
			状态
			<select bind:value={batchBucket} class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none" disabled={batchBusy}>
				<option value="">不修改</option>
				{#each ALL_BUCKETS as b (b)}<option value={b}>{b}</option>{/each}
			</select>
		</label>
		<label class="flex items-center gap-1.5 text-[12px] text-mut">
			指派
			<select bind:value={batchAssignee} class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none" disabled={batchBusy}>
				<option value="">不修改</option>
				{#each data.members as m (m.login)}<option value={m.login}>@{m.displayName}</option>{/each}
			</select>
		</label>
		<button
			type="button"
			disabled={batchBusy}
			class="rounded-md bg-acc/85 px-3.5 py-1.5 text-[12px] font-medium text-bg hover:bg-acc disabled:opacity-50"
			onclick={applyBatch}
		>{batchBusy ? "应用中…" : "应用"}</button>
		<button
			type="button"
			disabled={batchBusy}
			class="rounded-md border border-line2 px-3 py-1.5 text-[12px] text-txt2 hover:text-txt disabled:opacity-50"
			onclick={() => { selected = []; }}
		>取消选择</button>
	</div>
{/if}

{#if toast}
	<div class="fixed bottom-20 left-1/2 z-[60] max-w-md -translate-x-1/2 rounded-lg border border-acc/40 bg-panel/95 px-4 py-2.5 text-[13px] text-txt shadow-xl backdrop-blur">{toast}</div>
{/if}

{#if showNew}
	<NewIssueModal
		project={projectId}
		projects={data.aggregate ? data.projects : undefined}
		projectLabel={data.project.label}
		labels={data.labels}
		members={data.members}
		onClose={() => showNew = false}
		onCreated={(n, repo) => openIssue = { n, repo }}
	/>
{/if}

{#if openIssue !== null}
	<!-- 速8：抽屉首次打开才加载（含 marked+DOMPurify 包），首屏脚本少背约 50KB gzip -->
	{#await import("#lib/components/IssueDrawer.svelte") then D}
		{@const Drawer = D.default}
		<Drawer
			number={openIssue.n}
			repo={openIssue.repo}
			pulse={issuePulse.id}
			project={projectId}
			loggedIn={!!data.user}
			isAdmin={data.user?.isAdmin}
			login={data.user?.login}
			labels={data.labels}
			members={data.members}
			onClose={closeDrawer}
			onSelect={(n, repo) => openIssue = { n, repo }}
			siblings={navList}
			onActionDone={() => refreshAll()}
		/>
	{/await}
{/if}
