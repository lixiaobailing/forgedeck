<script lang="ts">
	import type { PageProps } from "./$types";
	import { goto, refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import NewIssueModal from "#lib/components/NewIssueModal.svelte";
	import RelationOverlay from "#lib/components/RelationOverlay.svelte";
	import { display, pref, setOrder, toggleColCollapsed, togglePinned, isColPinnable, DEFAULT_COLUMNS } from "#lib/stores/prefs.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { bucketTier } from "#lib/buckets.ts";
	import BucketBadge from "#lib/components/BucketBadge.svelte";
	import { makeNameLookup } from "#lib/members.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { showRoleChip, roleStyle } from "#lib/issueChips.ts";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { fmtAgo, fmtCompact as fmtCost } from "#lib/format.ts";
	import { ROLES as ROLES_CORE } from "#lib/constants.ts";
	import type { IssueView } from "#lib/server/issueView.ts";

	let { data }: PageProps = $props();

	/** 账号 → 中文别名（卡片上的 @负责人、筛选下拉） */
	const nameOf = $derived(makeNameLookup(data.members));

	// ── 筛选 / 排序 ──
	type SortBy = "manual" | "created_desc" | "created_asc" | "priority" | "title" | "number";
	let role = $state("全部");
	let priority = $state("全部");
	let onlyOverdue = $state(false);
	let onlyStale = $state(false);
	let sortBy = $state<SortBy>("manual");
	let searchText = $state("");
	let searchInput: HTMLInputElement | undefined = $state();
	let showNew = $state(false);
	let toast = $state("");

	const ROLES = ["全部", ...ROLES_CORE] as const;
	const PRIORITIES = ["全部", "P0", "P1", "P2"] as const;

	function priorityOf(i: IssueView): string {
		for (const p of ["P0", "P1", "P2"]) {
			if (i.labels.includes(p)) return p;
		}
		const m = i.title.match(/#(P[0-2])\b/i);
		return m ? m[1].toUpperCase() : "";
	}

	const hasBoardFilter = $derived(
		role !== "全部" || priority !== "全部" || onlyOverdue || onlyStale
	);
	function resetBoardFilters() {
		role = "全部";
		priority = "全部";
		onlyOverdue = false;
		onlyStale = false;
	}

	// 工单抽屉：支持 ?issue=123&repo=… 直达（通知中心入口），关闭后清参数。
	// 抽屉只在客户端打开。记住「已应用过的直达签名」：同签名（关闭后）不重开；
	// 新签名（已在看板页时通知铃跳来另一张单）→ 打开它。
	const urlIssueOf = (): { n: number; repo?: string } | null => {
		const n = Number(page.url.searchParams.get("issue"));
		return n > 0 ? { n, repo: page.url.searchParams.get("repo") ?? undefined } : null;
	};
	let appliedSig = "";
	let openIssue = $state<{ n: number; repo?: string } | null>(null);
	$effect(() => {
		const cur = urlIssueOf();
		if (!cur) return;
		const sig = `${cur.n}@${cur.repo ?? ""}`;
		if (sig === appliedSig) return;
		appliedSig = sig;
		openIssue = cur;
	});
	function closeDrawer() {
		openIssue = null;
		const sp = new URL(page.url.href).searchParams;
		if (sp.has("issue") || sp.has("repo")) {
			sp.delete("issue");
			sp.delete("repo");

			goto(`/board${[...sp.keys()].length ? "?" + sp.toString() : ""}`, {
				shallow: true,
				replace: true
			});
		}
	}

	// 项目筛选由侧边栏经 ?project= 驱动
	const projectId = $derived(page.url.searchParams.get("project") ?? "all");
	const projectLabel = $derived(data.project.label);

	// 聚合视图跨仓编号会重复（repoA#1 / repoB#1）：水合 key / 去重一律用 repo#n
	const keyOf = (i: IssueView) => i.repo + "#" + i.n;
	// 成本角标数值缩写（data.costs 来自 issue_rollup 只读快照）——fmtCost 收口到 $lib/format

	// ── 关联连线（悬停卡片时，把「引用 / 被引用(子任务·复验单)」用工单间的彩色曲线连起来）──
	// 实现：RelationOverlay 公共组件（看板 / 列表共用）；数据 refKeys/subKeys 由服务端 issuePage 回填。
	// 定位：组件以 fixed 浮在整个视口上（不依附看板面板的尺寸），坐标按根节点 zoom（fontScale）
	// 的实测缩放比换算——直接拿视觉坐标当布局像素用会越往右下偏得越多；连线裁进看板可见范围。
	let boardEl: HTMLElement | undefined = $state();
	let rel: RelationOverlay | undefined = $state();

	const filtered = $derived(
		data.issues.filter((i) => {
		if (role !== "全部" && i.role !== role) return false;
		if (priority !== "全部" && priorityOf(i) !== priority) return false;
		if (onlyOverdue && !i.overdue) return false;
		if (onlyStale && !i.stale) return false;
		const q = searchText.trim().toLowerCase();
		// 标签 / 工作人员也参与搜索（登录名 + 中文显示名），与列表页口径一致
			const hitWhoOrTag =
				i.labels.some((t) => t.toLowerCase().includes(q)) ||
				i.assignees.some((a) => a.toLowerCase().includes(q) || nameOf(a).toLowerCase().includes(q));
		if (q && !(i.title.toLowerCase().includes(q) || i.n === Number(q.replace("#", "")) || hitWhoOrTag)) return false;
		return true;
		})
	);

	// ── 手动位置（列内拖动排序）──
	// 存储结构：pref.v.boardOrder[orderKey] = { 列名: [repo#n…] }（复合键，聚合跨仓不撞号）
	const orderKey = $derived(`board:${projectId}`);

	const orderMap = $derived<Record<string, string[]>>(pref.v.boardOrder[orderKey] as Record<string, string[]> | undefined ?? {});

	function writeOrder(next: Record<string, string[]>) {
		setOrder(orderKey, next);
	}

	function rankP(i: IssueView): number {
		const p = priorityOf(i);
		return p === "P0" ? 0 : p === "P1" ? 1 : p === "P2" ? 2 : 9;
	}
	function baseSort(list: IssueView[]): IssueView[] {
		const c = [...list];
		switch (sortBy) {
			case "created_desc": c.sort((a, b) => b.n - a.n); break;
			case "created_asc": c.sort((a, b) => a.n - b.n); break;
			case "priority": c.sort((a, b) => rankP(a) - rankP(b) || b.n - a.n); break;
			case "title": c.sort((a, b) => a.title.localeCompare(b.title, "zh-CN")); break;
			case "number": c.sort((a, b) => a.n - b.n); break;
			default: c.sort((a, b) => b.n - a.n);
		}
		return c;
	}
	function sortedFor(colName: string, cards: IssueView[]): IssueView[] {
		const base = baseSort(cards);
		// 手动（位置）排序：按 boardOrder 里记录的键序
		let seq = base;
		if (sortBy === "manual") {
			const idx = new Map((orderMap[colName] ?? []).map((k, i) => [k, i]));
			seq = [
				...base.filter((c) => idx.has(keyOf(c))).sort((a, b) => (idx.get(keyOf(a)) ?? 0) - (idx.get(keyOf(b)) ?? 0)),
				...base.filter((c) => !idx.has(keyOf(c)))
			];
		}
		// 列允许固定（设置→工作流「可固定」）时，📌 固定的工单排在该列最前，其余照常排序
		if (!colPinnable(colName)) return seq;
		const pins = pref.v.pinned ?? [];
		if (!pins.length) return seq;
		const pinSet = new Set(pins);
		return [...seq.filter((c) => pinSet.has(keyOf(c))), ...seq.filter((c) => !pinSet.has(keyOf(c)))];
	}

	/** 按列名查「可固定」开关（agents 团队/完成列等配置来自 设置→工作流） */
	const colPinnable = (colName: string): boolean => {
		const c = (pref.v.columns ?? DEFAULT_COLUMNS).find((c) => c.name === colName);
		return c ? isColPinnable(c) : false;
	};
	const pinnedSet = $derived(new Set(pref.v.pinned ?? []));

	// ── 未入列工单（状态不在当前看板列，如「挂起 / 升级」）：折入语义最近的列并打「未入列」标 ──
	// 挂起 → 进行中（暂停的活仍是进行中的工作）；升级 → 待拍板（升级即需要拍板）；其它未知状态 → 待认领。
	// 只在该状态没有自己的列时才折入；之后在 设置→工作流 加了对应列，工单自动回到真列。
	// 拖拽语义不变：把折入的卡拖到任何列 = 改状态（比如把挂起卡拖到待拍板 = 恢复并推进）。
	const ORPHAN_HOST: Record<string, string> = { 挂起: "进行中", 升级: "待拍板" };
	const colNameSet = $derived(new Set((pref.v.columns ?? DEFAULT_COLUMNS).map((c) => c.name)));
	function orphanHostOf(bucket: string): string {
		return ORPHAN_HOST[bucket] ?? "待认领";
	}
	const columns = $derived(
		(pref.v.columns ?? DEFAULT_COLUMNS).map((col) => ({
		...col,
		cards: sortedFor(col.name, filtered.filter((i) => i.bucket === col.name || !colNameSet.has(i.bucket) && orphanHostOf(i.bucket) === col.name))
	})));

	// ── 手机端单列模式：顶部横向 tab 选列，一次只显示一列（替代横向滚动的多列）──
	// 抽屉「上一张 / 下一张」的队列：按看板列序（含折叠列），列内即卡片顺序
	const navList = $derived(columns.flatMap((col) => col.cards.map((c) => ({ n: c.n, repo: c.repo, title: c.title }))));
	let mobileCol = $state("");
	// 列变化后若当前选中的列已不存在，回退到第一列
	$effect(() => {
		const names = columns.map((c) => c.name);
		if (!names.includes(mobileCol)) mobileCol = names[0] ?? "";
	});

	// ── 触摸拖拽（Pointer Events）：手机浏览器不支持原生 HTML5 Drag-and-Drop ──
	// 长按卡片 260ms 进入拖动（期间移动超 8px 视为滚动取消）；拖动中跟随手指的浮影 +
	// 目标列高亮；松手落到指针所在的列。PC 鼠标仍走原生 DnD（体验更好，含列内排序）。
	let touchDrag = $state<{ key: string; x: number; y: number; title: string; overCol: string } | null>(null);
	let touchPressTimer: ReturnType<typeof setTimeout> | undefined;
	let touchStart = { x: 0, y: 0, key: "" };
	// 长按拖动结束后紧跟的那次 click 要吞掉（否则松手即打开抽屉）
	let suppressClick = false;
	const colUnderPoint = (x: number, y: number): string => {
		const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-col]");
		return el?.dataset.col ?? "";
	};
	function onCardPointerDown(e: PointerEvent, it: IssueView) {
		if (e.pointerType === "mouse") return; // 鼠标走原生 DnD
		if (!data.user) return; // 游客只读，不拖
		touchStart = { x: e.clientX, y: e.clientY, key: keyOf(it) };
		clearTimeout(touchPressTimer);
		touchPressTimer = setTimeout(() => {
			touchDrag = { key: keyOf(it), x: touchStart.x, y: touchStart.y, title: it.title, overCol: it.bucket };
		}, 260);
	}
	function onCardPointerMove(e: PointerEvent) {
		if (touchDrag) {
			// 已进入拖动：阻止页面滚动，跟随手指
			e.preventDefault();
			touchDrag = { ...touchDrag, x: e.clientX, y: e.clientY, overCol: colUnderPoint(e.clientX, e.clientY) || touchDrag.overCol };
			return;
		}
		// 未进入拖动：移动超 8px 说明是在滚动列表，取消长按
		if (touchPressTimer && Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) > 8) {
			clearTimeout(touchPressTimer);
		}
	}
	async function onCardPointerUp() {
		clearTimeout(touchPressTimer);
		const d = touchDrag;
		touchDrag = null;
		if (!d) return;
		suppressClick = true;
		setTimeout(() => suppressClick = false, 400);
		const col = colUnderPoint(d.x, d.y);
		if (!col) return;
		const issue = data.issues.find((i) => keyOf(i) === d.key);
		if (!issue || issue.bucket === col) return;
		// 复用与 DnD 相同的落点逻辑
		dragKey = d.key;
		dragTarget = null;
		await onDrop(col);
	}

	// ── 拖拽 ──
	let dragKey = $state<string | null>(null);
	// 聚合视图卡片左侧色条：按仓库名稳定取色
	const REPO_COLORS = ["bg-acc/70", "bg-emerald-400/70", "bg-violet-400/70", "bg-amber-400/70", "bg-rose-400/70"];
	function repoColor(repo: string): string {
		let h = 0;
		for (let i = 0; i < repo.length; i++) h = h * 31 + repo.charCodeAt(i) | 0;
		return REPO_COLORS[Math.abs(h) % REPO_COLORS.length];
	}
	let dragOverCol = $state("");
	let dragTarget = $state<{ key: string; before: boolean } | null>(null);
	let dragBusy = $state(false);
	let quickBusy = $state(false);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	function showToast(msg: string) {
		toast = msg;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => toast = "", 6000);
	}
	function cardDragOver(e: DragEvent, key: string, colName: string) {
		e.preventDefault();
		dragOverCol = colName;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		dragTarget = { key, before: e.clientY < r.top + r.height / 2 };
	}
	function reorderLocal(col: string, key: string, targetKey: string, before: boolean) {
		const cur = { ...orderMap };
		const seq = [...cur[col] ?? []].filter((x) => x !== key);
		const at = seq.indexOf(targetKey);
		seq.splice(at === -1 ? seq.length : at + (before ? 0 : 1), 0, key);
		cur[col] = seq;
		writeOrder(cur);
	}
	/** 悬停快捷操作：认领 / 推进到下一列（写操作走 API，成功后刷新看板） */
	async function quickOp(it: IssueView, body: Record<string, unknown>, label: string) {
		if (quickBusy) return;
		quickBusy = true;
		try {
			const q =
				data.aggregate && it.repo
					? "repo=" + encodeURIComponent(it.repo)
					: "project=" + encodeURIComponent(projectId);
			const r = await fetch(`/api/issues/${it.n}?${q}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body)
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
			await refreshAll();
		} catch (e) {
			showToast(label + "失败：" + String(e).slice(0, 80));
		} finally {
			quickBusy = false;
		}
	}
	function nextColOf(it: IssueView): string | null {
		const cols = pref.v.columns ?? DEFAULT_COLUMNS;
		const i = cols.findIndex((c) => c.name === it.bucket);
		if (i === -1 || i >= cols.length - 1) return null;
		return cols[i + 1].name;
	}
	async function onDrop(colName: string) {
		dragOverCol = "";
		const key = dragKey;
		dragKey = null;
		const target = dragTarget;
		dragTarget = null;
		if (key === null) return;
		const issue = data.issues.find((i) => keyOf(i) === key);
		if (!issue) return;
		if (issue.bucket === colName) {
			if (target && target.key !== key) reorderLocal(colName, key, target.key, target.before);
			return;
		}
		dragBusy = true;
		try {
			// 聚合视图下跨仓拖拽按单自己的仓库发请求；单项目视图按当前项目
			const q =
				data.aggregate && issue.repo
					? "repo=" + encodeURIComponent(issue.repo)
					: "project=" + encodeURIComponent(projectId);
			const r = await fetch(`/api/issues/${issue.n}?${q}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ bucket: colName })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "同步失败");
			const cur = { ...orderMap };
			for (const c of Object.keys(cur)) cur[c] = cur[c].filter((x) => x !== key);
			const seq = [...cur[colName] ?? []];
			const at = target ? seq.indexOf(target.key) : -1;
			seq.splice(at === -1 ? seq.length : at + (target?.before ? 0 : 1), 0, key);
			cur[colName] = seq;
			writeOrder(cur);
			await refreshAll();
		} catch (e) {
			showToast("同步失败：" + String(e).slice(0, 90));
			void fetch("/api/log-error", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ source: "board", message: "拖动同步失败 " + key + " → " + colName + ": " + String(e) })
			}).catch(() => {});
		} finally {
			dragBusy = false;
		}
	}

	// ── 列折叠 ──
	const collapsedSet = $derived(new Set(pref.v.collapsedCols ?? []));

	// ── 快捷键：/ 聚焦搜索、n 新建工单（输入框内不触发）──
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
</script>

<svelte:head>
	<title>ForgeDeck · 看板{projectLabel ? ` · ${projectLabel}` : ""}</title>
</svelte:head>

<svelte:window onkeydown={onKeydown}></svelte:window>

{#if !data.giteaOk}
	<div class="mb-4 rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-2.5 text-[13px] text-red-300">
		Gitea 工单源不可达，看板暂为空。
	</div>
{/if}

<div class="mb-3 space-y-2">
	<div class="flex flex-wrap items-center gap-2 sm:gap-3">
		<h2 class="text-[15px] font-semibold">看板</h2>
		<span class="text-xs text-mut">{filtered.length} 张 · {data.updated}</span>
		<div class="ml-auto flex items-center gap-2 text-xs">
			{#if data.user}
				<button
					type="button"
					class="btn-primary px-3 py-1 text-[12px]"
					onclick={() => showNew = true}
				>+ 新建工单</button>
			{/if}
			<a href="{data.urls.gitea}/{data.repo}/issues" class="text-acc/80 hover:text-acc" target="_blank" rel="noreferrer" title="在 Gitea 中打开当前仓库工单">
				在 Gitea 中打开 ↗
			</a>
		</div>
	</div>

	<!-- 搜索工单：单列一行 -->
	<div>
		<input
			type="text"
			bind:this={searchInput}
			class="w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[13px] text-txt placeholder-mut2 outline-none focus:border-acc/40 max-sm:text-[16px]"
			placeholder="搜索工单：标题 / 标签 / 人员 或 #编号"
			bind:value={searchText}
		/>
	</div>

	<!-- 筛选行：角色 | 优先级 | 快捷（超期/停滞）| 排序 | 清空 -->
	<div class="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-panel px-3 py-2 text-xs">
		{#each ROLES as r (r)}
			<button
				type="button"
				class="rounded-full border px-2.5 py-0.5 transition-colors {role === r
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				onclick={() => role = r}
			>{r}</button>
		{/each}
		<span class="mx-1 h-4 w-px bg-line"></span>
		{#each PRIORITIES as p (p)}
			<button
				type="button"
				class="rounded-full border px-2.5 py-0.5 transition-colors {priority === p
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				onclick={() => priority = p}
			>{p}</button>
		{/each}
		<span class="mx-1 h-4 w-px bg-line"></span>
		<button
			type="button"
			class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyOverdue
				? 'border-red-400/50 bg-red-400/15 text-red-200'
				: 'border-line bg-panel2 text-mut hover:text-txt'}"
			onclick={() => onlyOverdue = !onlyOverdue}
		>🔴 仅超期</button>
		<button
			type="button"
			class="rounded-md border px-2 py-0.5 text-[11px] transition-colors {onlyStale
				? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
				: 'border-line bg-panel2 text-mut hover:text-txt'}"
			onclick={() => onlyStale = !onlyStale}
		>🟡 仅停滞</button>
		<label class="ml-1 flex items-center gap-1 text-[11px] text-mut2">
			排序
			<select bind:value={sortBy} class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none">
				<option value="manual">手动（位置）</option>
				<option value="created_desc">创建日期 新→旧</option>
				<option value="created_asc">创建日期 旧→新</option>
				<option value="priority">优先级</option>
				<option value="title">标题</option>
				<option value="number">任务编号</option>
			</select>
		</label>
		{#if hasBoardFilter}
			<button
				type="button"
				class="ml-auto rounded-md border border-line2 px-2 py-0.5 text-[11px] text-mut hover:border-acc/40 hover:text-txt"
				onclick={resetBoardFilters}
			>↺ 清空筛选</button>
		{/if}
	</div>
</div>

	<!-- 看板：PC 多列并排（横向滚动）；手机单列切换（上方 tab 选列）。
	     列间以细分隔线切分；折叠只收起卡片不改变列宽 -->
{#snippet card(it: IssueView, colName: string)}
	{@const dragging = dragKey === keyOf(it) || touchDrag?.key === keyOf(it)}
	{@const isTarget = dragTarget?.key === keyOf(it) && dragKey !== keyOf(it)}
	{@const isOrphan = !colNameSet.has(it.bucket)}
	<!-- 卡片容器用 div（内部含悬停快捷按钮，HTML 不允许 button 嵌套 button） -->
	{@const tier = bucketTier(it.bucket)}
		{@const urgencyCls =
			tier === "L3"
				? "border-l-[3px] border-l-warn " + (it.bucket === "待拍板" ? "border-warn/50 bg-warn/[0.06]" : "border-danger/50 bg-danger/[0.06]")
		: it.overdue
			? "border-l-[3px] border-l-danger"
					: it.stale
						? "border-l-[3px] border-l-stall"
						: ""}
	<div
		role="button"
		tabindex="0"
		draggable="true"
		data-relkey={keyOf(it)}
		class="group relative block w-full cursor-grab overflow-hidden rounded-lg border bg-panel2 p-3 text-left transition-colors {urgencyCls} {dragging ? 'opacity-40' : 'hover:border-line2'} active:cursor-grabbing {isTarget
				? dragTarget?.before ? 'before:absolute before:-top-0.5 before:h-0.5 before:w-full before:rounded-full before:bg-acc' : 'after:absolute after:-bottom-0.5 after:h-0.5 after:w-full after:rounded-full after:bg-acc'
				: 'border-line'} {it.overdue ? 'border-red-400/40' : it.stale ? 'border-amber-400/40' : ''} {rel?.classFor(keyOf(it))}"
			ondragstart={(e) => { rel?.dismiss(); dragKey = keyOf(it); e.dataTransfer?.setData("text/plain", keyOf(it)); }}
		ondragover={(e) => cardDragOver(e, keyOf(it), colName)}
		onpointerdown={(e) => onCardPointerDown(e, it)}
		onpointermove={onCardPointerMove}
		onpointerup={onCardPointerUp}
		onpointercancel={onCardPointerUp}
		onmouseenter={() => rel?.enter(it)}
		onmouseleave={() => rel?.leave()}
		onclick={() => {
			// 长按拖动结束后的那次 click 不应打开抽屉
				if (suppressClick) { suppressClick = false; return; }
			rel?.dismiss(); // 开抽屉前收起连线与浮窗
			openIssue = { n: it.n, repo: it.repo };
		}}
			onkeydown={(e) => { if (e.key === "Enter") { rel?.dismiss(); openIssue = { n: it.n, repo: it.repo }; } }}
	>
			{#if isTarget}<span class="fd-ring rounded-lg" aria-hidden="true"></span>{/if}
		{#if data.aggregate && it.repo}
			<span
				class="absolute left-0 top-0 h-full w-1 {repoColor(it.repo)}"
				title={it.repo}
			></span>
		{/if}
		{#if it.comments}
				<span class="absolute right-2 top-2 rounded-full bg-panel px-1.5 text-[10px] text-mut2">💬 {it.comments}</span>
		{/if}
		{#if !dragging}
			<!-- 快捷按钮：PC 悬停显示；触控端（无 hover）常显。📌 固定为本地偏好（游客也可用） -->
				<div class="absolute bottom-2 right-2 flex gap-1 [@media(hover:hover)]:hidden group-hover:[@media(hover:hover)]:flex">
				{#if colPinnable(colName)}
					{@const isPinned = pinnedSet.has(keyOf(it))}
					<button
						type="button"
						class="grid size-7 place-items-center rounded border bg-panel text-[11px] transition-colors {isPinned
							? 'border-acc/60 bg-acc/15 text-acc'
							: 'border-line2 text-mut2 hover:border-acc/40 hover:text-acc'}"
						title={isPinned ? "取消固定（不再置顶）" : "固定到「{colName}」列顶部"}
							onclick={(e) => { e.stopPropagation(); togglePinned(keyOf(it)); }}
					>📌</button>
				{/if}
				{#if data.user}
					{#if it.assignees.length === 0 && it.state === "open" && it.bucket !== "进行中"}
						<button
							type="button"
							disabled={quickBusy}
							class="grid size-7 place-items-center rounded border border-acc/40 bg-panel text-[11px] text-acc hover:bg-acc/15 disabled:opacity-50"
							title="认领（指派给我 + 进行中）"
								onclick={(e) => { e.stopPropagation(); void quickOp(it, { claim: true }, "认领"); }}
						>👤</button>
					{/if}
					{#if it.state === "open" && nextColOf(it)}
						<button
							type="button"
							disabled={quickBusy}
							class="grid size-7 place-items-center rounded border border-line2 bg-panel text-[11px] text-txt2 hover:border-acc/40 hover:text-acc disabled:opacity-50"
							title="推进到「{nextColOf(it)}」列"
								onclick={(e) => { e.stopPropagation(); void quickOp(it, { bucket: nextColOf(it) as string }, "推进"); }}
						>→</button>
					{/if}
				{/if}
			</div>
		{/if}
			<div class="issue-title flex items-start gap-1.5 {it.comments ? 'pr-10' : ''}">
				{#if colPinnable(colName) && pinnedSet.has(keyOf(it))}<span class="shrink-0 text-[10px]" title="已固定在「{colName}」列顶部">📌</span>{/if}
				{#if display.showNumber}<span class="font-mono text-[11px] text-mut2">#{it.n}</span>{/if}
				<span class="line-clamp-3 text-[12px] leading-snug text-txt">{@html renderTitle(it.title, searchText)}</span>
		</div>
		{#if display.showLabels}
					<div class="mt-2 flex flex-wrap items-center gap-1 pr-14">
				<BucketBadge bucket={it.bucket} />
				{#if isOrphan}
					<span
						class="rounded-full border border-dashed border-amber-400/40 bg-amber-400/10 px-1 py-0.5 text-[9px] text-amber-300"
						title="状态「{it.bucket}」不在当前看板列，暂归本列；拖到其它列即可改状态"
					>未入列</span>
				{/if}
						{#if data.aggregate && it.repo}<span class="rounded bg-white/5 px-1 py-0.5 font-mono text-[9px] text-mut">{it.repo.split("/")[1] ?? it.repo}</span>{/if}
				{#if display.showAssignee}
							{#each it.assignees as a}<span class="rounded-full px-1 py-0.5 text-[10px] {roleStyle(nameOf(a), a) || 'bg-acc/10 text-acc/90'}" title="@{a}">@{nameOf(a)}</span>{/each}
				{/if}
						{#if showRoleChip(it, nameOf, display.showAssignee)}<span class="rounded border px-1 py-0.5 text-[10px] {roleStyle(it.role) || 'border-line2 bg-panel2 text-txt2'}">{it.role}</span>{/if}
					{#if it.due}<span class="text-fd-xs {it.overdue ? 'font-semibold text-red-300' : 'text-mut2'}">截止 {it.due.slice(5, 10)}{it.overdue ? " · 超期" : ""}</span>{/if}
			</div>
		{/if}
		{#if display.showAgo || data.costs[keyOf(it)]}
			<!-- 更新时间 + Token 角标（右下角）：触屏端快捷按钮常驻右下，角标留出其宽度 -->
				<div class="mt-1.5 flex items-center gap-2 text-[10px] text-mut2">
					{#if display.showAgo}<span class="min-w-0 truncate">{fmtAgo(it.updated)}更新</span>{/if}
				{#if data.costs[keyOf(it)]}
					<span
						class="ml-auto shrink-0 rounded bg-amber-400/10 px-1 py-0 font-mono text-[9px] text-amber-300/90 [@media(hover:none)]:mr-16 group-hover:[@media(hover:hover)]:mr-16"
						title="近 30 天 AI 会话归集 Token（按单均摊，随日报刷新）"
					>⚡ {fmtCost(data.costs[keyOf(it)].total)}</span>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<!-- 手机端：列 tab（sticky：拖动卡片时 tab 始终可达，作为跨列落点） -->
{#if device.mobile}
		<div class="sticky top-12 z-20 -mx-1 mb-2 flex gap-1 overflow-x-auto bg-bg/90 px-1 pb-1.5 backdrop-blur">
		{#each columns as col (col.name)}
			<button
				type="button"
				data-col={col.name}
				class="shrink-0 rounded-full border px-3 py-1.5 text-[12px] transition-colors {mobileCol === col.name || touchDrag && touchDrag.overCol === col.name
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel text-txt2'}"
				onclick={() => mobileCol = col.name}
			>
				{col.name}
					<span class="ml-1 font-mono text-[10px] {mobileCol === col.name ? 'text-acc/80' : 'text-mut2'}">{col.cards.length}</span>
			</button>
		{/each}
	</div>
{/if}

	<div class="relative {device.mobile ? '' : 'overflow-x-auto'} rounded-2xl border border-line bg-panel p-2 sm:p-3" bind:this={boardEl}>
	<!-- PC 端限定高度：列头固定、卡片在列内滚动，整页不再被「已完成」拉到 5000px+；
		     --ui-vh 是缩放补偿后的视口高（root zoom 下 100vh 会偏大）。不够高的窗口回退整页滚动 -->

	<div
		class={device.mobile
			? ''
			: 'flex gap-0 pb-1 md:h-[calc(var(--ui-vh,100vh)-16rem)] md:min-h-[30rem]'}
	>
		{#each columns as col (col.name)}
			{@const collapsed = collapsedSet.has(col.name)}
			{@const hiddenOnMobile = device.mobile && mobileCol !== col.name}
			<div
				data-col={col.name}
				class="flex min-w-[230px] flex-1 flex-col border-r border-line/50 px-2 last:border-r-0 md:min-h-0 {dragOverCol === col.name || touchDrag && touchDrag.overCol === col.name ? 'bg-acc/5' : ''} {hiddenOnMobile ? 'hidden' : ''}"
				role="region"
				aria-label="看板列 {col.name}"
					ondragover={(e) => { e.preventDefault(); dragOverCol = col.name; }}
					ondragleave={() => { if (dragOverCol === col.name) dragOverCol = ""; }}
					ondrop={(e) => { e.preventDefault(); void onDrop(col.name); }}
			>
				<!-- 列头（吸顶）：只有卡片列表滚动，列头与计数始终可见 -->
					<div class="flex shrink-0 items-center gap-2 px-2 py-2.5">
					<button
						type="button"
						class="grid size-6 place-items-center rounded text-[11px] text-mut2 transition-colors hover:bg-white/5 hover:text-txt {device.mobile ? 'hidden' : ''}"
							title={collapsed ? `展开「${col.name}」列（${col.cards.length} 张）` : "折叠此列（列宽不变，仅收起卡片）"}
						onclick={() => toggleColCollapsed(col.name)}
					>{collapsed ? "▸" : "▾"}</button>
					<span class="text-[13px] font-semibold text-txt">{col.name}</span>
						<span class="rounded-full bg-panel2 px-1.5 text-[11px] text-mut">{col.cards.length}</span>
					{#if col.done}
							<span class="rounded border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300">完成列</span>
					{/if}
					{#if !collapsed && col.cards.some((c) => c.overdue)}
							<span class="rounded bg-red-400/20 px-1.5 py-0.5 text-[10px] text-red-300">{col.cards.filter((c) => c.overdue).length} 超期</span>
					{/if}
					{#if !collapsed && col.cards.some((c) => c.stale)}
							<span class="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-300">{col.cards.filter((c) => c.stale).length} 停滞</span>
					{/if}
				</div>
				{#if collapsed}
					<!-- 折叠占位框与「拖动工单到这里」同尺寸：外层补一层 px-1 与空列卡片区内边距一致 -->
					<div class="px-1 pb-2">
						<button
							type="button"
							class="w-full rounded-lg border border-dashed border-line2 px-3 py-6 text-center text-[11px] text-mut2 transition-colors hover:border-acc/40 hover:text-mut"
							onclick={() => toggleColCollapsed(col.name)}
						>已折叠 {col.cards.length} 张 · 点击展开</button>
					</div>
				{:else}
					<!-- pt-1.5：卡片整体下移一点，给高亮描边/连线端点留出与列头的间距 -->
						<div class="min-h-[140px] flex-1 space-y-2 overflow-y-auto px-1 pt-1.5 pb-2 md:min-h-0">
						{#each col.cards as it (keyOf(it))}
							{@render card(it, col.name)}
						{:else}
								<div class="rounded-lg border border-dashed border-line2 px-3 py-6 text-center text-[11px] text-mut2">拖动工单到这里</div>
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	</div>

	<RelationOverlay
		bind:this={rel}
		container={boardEl}
		issues={data.issues}
		keyOf={keyOf}
		onOpen={(v) => openIssue = { n: v.n, repo: v.repo }}
	/>
</div>

<!-- 触摸拖动浮影 -->
{#if touchDrag}
	<div
		class="pointer-events-none fixed z-[70] w-[260px] max-w-[80vw] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-acc/60 bg-panel2 px-3 py-2 text-[12px] text-txt shadow-2xl"
		style="left: {touchDrag.x}px; top: {touchDrag.y}px;"
	>
		<span class="line-clamp-2">{touchDrag.title}</span>
		<span class="mt-1 block text-[10px] text-acc">→ {touchDrag.overCol}</span>
	</div>
{/if}

{#if showNew}
	<NewIssueModal
		project={projectId}
		projects={data.aggregate ? data.projects : undefined}
		projectLabel={projectLabel}
		labels={data.labels}
		members={data.members}
		onClose={() => showNew = false}
		onCreated={(n, repo) => openIssue = { n, repo }}
	/>
{/if}

{#if toast}
		<div class="fixed bottom-4 right-4 z-[60] max-w-md rounded-lg border border-red-400/40 bg-red-400/15 px-4 py-2.5 text-[13px] text-red-200 shadow-xl backdrop-blur">{toast}</div>
{/if}

{#if openIssue !== null}
	<!-- 速8：抽屉首次打开才加载 -->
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
