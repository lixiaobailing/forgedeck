<script lang="ts">
	// ── 阶段图（/roadmap）：什么时候做到什么 ─────────────────────────
	// 时间轴：每项目一行，阶段按「起点 + 带宽 × 速度」推算（规划文档 §9）：
	//   浅带 = 计划带宽（×1 上限）；延长带 = 复核线（×1.5）；小刻度 = ×2；
	//   实色 = 已经过去的日历时间；菱形 = 里程碑对照日 / 决策点 / 外部节点；竖线 = 今天。
	// 阶段卡：点阶段段展开——出口标准勾选、决策点、工单完成数、阶段成本、带宽与复核线。
	// 日历：月视图——阶段条、里程碑对照日、工单截止日、外部节点、每日投入小柱。
	// 门户侧配置（起点/带宽/出口标准/决策点/外部节点/速度系数）存 portal.db，管理员可编辑。
	import { refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import { addDaysIso, isoDateMs, todayIso as todayIsoDate } from "#lib/dates.ts";
	import { fmtCompact as fmtTok } from "#lib/format.ts";
	import { splitStageTitle as splitTitle, stageSeq as seqOf } from "#lib/constants.ts";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	const projectId = $derived(page.url.searchParams.get("project") ?? "all");
	const isAdmin = $derived(!!page.data.user?.isAdmin);

	// ── 仓库配色（同看板的按名稳定取色）──
	const REPO_COLORS = ["#8ab4ff", "#34d399", "#a78bfa", "#fbbf24", "#fb7185"];
	function repoColor(repo: string): string {
		let h = 0;
		for (let i = 0; i < repo.length; i++) h = (h * 31 + repo.charCodeAt(i)) | 0;
		return REPO_COLORS[Math.abs(h) % REPO_COLORS.length];
	}
	const repoShort = (r: string) => r.split("/")[1] ?? r;

	interface Cfg {
		repo: string;
		milestone_id: number;
		start_date: string;
		weeks: number;
		exit: Array<{ t: string; done?: boolean }>;
		decisions: Array<{ t: string; due?: string }>;
		checkpoints: Array<{ t: string }>;
	}
	interface Ms {
		repo: string;
		id: number;
		title: string;
		state: string;
		due: string;
		open: number;
		closed: number;
	}
	interface Stage extends Ms {
		badge: string;
		rest: string;
		cfg: Cfg | null;
		weeks: number;
		start: string;
		endX1: string;
		endSpeed: string;
		endX15: string;
		endX2: string;
		/** 关键路径：该仓最早一个未收口且还有未完成工单的阶段 */
		critical?: boolean;
	}

	// 阶段序号 / 标题拆分收口到 $lib/constants（与项目总览同源）
	// 日期一律按纯日历日运算（$lib/dates）。此前用本地零点构造再 toISOString()，东八区下
	// 每算一次少一天：阶段链越往后偏得越多、月历格子整体错一格、0~8 点「今天」是昨天。
	const addDays = addDaysIso;
	const todayIso = todayIsoDate();

	// ── 阶段链推算：起点（配置 > 前段推算出口 > 对照日回推）+ 带宽 × 速度 ──
	const speedOf = (repo: string) => data.speed[repo] ?? 1.5;
	const cfgOf = (repo: string, id: number): Cfg | null => data.cfgs.find((c) => c.repo === repo && c.milestone_id === id) ?? null;
	const chains = $derived.by(() => {
		const out: Array<{ repo: string; stages: Stage[] }> = [];
		for (const repo of data.repos) {
			const list: Stage[] = [];
			let cursor = "";
			for (const m of data.milestones.filter((x) => x.repo === repo).sort((a, b) => seqOf(a.title) - seqOf(b.title) || a.due.localeCompare(b.due))) {
				const cfg = cfgOf(repo, m.id);
				const weeks = cfg?.weeks ?? 0;
				let start = cfg?.start_date || cursor;
				if (!start && m.due && weeks > 0) start = addDays(m.due, -weeks * 7); // 对照日回推
				const sp = speedOf(repo);
				const endX1 = start && weeks > 0 ? addDays(start, weeks * 7) : "";
				const endSpeed = start && weeks > 0 ? addDays(start, Math.round(weeks * 7 * sp)) : "";
				const endX15 = start && weeks > 0 ? addDays(start, Math.round(weeks * 7 * 1.5)) : "";
				const endX2 = start && weeks > 0 ? addDays(start, weeks * 14) : "";
				if (endSpeed) cursor = endSpeed;
				const { badge, rest } = splitTitle(m.title);
			list.push({ ...m, badge, rest, cfg, weeks, start, endX1, endSpeed, endX15, endX2 });
		}
		// 关键路径：该仓最早一个未收口且还有未完成工单的阶段——它收口前，本仓后面所有段都动不了
		for (const s of list) s.critical = false;
		const blocker = list.find((s) => s.state !== "closed" && s.open > 0);
		if (blocker) blocker.critical = true;
		out.push({ repo, stages: list });
		}
		return out;
	});

	// ── 全局日期轴 ──
	const axis = $derived.by(() => {
		let min = "";
		let max = "";
		const see = (d: string) => {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
			if (!min || d < min) min = d;
			if (!max || d > max) max = d;
		};
		for (const g of chains) {
			for (const s of g.stages) {
				see(s.start);
				see(s.endX2 || s.endX15 || s.endSpeed);
				if (s.due) see(s.due);
			}
		}
		for (const n of data.nodes) see(n.date);
		see(todayIso);
		if (!min || min > todayIso) min = todayIso;
		if (!max || max < todayIso) max = todayIso;
		return { min: addDays(min, -14), max: addDays(max, 30) };
	});
	const axisMinT = $derived(isoDateMs(axis.min));
	const axisSpan = $derived(Math.max(1, isoDateMs(axis.max) - axisMinT));
	const pctOf = (iso: string) => {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
		return Math.min(100, Math.max(0, ((isoDateMs(iso) - axisMinT) / axisSpan) * 100));
	};

	// ── 阶段成本：阶段下工单的归集 Token 合计 ──
	const stageCost = (repo: string, id: number) => {
		let sum = 0;
		for (const it of data.issues) {
			if (it.repo === repo && it.milestone === id) sum += data.costs[it.repo + "#" + it.n] ?? 0;
		}
		return sum;
	};
	// 图上工单的归集 Token 合计（data.costs 是 Token 数——此前当成分钟格式化成了「执行墙钟」）
	const costSum = $derived.by(() => {
		let sum = 0;
		for (const it of data.issues) sum += data.costs[it.repo + "#" + it.n] ?? 0;
		return sum;
	});

	// ── 周视图（规划分期 E）：七列本周排期；工单拖到别的天改截止（触屏：先点工单、再点目标天）──
	let calView = $state<"month" | "week">("month");
	let weekOffset = $state(0);
	let dragIssue = $state<{ n: number; repo: string; due: string } | null>(null);
	let weekTip = $state("");
	const weekDays = $derived.by(() => {
		const base = addDaysIso(todayIso, weekOffset * 7);
		const dow = (new Date(base + "T00:00:00Z").getUTCDay() + 6) % 7; // 周一 = 0
		const monday = addDaysIso(base, -dow);
		return Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
	});
	const weekLabel = $derived(weekDays[0].slice(5).replace("-", "/") + " ~ " + weekDays[6].slice(5).replace("-", "/"));
	async function moveDue(n: number, repo: string, iso: string) {
		const src = dragIssue;
		dragIssue = null;
		if (!src || src.n !== n || src.due === iso) return;
		weekTip = "改期中…";
		try {
			const r = await fetch(`/api/issues/${n}?repo=${encodeURIComponent(repo)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ due: iso })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "改期失败");
			weekTip = `${repo.split("/")[1]}#${n} 改到 ${iso.slice(5)}`;
			setTimeout(() => (weekTip = ""), 2500);
			await refreshAll();
		} catch (e) {
			weekTip = String(e).slice(0, 80);
			setTimeout(() => (weekTip = ""), 4000);
		}
	}

	// ── 展开的阶段卡 ──
	let expanded = $state("");
	// 编辑缓冲（repo#id → 局部修改；保存成功后 refreshAll 重拉）。
	// 注意：bufOf 只允许在事件回调里调用（写 $state）；模板渲染期一律走只读的 exitOf / fieldOf，
	// 否则 Svelte 5 会抛 state_unsafe_mutation（实测）。
	let editBuf = $state<Record<string, { startDate?: string; weeks?: string; exit?: Array<{ t: string; done?: boolean }> }>>({});
	let saveBusy = $state("");
	let savedTip = $state("");
	function bufOf(s: Stage) {
		const key = s.repo + "#" + s.id;
		if (!editBuf[key]) editBuf[key] = {};
		return editBuf[key];
	}
	function exitOf(s: Stage): Array<{ t: string; done?: boolean }> {
		return editBuf[s.repo + "#" + s.id]?.exit ?? s.cfg?.exit ?? [];
	}
	function fieldOf(s: Stage, f: "startDate" | "weeks"): string {
		const v = editBuf[s.repo + "#" + s.id]?.[f];
		return v != null ? String(v) : f === "startDate" ? (s.cfg?.start_date ?? "") : s.cfg?.weeks != null && s.cfg.weeks > 0 ? String(s.cfg.weeks) : "";
	}
	async function saveStage(s: Stage) {
		const key = s.repo + "#" + s.id;
		const buf = editBuf[key] ?? {};
		saveBusy = key;
		savedTip = "";
		try {
			const r = await fetch("/api/stages", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					repo: s.repo,
					milestoneId: s.id,
					startDate: buf.startDate ?? s.cfg?.start_date ?? "",
					weeks: buf.weeks != null ? Number(buf.weeks) : s.cfg?.weeks ?? 0,
					exit: buf.exit ?? s.cfg?.exit ?? []
				})
			});
			const d = await r.json();
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			await refreshAll();
			savedTip = "已保存";
			setTimeout(() => (savedTip = ""), 2500);
		} catch (e) {
			savedTip = String(e).slice(0, 80);
		} finally {
			saveBusy = "";
		}
	}
	async function saveSpeed(repo: string, v: string) {
		const sp = Number(v);
		if (!Number.isFinite(sp) || sp <= 0) return;
		await fetch("/api/stages", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ repo, speed: sp })
		});
		await refreshAll();
	}

	// ── 外部节点倒计时 ──
	const daysTo = (iso: string) => Math.round((isoDateMs(iso) - isoDateMs(todayIso)) / 86400000);
	const nodeCountdown = (d: string) => {
		const n = daysTo(d);
		if (n < 0) return "已过";
		if (n === 0) return "就是今天";
		if (n < 30) return n + " 天";
		if (n < 365) return Math.round(n / 30) + " 个月";
		return (n / 365).toFixed(1) + " 年";
	};

	// ── 月历 ──
	const MONTHS = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
	const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
	const now0 = new Date();
	let calY = $state(now0.getFullYear());
	let calM = $state(now0.getMonth()); // 0-11
	const calCells = $derived.by(() => {
		// 格子日期用 UTC 构造：本地构造再 toISOString() 会整体早一天（日号、今天环、截止日全部错位）
		const first = new Date(Date.UTC(calY, calM, 1));
		const shift = (first.getUTCDay() + 6) % 7; // 周一为第一列
		const cells: Array<{ iso: string; inMonth: boolean }> = [];
		for (let i = 0; i < 42; i++) {
			const d = new Date(Date.UTC(calY, calM, 1 - shift + i));
			cells.push({ iso: d.toISOString().slice(0, 10), inMonth: d.getUTCMonth() === calM });
		}
		return cells;
	});
	const monthMaxCost = $derived.by(() => {
		let max = 0;
		for (const c of calCells) max = Math.max(max, data.dayTotals[c.iso] ?? 0);
		return max || 1;
	});
	/** 该日期被哪些阶段段覆盖（实色推算段） */
	const coverAt = (iso: string) => {
		const out: Array<{ repo: string; color: string; rest: string }> = [];
		for (const g of chains) {
			for (const s of g.stages) {
				if (s.start && s.endSpeed && s.start <= iso && iso <= s.endSpeed) {
					out.push({ repo: g.repo, color: repoColor(g.repo), rest: s.rest });
				}
			}
		}
		return out;
	};
	const issueDuesAt = (iso: string) => data.issues.filter((it) => it.state === "open" && it.due === iso);
	const nodesAt = (iso: string) => data.nodes.filter((n) => n.date === iso);
	const msDueAt = (iso: string) => data.milestones.filter((m) => m.due === iso);

	// 摘要：最近的外部节点
	const nextNode = $derived(data.nodes.filter((n) => n.date >= todayIso).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null);
	const totalOpen = $derived(data.milestones.reduce((acc, m) => acc + m.open, 0));
	const totalClosed = $derived(data.milestones.reduce((acc, m) => acc + m.closed, 0));
</script>

<svelte:head>
	<title>ForgeDeck · 阶段图{data.aggregate ? "" : " · " + data.project.name}</title>
</svelte:head>

<div class="mb-3 flex flex-wrap items-center gap-3">
	<h2 class="text-[15px] font-semibold">阶段图{data.aggregate ? " · 全部项目" : " · " + data.project.name}</h2>
	<span class="text-xs text-mut">{totalOpen + totalClosed} 张工单挂在阶段上 · 推算系数见各行 · 更新于 {data.updated}</span>
	{#if nextNode}
		<span
			class="rounded-full border px-2.5 py-0.5 text-[11px] {daysTo(nextNode.date) < 30
				? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
				: 'border-line2 bg-panel2 text-mut'}"
			title={nextNode.note}
		>⏳ {nextNode.name} · {nextNode.date}（{nodeCountdown(nextNode.date)}）</span>
	{/if}
	{#if data.aggregate && data.projects.length > 1}
		<div class="ml-auto flex items-center gap-1 text-[11px]">
			{#each data.projects as p (p.id)}
				<a
					href={p.id === "all" ? "/roadmap" : "/roadmap?project=" + encodeURIComponent(p.id)}
					class="rounded-full border px-2.5 py-0.5 transition-colors {projectId === p.id
						? 'border-acc/40 bg-acc/15 text-acc'
						: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				>{p.id === "all" ? "全部" : p.name}</a>
			{/each}
		</div>
	{/if}
</div>

{#each chains as g (g.repo)}
	{@const color = repoColor(g.repo)}
	{@const sp = speedOf(g.repo)}
	<section class="mb-5 rounded-xl border border-line bg-panel p-4">
		<div class="mb-3 flex flex-wrap items-baseline gap-2">
			<span class="size-2.5 rounded-full" style={`background:${color}`}></span>
			<h3 class="text-[14px] font-semibold text-txt">{repoShort(g.repo)}</h3>
			<span class="text-[11px] text-mut2">
				{g.stages.length} 个阶段 · 推算系数 ×{sp}{isAdmin ? "（实际用时 ÷ 计划带宽，最近阶段出口后更新）" : ""}
			</span>
			{#if isAdmin}
				<span class="flex items-center gap-1 text-[11px] text-mut2">
					调整
					<input
						type="number"
						min="0.2"
						max="4"
						step="0.05"
						value={sp}
						class="w-14 rounded border border-line bg-panel2 px-1.5 py-0.5 text-right font-mono text-[11px] text-txt outline-none focus:border-acc/40"
						onchange={(e) => void saveSpeed(g.repo, (e.currentTarget as HTMLInputElement).value)}
						title="速度系数 = 实际用时 ÷ 计划带宽；阶段出口时用最近值更新（规划 §9.2）"
					/>
				</span>
			{/if}
			<!-- 日期轴刻度（首尾） -->
			<span class="ml-auto font-mono text-[10px] text-mut2">{axis.min} → {axis.max}</span>
		</div>

		<!-- 时间轴 -->
		<div class="relative space-y-1.5">
			<!-- 今天竖线（贯穿本组） -->
			{#if pctOf(todayIso) != null}
				<div class="pointer-events-none absolute bottom-0 top-0 z-10 w-px bg-red-400/60" style={`left:${pctOf(todayIso)}%`}>
					<span class="absolute -top-0.5 left-1 rounded bg-red-400/15 px-0.5 text-[9px] leading-3 text-red-300">今天</span>
				</div>
			{/if}
			{#each g.stages as s (s.repo + "#" + s.id)}
				{@const key = s.repo + "#" + s.id}
				{@const closedState = s.state === "closed"}
				{@const x1 = pctOf(s.start)}
				{@const x1e = pctOf(s.endX1)}
				{@const xSp = pctOf(s.endSpeed)}
				{@const x15 = pctOf(s.endX15)}
				{@const x2 = pctOf(s.endX2)}
				{@const xDue = pctOf(s.due)}
				{@const total = s.open + s.closed}
				{@const donePct = total ? Math.round((s.closed / total) * 100) : 0}
				<div class="relative flex items-center gap-2 py-0.5">
					<!-- 阶段名（固定宽） -->
					<button
						type="button"
						class="flex w-44 shrink-0 items-center gap-1.5 text-left"
						onclick={() => (expanded = expanded === key ? "" : key)}
						title="点开阶段卡（出口标准 / 决策点 / 成本）"
					>
						{#if s.badge}
							<span class="grid size-5 shrink-0 place-items-center rounded text-[10px] font-semibold {closedState
								? 'bg-emerald-400/15 text-emerald-300'
								: s.start && todayIso <= s.endSpeed
								? 'bg-acc/20 text-acc'
								: 'bg-white/5 text-txt2'}">{s.badge}</span>
						{/if}
						<span class="min-w-0 flex-1 truncate text-[12px] {closedState ? 'text-mut' : 'text-txt'}">{s.rest}</span>
						{#if s.critical}
							<span class="shrink-0 rounded bg-red-400/15 px-1 py-0.5 text-[9px] text-red-300" title="关键路径：它收口前，本仓后面所有阶段都动不了">关键路径</span>
						{/if}
						<span class="shrink-0 font-mono text-[10px] text-mut2">{s.closed}/{total}</span>
					</button>
					<!-- 段带区 -->
					<div class="relative h-6 min-w-0 flex-1">
						{#if x1 != null && x1e != null}
							<!-- ×1 计划带宽（浅）+ 复核线延长（更浅） -->
							<div class="absolute top-2 h-3 rounded-sm bg-white/5" style={`left:${x1}%;width:${Math.max(0.3, x1e - x1)}%`}></div>
							{#if x15 != null && x15 > x1e}
								<div class="absolute top-2 h-3 rounded-sm bg-white/[0.03]" style={`left:${x1e}%;width:${x15 - x1e}%`}></div>
							{/if}
							<!-- 实色：已经过去的日历时间（到推算出口或今天，取小） -->
							{@const solidEnd = Math.min(xSp ?? x1e, pctOf(todayIso) ?? 0)}
							{#if solidEnd > x1}
								<div
									class="absolute top-2 h-3 rounded-sm {closedState ? 'bg-emerald-400/60' : ''}"
									style={`left:${x1}%;width:${solidEnd - x1}%;${closedState ? "" : `background:${color}b3`}`}
								></div>
								<!-- 完成刻度（实色条内的完成度，暗色叠层） -->
								{#if donePct > 0}
									<div class="absolute top-2 h-3 rounded-sm" style={`left:${x1}%;width:${((solidEnd - x1) * donePct) / 100}%;background:repeating-linear-gradient(45deg,transparent 0 3px,rgba(0,0,0,.35) 3px 5px)`}></div>
								{/if}
							{/if}
							<!-- 预算线 / 复核线 / ×2 刻度 -->
							{#if x1e != null}<div class="absolute top-1 h-5 w-px bg-white/20" style={`left:${x1e}%`} title="预算线（计划上沿）"></div>{/if}
							{#if x15 != null}<div class="absolute top-1 h-5 w-px bg-amber-400/60" style={`left:${x15}%`} title="复核线（带宽 ×1.5）：到线必须砍可选项 / 缩范围 / 接受后移"></div>{/if}
							{#if x2 != null}<div class="absolute top-2.5 size-1.5 rounded-full bg-white/25" style={`left:${x2}%`} title="×2 档"></div>{/if}
							<!-- 对照日菱形 -->
							{#if xDue != null}
								<div
									class="absolute top-1.5 size-2.5 rotate-45 {s.due < todayIso && !closedState ? 'bg-amber-400' : 'bg-white/40'}"
									style={`left:${xDue}%`}
									title="对照日 {s.due}：该对照一次出口标准"
								></div>
							{/if}
							<!-- 决策点菱形 -->
							{#each s.cfg?.decisions ?? [] as d, di (di)}
								{@const xp = pctOf(d.due || s.start)}
								{#if xp != null}
									<div
										class="absolute top-3.5 size-2 rotate-45 {d.due ? 'bg-violet-400/80' : 'bg-violet-400/40 border border-dashed border-violet-300/60'}"
										style={`left:${xp}%`}
										title="决策点：{d.t}{d.due ? "（最晚 " + d.due + "）" : "（未定期限）"}"
									></div>
								{/if}
							{/each}
						{:else}
							<!-- 没带宽/起点：提示补配置 -->
							<div class="absolute top-2 h-3 rounded-sm border border-dashed border-line2 px-1 text-[9px] leading-3 text-mut2" style={`left:${pctOf(todayIso) ?? 50}%`}>
								未推算（{!s.cfg?.weeks ? "缺带宽" : "缺起点"}，点阶段名补）
							</div>
						{/if}
					</div>
				</div>

				<!-- 阶段卡（展开） -->
				{#if expanded === key}
					<div class="mb-2 ml-14 rounded-lg border border-line bg-panel2/40 p-3 text-[12px]">
						<div class="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
							<div><span class="text-mut2">工单</span> <span class="font-mono">{s.closed} / {total} 张</span></div>
							<div><span class="text-mut2">阶段成本</span> <span class="font-mono">{stageCost(s.repo, s.id) ? fmtTok(stageCost(s.repo, s.id)) + " Token" : "—"}</span></div>
							<div><span class="text-mut2">起点</span> <span class="font-mono">{s.start || "未定"}</span></div>
							<div><span class="text-mut2">计划带宽</span> <span class="font-mono">{s.weeks ? s.weeks + " 周（×1.5 复核线 " + (s.endX15 || "—") + "）" : "未填"}</span></div>
							{#if s.start}
								<div><span class="text-mut2">已用</span> <span class="font-mono">{Math.max(0, Math.round(((Date.parse(todayIso) - Date.parse(s.start)) / 86400000 / 7) * 10) / 10)} 周</span></div>
							{/if}
							{#if s.cfg?.start_date}
								<div><span class="text-mut2">阶段成本耗时</span> <span class="font-mono">—</span></div>
							{/if}
						</div>
						{#if s.cfg?.checkpoints?.length}
							<div class="mt-1.5 text-mut2">检查点：{s.cfg.checkpoints.map((c) => c.t).join(" · ")}</div>
						{/if}
						{#if s.cfg?.decisions?.length}
							<div class="mt-1.5">
								<span class="text-mut2">决策点：</span>
								{#each s.cfg.decisions as d, di (di)}
									<span class="mr-2 {d.due ? "text-txt2" : "text-amber-300"}" title={d.due ? "最晚 " + d.due : "还没定期限"}>
						🔶 {d.t}{d.due ? "（" + d.due + "）" : ""}
									</span>
								{/each}
							</div>
						{/if}
						{#if s.cfg?.exit?.length}
							<div class="mt-2 border-t border-line/40 pt-2">
								<div class="mb-1 flex items-center gap-2">
									<span class="text-mut2">出口标准（{s.cfg.exit.filter((e) => e.done).length}/{s.cfg.exit.length}）</span>
									{#if isAdmin}<span class="text-[10px] text-mut2">出口标准是否通过只由你判定（规划 §10）</span>{/if}
								</div>
								{#each exitOf(s) as e, ei (ei)}
									<label class="flex items-start gap-1.5 py-0.5 {e.done ? "text-mut line-through" : "text-txt2"}">
										<input
											type="checkbox"
											class="mt-0.5 accent-[var(--color-acc)]"
											checked={e.done}
											disabled={!isAdmin}
											onchange={() => {
												const b = bufOf(s);
												const list = (b.exit ?? s.cfg!.exit.map((x) => ({ ...x })));
												list[ei] = { ...list[ei], done: !list[ei].done };
												b.exit = list;
											}}
										/>
										<span>{e.t}</span>
									</label>
								{/each}
							</div>
						{:else}
							<div class="mt-2 text-mut2">出口标准还没录入（把 05_02 的清单贴进来，逐条勾）</div>
						{/if}
						{#if isAdmin}
							<div class="mt-2 flex flex-wrap items-center gap-2 border-t border-line/40 pt-2 text-[11px]">
								<label class="flex items-center gap-1 text-mut2">
									起点
									<input
										type="date"
										value={fieldOf(s, "startDate")}
										class="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-txt outline-none"
										onchange={(e) => (bufOf(s).startDate = (e.currentTarget as HTMLInputElement).value)}
									/>
								</label>
								<label class="flex items-center gap-1 text-mut2">
									带宽（周）
									<input
										type="number"
										min="0.5"
										max="52"
										step="0.5"
										value={fieldOf(s, "weeks")}
										class="w-16 rounded border border-line bg-panel px-1.5 py-0.5 text-right font-mono text-[11px] text-txt outline-none"
										onchange={(e) => (bufOf(s).weeks = (e.currentTarget as HTMLInputElement).value)}
									/>
								</label>
								<button
									type="button"
									disabled={saveBusy === key}
									class="rounded border border-acc/40 bg-acc/10 px-2 py-0.5 text-acc disabled:opacity-50"
									onclick={() => void saveStage(s)}
								>{saveBusy === key ? "保存中…" : "保存阶段配置"}</button>
								{#if savedTip}<span class="text-mut2">{savedTip}</span>{/if}
							</div>
						{/if}
					</div>
				{/if}
			{/each}

			<!-- 外部节点行 -->
			{#if data.nodes.some((n) => !n.repo || n.repo === g.repo)}
				<div class="relative flex items-center gap-2 py-0.5">
					<span class="w-44 shrink-0 text-[11px] text-mut2">⏳ 外部节点</span>
					<div class="relative h-5 min-w-0 flex-1">
						{#each data.nodes.filter((n) => !n.repo || n.repo === g.repo) as n (n.id)}
							{@const xp = pctOf(n.date)}
							{#if xp != null}
								<div class="absolute top-1 flex -translate-x-1/2 items-center gap-1" style={`left:${xp}%`}>
									<span class="text-[11px] {daysTo(n.date) < 30 ? "text-amber-300" : "text-mut"}" title="{n.name} · {n.date}
{n.note}">⏳</span>
									<span class="whitespace-nowrap font-mono text-[9px] {daysTo(n.date) < 30 ? "text-amber-300" : "text-mut2"}">{n.date.slice(5)}（{nodeCountdown(n.date)}）</span>
								</div>
							{/if}
						{/each}
					</div>
				</div>
			{/if}
		</div>
		{#if isAdmin}
			<p class="mt-2 text-[10px] text-mut2">图例：浅带 = 计划带宽（×1）· 延长带 = 复核线（×1.5，到线必须做选择）· 圆点 = ×2 · 实色 = 已过去的日历时间（斜纹 = 完成度）· 菱形 = 对照日 / 决策点 · 红竖线 = 今天 · 「关键路径」红标 = 该仓卡进度的当前段（收口前后面都动不了）。起点、带宽、出口标准在阶段卡里维护（存门户，不依赖 Gitea）。</p>
		{/if}
	</section>
{/each}

<!-- 月历 -->
<section class="rounded-xl border border-line bg-panel p-4">
	<div class="mb-3 flex flex-wrap items-center gap-2">
		<h3 class="text-[14px] font-semibold text-txt">
			日历 · {calView === "month" ? `${calY} 年 ${MONTHS[calM]}` : weekLabel}
		</h3>
		<div class="flex items-center gap-1 text-xs">
			<button
				type="button"
				class="rounded px-1.5 py-0.5 {calView === 'month' ? 'bg-acc/15 text-acc' : 'border border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				onclick={() => (calView = "month")}
			>月</button>
			<button
				type="button"
				class="rounded px-1.5 py-0.5 {calView === 'week' ? 'bg-acc/15 text-acc' : 'border border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				onclick={() => (calView = "week")}
				title="周视图里可以拖动工单改截止日"
			>周</button>
			{#if calView === "month"}
				<button
					type="button"
					aria-label="上一月"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => { calM -= 1; if (calM < 0) { calM = 11; calY -= 1; } }}
				>‹</button>
				<button
					type="button"
					aria-label="回到本月"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => { calY = now0.getFullYear(); calM = now0.getMonth(); }}
				>今天</button>
				<button
					type="button"
					aria-label="下一月"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => { calM += 1; if (calM > 11) { calM = 0; calY += 1; } }}
				>›</button>
			{:else}
				<button
					type="button"
					aria-label="上一周"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => (weekOffset -= 1)}
				>‹</button>
				<button
					type="button"
					aria-label="回到本周"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => (weekOffset = 0)}
				>本周</button>
				<button
					type="button"
					aria-label="下一周"
					class="rounded border border-line2 bg-panel2 px-2 py-0.5 text-txt2 hover:text-txt"
					onclick={() => (weekOffset += 1)}
				>›</button>
				{#if dragIssue}
					<span class="rounded bg-acc/15 px-2 py-0.5 text-acc">已选 #{dragIssue.n}，点目标天改期（再点它取消）</span>
				{/if}
				{#if weekTip}<span class="text-mut2">{weekTip}</span>{/if}
			{/if}
		</div>
		<span class="text-[11px] text-mut2">
			{calView === "month"
				? "阶段条 · 对照日 ◆ · 工单截止 · 外部节点 ⏳ · 底部小柱 = 当日实际投入（全机 Token）"
				: "拖动工单到别的天改截止日（触屏：先点工单、再点目标天；权限与抽屉编辑一致）"}
		</span>
		{#if costSum}
			<span class="ml-auto text-[11px] text-mut2">图上工单合计约 {fmtTok(costSum)} Token</span>
		{/if}
	</div>
	{#if calView === "month"}
	<div class="grid grid-cols-7 border-b border-line text-center text-[11px] text-mut2">
		{#each WEEKDAYS as w (w)}<div class="py-1">{w}</div>{/each}
	</div>
	<div class="grid grid-cols-7">
		{#each calCells as c (c.iso)}
			{@const cover = coverAt(c.iso)}
			{@const dues = issueDuesAt(c.iso)}
			{@const nodes = nodesAt(c.iso)}
			{@const msDue = msDueAt(c.iso)}
			{@const cost = data.dayTotals[c.iso] ?? 0}
			<div
				class="min-h-[86px] border-b border-r border-line/40 p-1 last:border-r-0 {c.inMonth ? "" : "opacity-40"} {c.iso === todayIso ? "bg-acc/5 ring-1 ring-inset ring-acc/30" : ""}"
			>
				<div class="flex items-center justify-between">
					<span class="font-mono text-[10px] {c.iso === todayIso ? "font-semibold text-acc" : "text-mut2"}">{Number(c.iso.slice(8))}</span>
					{#if cost > 0}
						<span class="h-1.5 w-1.5 rounded-full bg-acc/60" title="当日投入 {fmtTok(cost)} Token"></span>
					{/if}
				</div>
				<!-- 阶段覆盖条（同仓多段可能同天覆盖：key 不能用仓库名，用索引——见踩坑 3/19） -->
				{#if cover.length}
					<div class="mt-0.5 space-y-0.5">
						{#each cover.slice(0, 3) as cv, ci (ci)}
							<div class="h-1 rounded-full" style={`background:${cv.color}80`} title="{repoShort(cv.repo)} · {cv.rest}"></div>
						{/each}
						{#if cover.length > 3}<div class="text-[8px] leading-2 text-mut2">+{cover.length - 3}</div>{/if}
					</div>
				{/if}
				<!-- 对照日 / 外部节点 -->
				{#if msDue.length}
					<div class="mt-0.5 flex flex-wrap gap-0.5">
						{#each msDue as m (m.repo + "#" + m.id)}
							<span class="inline-block size-1.5 rotate-45 bg-amber-400" title="对照日：{m.title}"></span>
						{/each}
					</div>
				{/if}
				{#each nodes as n (n.id)}
					<div class="mt-0.5 truncate text-[9px] leading-3 text-amber-300" title="{n.name}
{n.note}">⏳ {n.name.slice(0, 12)}</div>
				{/each}
				<!-- 工单截止 -->
				{#if dues.length}
					<div class="mt-0.5 space-y-0.5">
						{#each dues.slice(0, 3) as it (it.repo + "#" + it.n)}
							<a
								class="block truncate rounded bg-red-400/10 px-1 text-[9px] leading-3.5 text-red-200 hover:bg-red-400/20"
								href={"/issues?issue=" + it.n + "&repo=" + encodeURIComponent(it.repo)}
								title="#{it.n} {it.title}（截止 {it.due}）"
							>{it.repo.split("/")[1]}#{it.n}</a>
						{/each}
						{#if dues.length > 3}<div class="text-[8px] text-mut2">还有 {dues.length - 3} 张</div>{/if}
					</div>
				{/if}
			</div>
		{/each}
	</div>
	{:else}
	<div class="grid grid-cols-7 border-b border-line text-center text-[11px] text-mut2">
		{#each WEEKDAYS as w, wi (w)}
			<div class="py-1">
				{w} <span class="font-mono text-mut2">{Number(weekDays[wi].slice(8))}</span>
			</div>
		{/each}
	</div>
	<div class="grid grid-cols-7">
		{#each weekDays as wd, wi (wd)}
			{@const cover = coverAt(wd)}
			{@const dues = issueDuesAt(wd)}
			{@const nodes = nodesAt(wd)}
			{@const msDue = msDueAt(wd)}
			<div
				class="min-h-[240px] border-b border-r border-line/40 p-1.5 last:border-r-0 {wd === todayIso ? "bg-acc/5 ring-1 ring-inset ring-acc/30" : ""} {dragIssue ? "cursor-pointer hover:bg-panel2/60" : ""}"
				role="button"
				tabindex="-1"
				aria-label="把已选工单改期到 {wd}"
				ondragover={(e) => { if (dragIssue) e.preventDefault(); }}
				ondrop={(e) => { e.preventDefault(); if (dragIssue) void moveDue(dragIssue.n, dragIssue.repo, wd); }}
				onclick={() => { if (dragIssue) void moveDue(dragIssue.n, dragIssue.repo, wd); }}
				onkeydown={(e) => { if (dragIssue && (e.key === "Enter" || e.key === " ")) void moveDue(dragIssue.n, dragIssue.repo, wd); }}
			>
				<div class="flex items-center justify-between">
					<span class="font-mono text-[11px] {wd === todayIso ? "font-semibold text-acc" : "text-txt2"}">{Number(wd.slice(8))}</span>
					{#if msDue.length}
						<span class="flex gap-0.5">
							{#each msDue as m (m.repo + "#" + m.id)}
								<span class="inline-block size-1.5 rotate-45 bg-amber-400" title="对照日：{m.title}"></span>
							{/each}
						</span>
					{/if}
				</div>
				{#if cover.length}
					<div class="mt-1 space-y-0.5">
						{#each cover.slice(0, 4) as cv, ci (ci)}
							<div class="h-1 rounded-full" style={`background:${cv.color}80`} title="{repoShort(cv.repo)} · {cv.rest}"></div>
						{/each}
						{#if cover.length > 4}<div class="text-[8px] leading-2 text-mut2">+{cover.length - 4}</div>{/if}
					</div>
				{/if}
				{#each nodes as n (n.id)}
					<div class="mt-1 truncate text-[9px] leading-3 text-amber-300" title="{n.name}
{n.note}">⏳ {n.name.slice(0, 16)}</div>
				{/each}
				{#if dues.length}
					<div class="mt-1 space-y-1">
						{#each dues as it (it.repo + "#" + it.n)}
							<a
								draggable="true"
								class="block cursor-grab rounded bg-red-400/10 px-1.5 py-1 text-[10px] leading-snug text-red-200 hover:bg-red-400/20 active:cursor-grabbing {dragIssue?.n === it.n && dragIssue.repo === it.repo ? "ring-1 ring-acc" : ""}"
								href={"/issues?issue=" + it.n + "&repo=" + encodeURIComponent(it.repo)}
								title="#{it.n} {it.title}（截止 {it.due}）——拖到别的天改期；点一下选中"
								ondragstart={(e) => {
									dragIssue = { n: it.n, repo: it.repo, due: it.due };
									e.dataTransfer?.setData("text/plain", it.repo + "#" + it.n);
									e.dataTransfer!.effectAllowed = "move";
								}}
								onclick={(e) => {
									// 拖动的 click 抑制不了：选中/取消语义（点选中的那张 = 取消）
									if (dragIssue?.n === it.n && dragIssue.repo === it.repo) {
										e.preventDefault();
										dragIssue = null;
										return;
									}
									if (dragIssue) {
										e.preventDefault();
										void moveDue(dragIssue.n, dragIssue.repo, wd);
										return;
									}
									dragIssue = { n: it.n, repo: it.repo, due: it.due };
								}}
							>
								<span class="font-mono">#{it.n}</span> {it.title.slice(0, 20)}
							</a>
						{/each}
					</div>
				{:else if dragIssue}
					<div class="mt-2 rounded border border-dashed border-acc/40 px-1.5 py-2 text-center text-[9px] text-acc/70">放到这天</div>
				{/if}
			</div>
		{/each}
	</div>
	{/if}
</section>

{#if !data.milestones.length}
	<div class="rounded-xl border border-dashed border-line2 p-8 text-center text-sm text-mut">
		这些项目还没有建阶段（里程碑）。阶段怎么划分见《项目阶段目标与阶段图及日历工单系统-规划》§2。
	</div>
{/if}

{#if !data.user}
	<div class="mt-4 text-center text-[11px] text-mut2">登录后可维护阶段配置（起点 / 带宽 / 出口标准 / 决策点 / 外部节点）。</div>
{/if}
