<script lang="ts">
	// ── 项目总览：只针对当前选中的项目（?project=），从顶栏「总览 / 列表 / 看板」的「总览」进入 ──
	// 数据全部来自本页 load（工单全量 + 本项目动态 + 里程碑），随工单更新脉搏自动刷新。
	// 版面围绕「现在该干什么」排：数字 → 等你处理 / 进行中 / 最近 / 没人接 → 阶段 / 角色 / 动态 / Token。
	import { refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import ShaderBackdrop from "#lib/components/ShaderBackdrop.svelte";
	import type { PageProps } from "./$types";
	import StateIcon from "#lib/components/StateIcon.svelte";
	import NewIssueModal from "#lib/components/NewIssueModal.svelte";
	import { display } from "#lib/stores/prefs.svelte.ts";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { makeNameLookup } from "#lib/members.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { fmtNum } from "#lib/pools.ts";
	import { ALL_BUCKETS, BUCKET_STYLE } from "#lib/buckets.ts";
	import { roleStyle, roleBar } from "#lib/issueChips.ts";
	import { evIcon, evText, type Ev } from "#lib/eventsDisplay.ts";
	import { todayIso } from "#lib/dates.ts";
	import { ROLES, CN_NUM } from "#lib/constants.ts";
	import type { IssueView } from "#lib/server/issueView.ts";

	const CARD = "rounded-xl border border-line bg-panel p-4";
	const BTN =
		"rounded-md border border-line2 bg-panel2 px-3 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt";
	// 状态分布的堆叠条用实色（BUCKET_STYLE 是 10% 透明度的标签底色，画成条看不清）
	const BAR: Record<string, string> = {
		待认领: "bg-violet-400/70",
		进行中: "bg-acc",
		待拍板: "bg-amber-400/80",
		挂起: "bg-white/25",
		升级: "bg-red-400/80",
		其他: "bg-white/25"
	};

	let { data }: PageProps = $props();

	const projectId = $derived(page.url.searchParams.get("project") ?? "all");
	const projectName = $derived(data.aggregate ? "全部项目" : data.project.name);
	const nameOf = $derived(makeNameLookup(data.members));
	const giteaBase = $derived(page.data.urls?.gitea ?? "");
	/** 带当前项目的列表筛选：数字卡、状态 / 角色 chip 点进去就是对应的筛选结果 */
	const listHref = (params: Record<string, string>) => {
		const sp = new URLSearchParams(params);
		if (projectId !== "all") sp.set("project", projectId);
		return `/issues?${sp.toString()}`;
	};
	const boardHref = $derived(projectId === "all" ? "/board" : `/board?project=${encodeURIComponent(projectId)}`);

	const isOpen = (i: IssueView) => i.state !== "closed";
	const isWaiting = (i: IssueView) => i.bucket === "待拍板" || (!!data.me && i.assignees.includes(data.me));

	const open = $derived(data.issues.filter(isOpen));
	const doneN = $derived(data.issues.length - open.length);
	const donePct = $derived(data.issues.length ? Math.round((doneN / data.issues.length) * 100) : 0);

	// 未完成按状态桶（顺序沿用看板列；认不出的桶排最后）
	const buckets = $derived.by(() => {
		const n: Record<string, number> = {};
		for (const i of open) n[i.bucket] = (n[i.bucket] ?? 0) + 1;
		const order = [...ALL_BUCKETS, ...Object.keys(n).filter((b) => !ALL_BUCKETS.includes(b))];
		return order.filter((b) => n[b]).map((b) => ({ b, n: n[b] }));
	});

	// 等你处理排序：有截止日的在前（早的在前），其次「大约多久」小的在前（快活先干），其余按更新时间
	const waiting = $derived(
		open.filter(isWaiting).sort((a, b) => {
			const ad = a.due || "9999-12-31";
			const bd = b.due || "9999-12-31";
			if (ad !== bd) return ad.localeCompare(bd);
			const ae = data.etas?.[a.repo + "#" + a.n] ?? Number.MAX_SAFE_INTEGER;
			const be = data.etas?.[b.repo + "#" + b.n] ?? Number.MAX_SAFE_INTEGER;
			if (ae !== be) return ae - be;
			return b.updated.localeCompare(a.updated);
		})
	);
	const decideN = $derived(waiting.filter((i) => i.bucket === "待拍板").length);
	const mineN = $derived(data.me ? waiting.filter((i) => i.assignees.includes(data.me)).length : 0);
	const unclaimed = $derived(open.filter((i) => i.bucket === "待认领"));
	const unclaimedGroups = $derived(
		[...ROLES, "—"].map((r) => ({ r, list: unclaimed.filter((i) => i.role === r) })).filter((g) => g.list.length)
	);
	const running = $derived(open.filter((i) => i.bucket === "进行中"));
	const runningStale = $derived(running.filter((i) => i.stale).length);
	const overdueN = $derived(open.filter((i) => i.overdue).length);
	const staleN = $derived(open.filter((i) => i.stale).length);
	const problemsN = $derived(open.filter((i) => i.overdue || i.stale).length);
	const recent = $derived([...data.issues].sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 10));

	const roleN = $derived.by(() => {
		const m: Record<string, number> = {};
		for (const i of open) if (i.role !== "—") m[i.role] = (m[i.role] ?? 0) + 1;
		return m;
	});
	const roleMax = $derived(Math.max(1, ...Object.values(roleN)));
	// 角色展示顺序：固定五个在前，其余按出现顺序排在后面
	const roleOrder = $derived(
		[...ROLES, ...Object.keys(roleN).filter((r) => !(ROLES as readonly string[]).includes(r))].filter((r) => roleN[r])
	);

	// 工单 Token（issue_rollup 只读快照）：本项目工单的合计与最贵的几张
	const cost = $derived.by(() => {
		let total = 0;
		let min = 0;
		const top: Array<{ it: IssueView; total: number }> = [];
		for (const it of data.issues) {
			const c = data.costs[it.repo + "#" + it.n];
			if (!c || c.total <= 0) continue;
			total += c.total;
			min += c.exec_min;
			top.push({ it, total: c.total });
		}
		top.sort((a, b) => b.total - a.total);
		return { total, min, top: top.slice(0, 5), n: top.length };
	});
	const fmtDur = (m: number) =>
		m < 60 ? `${Math.round(m)} 分钟` : `${Math.floor(m / 60)} 小时 ${Math.round(m % 60)} 分`;

	// 总看板专用：各项目横向对比（项目表里的「工单总看板」自己不列，它就是本页）
	const perProject = $derived(
		data.aggregate
			? data.projects
					.filter((p) => p.id !== "all")
					.map((p) => {
						const all = data.issues.filter((i) => i.repo === p.repo);
						const op = all.filter(isOpen);
						return {
							p,
							open: op.length,
							running: op.filter((i) => i.bucket === "进行中").length,
							unclaimed: op.filter((i) => i.bucket === "待认领").length,
							waiting: op.filter(isWaiting).length
						};
					})
			: []
	);

	const dueOf = (iso: string) => (new Date(iso).getFullYear() > 1980 ? iso.slice(0, 10) : "");

	// ── 阶段进度：里程碑 → 阶段卡。标题「一 · V0.4 会动的对局」拆成序号徽标 + 阶段名；
	//    Gitea 返回顺序不保证，按序号排序；最早未收口的非空阶段标为「当前」。
	//    截止日过了只标「已到对照日」（对照出口标准），不算超期——预估不是承诺。──
	interface Stage {
		id: number;
		repo: string;
		badge: string;
		rest: string;
		total: number;
		closed: number;
		pct: number;
		closedState: boolean;
		due: string;
		dueOver: boolean;
		empty: boolean;
		active: boolean;
	}
	const seqNum = (badge: string) => CN_NUM[badge.slice(0, 1)] ?? 99;
	/** 「大约多久」的行内显示：分钟 → X 分钟 / X 小时 */
	const fmtEta = (min: number) => (min >= 60 ? `${Math.round((min / 60) * 10) / 10} 小时` : `${min} 分钟`);
	const stageGroups = $derived.by(() => {
		const today = todayIso(); // 本地日历日：toISOString() 在 0~8 点会得到昨天
		const groups: Array<{ repo: string; stages: Stage[] }> = [];
		for (const m of data.milestones) {
			const dot = m.title.indexOf("·");
			const total = m.open_issues + m.closed_issues;
			const due = dueOf(m.due_on);
			const s: Stage = {
				id: m.id,
				repo: m.repo,
				badge: dot > 0 ? m.title.slice(0, dot).trim() : "",
				rest: (dot > 0 ? m.title.slice(dot + 1) : m.title).trim(),
				total,
				closed: m.closed_issues,
				pct: total ? Math.round((m.closed_issues / total) * 100) : 0,
				closedState: m.state === "closed",
				due,
				dueOver: !!due && due < today,
				empty: total === 0,
				active: false
			};
			const g = groups.find((x) => x.repo === s.repo);
			if (g) g.stages.push(s);
			else groups.push({ repo: s.repo, stages: [s] });
		}
		for (const g of groups) {
			g.stages.sort((a, b) => seqNum(a.badge) - seqNum(b.badge) || a.due.localeCompare(b.due) || a.rest.localeCompare(b.rest));
			const cur = g.stages.find((s) => !s.closedState && !s.empty);
			for (const s of g.stages) s.active = s === cur;
		}
		return groups;
	});
	const stageHref = (s: Stage) => {
		if (!data.aggregate) return listHref({ milestone: String(s.id) });
		// 总看板：里程碑是各仓自己的，落到对应项目的列表页
		const pid = data.projects.find((p) => p.repo === s.repo)?.id;
		const sp = new URLSearchParams({ milestone: String(s.id) });
		if (pid) sp.set("project", pid);
		return `/issues?${sp.toString()}`;
	};

	// 抽屉「上一张 / 下一张」的队列：按本页分区的阅读顺序 等你处理 → 进行中 → 没人接 → 最近 → 其余按更新时间，
	// 同一张单只出现一次（出现在最先命中的分区）
	const navList = $derived.by(() => {
		const seen = new Set<string>();
		const out: Array<{ n: number; repo: string; title: string }> = [];
		for (const it of [...waiting, ...running, ...unclaimed, ...recent, ...[...data.issues].sort((a, b) => b.updated.localeCompare(a.updated))]) {
			const k = it.repo + "#" + it.n;
			if (seen.has(k)) continue;
			seen.add(k);
			out.push({ n: it.n, repo: it.repo, title: it.title });
		}
		return out;
	});

	let openIssue = $state<{ n: number; repo?: string } | null>(null);
	let showNew = $state(false);
</script>

<svelte:head>
	<title>ForgeDeck · 总览 · {projectName}</title>
</svelte:head>

{#snippet head(title: string, note = "")}
	<div class="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
		<h3 class="text-[13px] font-semibold text-txt">{title}</h3>
		{#if note}<span class="text-[11px] text-mut2">{note}</span>{/if}
	</div>
{/snippet}

{#snippet empty(text: string)}
	<div class="rounded-lg border border-dashed border-line2 px-3 py-4 text-center text-[12px] text-mut">{text}</div>
{/snippet}

{#snippet ev(e: Ev & { ago: string; repeat?: number })}
	<span class="mt-0.5 w-4 shrink-0 text-center text-[11px]">{evIcon(e)}</span>
	<span class="min-w-0 flex-1 text-[12px] leading-snug text-txt2">
		<span class="text-txt">{nameOf(e.actor)}</span>
		<!-- 非工单事件（代码推送等）没有编号，不显示 #0 -->
		{evText(e)} {#if e.issueNumber > 0}<span class="font-mono text-mut2">#{e.issueNumber}</span>{/if}
		{#if (e.repeat ?? 1) > 1}<span class="ml-1 rounded bg-white/5 px-1 py-0.5 text-[10px] text-mut">×{e.repeat}</span>{/if}
		<!-- 评论事件第二行显示评论内容，其余事件显示工单标题 -->
		<span class="block truncate text-mut">
			{#if e.event === "issue_comment" && e.snippet}{e.snippet}{:else}{@html renderTitle(e.title)}{/if}
		</span>
	</span>
	{#if data.aggregate && e.repo}
		<span data-proj class="mt-0.5 shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{e.repo.split("/")[1] ?? e.repo}</span>
	{/if}
	<span class="shrink-0 text-[11px] text-mut2">{e.ago}</span>
{/snippet}

{#snippet titleText(it: IssueView)}
	<span class="issue-title min-w-0 flex-1 truncate text-[13px] {it.state === 'closed' ? 'text-mut' : 'text-txt'}">
		{@html renderTitle(it.title)}
	</span>
{/snippet}

{#snippet bucketChip(it: IssueView)}
	<span class="shrink-0 whitespace-nowrap fd-badge {BUCKET_STYLE[it.bucket] ?? BUCKET_STYLE['其他']}"><StateIcon bucket={it.bucket} />{it.bucket}</span>
{/snippet}

{#snippet projectChip(it: IssueView)}
	<!-- 总看板里行上没有仓库名可对照，项目名一律显示（showProjectChip 的去重是给全局列表用的） -->
	<span data-proj class="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{it.project}</span>
{/snippet}

{#snippet flag(it: IssueView)}
	{#if it.overdue || it.stale}
		<span class="shrink-0 rounded px-1.5 py-0.5 text-[10px] {it.overdue ? 'bg-red-400/20 text-red-300' : 'bg-amber-400/20 text-amber-300'}">{it.overdue ? '超期' : '停滞'}</span>
	{/if}
{/snippet}

{#snippet row(it: IssueView, withBucket = false, compact = false)}
	{#if compact}
		<!-- 窄卡片用两行：一行放不下状态 / 编号 / 标题 / 项目名 / 时间，标题会被挤到六七个字。
		     标题独占第一行，编号 / 项目名 / 更新时间退到第二行；负责人不显示（「等你处理」的负责人就是你） -->
		<button
			type="button"
			class="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-left transition-colors hover:bg-white/5"
			onclick={() => (openIssue = { n: it.n, repo: it.repo })}
		>
			{#if withBucket}{@render bucketChip(it)}{/if}
			{@render titleText(it)}
			<span class="flex w-full items-center gap-2 text-[11px] text-mut2">
				{#if display.showNumber}<span class="font-mono">#{it.n}</span>{/if}
				{#if data.aggregate && it.project && it.project !== "—"}{@render projectChip(it)}{/if}
				{#if compact && data.etas?.[it.repo + "#" + it.n]}
					<span class="rounded bg-acc/10 px-1.5 py-0.5 text-acc" title="策划预估的投入时间（抽屉里可改）">约 {fmtEta(data.etas[it.repo + "#" + it.n])}</span>
				{/if}
				<span class="ml-auto flex items-center gap-2">{@render flag(it)}{it.ago}</span>
			</span>
		</button>
	{:else}
		<button
			type="button"
			class="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-white/5"
			onclick={() => (openIssue = { n: it.n, repo: it.repo })}
		>
			{#if withBucket}{@render bucketChip(it)}{/if}
			{#if display.showNumber}
				<span class="w-9 shrink-0 font-mono text-xs text-mut2">#{it.n}</span>
			{/if}
			<!-- 标签区可收缩（min-w-0 + overflow-hidden），标题保底 35%，不会被标签挤没 -->
			{@render titleText(it)}
			<span class="hidden min-w-0 shrink items-center gap-1 overflow-hidden sm:flex">
				{#if data.aggregate && it.project && it.project !== "—"}{@render projectChip(it)}{/if}
				{#each it.assignees as a, ai (ai)}
					<span class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] {roleStyle(nameOf(a), a) || 'bg-acc/10 text-acc/90'}" title="@{a}">@{nameOf(a)}</span>
				{/each}
			</span>
			{@render flag(it)}
			<!-- 按内容宽度、右对齐：定宽在卡片里会白占地方 -->
			<span class="shrink-0 whitespace-nowrap text-right text-[11px] text-mut2">{it.ago}</span>
		</button>
	{/if}
{/snippet}

<div class="space-y-4">
	{#if !data.giteaOk}		<div class="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-2.5 text-[13px] text-red-300">
			Gitea 工单源不可达，总览里的工单数字和清单暂时为空。
		</div>
	{/if}

	<!-- 页头：项目名、累计与完成率、入口 -->
	<section class={CARD}>
		<div class="flex flex-wrap items-center gap-3">
			<h2 class="text-[15px] font-semibold text-txt">{projectName}</h2>
			<span class="text-xs text-mut">共 {data.issues.length} 张 · 已完成 {doneN}（{donePct}%） · 更新于 {data.updated}</span>
			<div class="ml-auto flex flex-wrap items-center gap-2 text-xs">
				{#if data.me}
					<button
						type="button"
						class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-[12px] text-acc transition-colors hover:bg-acc/25"
						onclick={() => (showNew = true)}>+ 新建工单</button
					>
				{/if}
				<a href={listHref({})} class={BTN}>列表 →</a>
				<a href={boardHref} class={BTN}>看板 →</a>
				{#if !data.aggregate && giteaBase}
					<a href="{giteaBase}/{data.repo}/issues" target="_blank" rel="noreferrer" class={BTN}>Gitea ↗</a>
				{/if}
			</div>
		</div>
		<div class="mt-3 h-1.5 overflow-hidden rounded-full bg-white/5">
			<div class="h-full rounded-full bg-acc" style={`width:${donePct}%`}></div>
		</div>
	</section>

	{#if data.aggregate && perProject.length}
		<!-- 总看板：各项目一行，点进去就是该项目的总览 -->
		<section class="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
			{#each perProject as pp (pp.p.id)}
				<a
					href="/overview?project={encodeURIComponent(pp.p.id)}"
					class="min-w-[150px] flex-1 rounded-xl border border-line bg-panel p-3 transition-colors hover:border-acc/40"
				>
					<div class="truncate text-[13px] font-semibold text-txt">{pp.p.name}</div>
					<div class="mt-1 text-[11px] text-mut2">未完成 {pp.open} · 进行中 {pp.running}</div>
					<div class="text-[11px] {pp.waiting ? 'text-amber-300' : 'text-mut2'}">等你 {pp.waiting} · 没人接 {pp.unclaimed}</div>
				</a>
			{/each}
		</section>
	{/if}

	<!-- 数字卡：都点得进去。hero shader 垫底（美术清单第三批）：卡片实底，缝隙透出极光 -->
	<section class="relative overflow-hidden rounded-2xl">
		<ShaderBackdrop variant="hero" class="absolute inset-0 opacity-40" />
		<div class="relative grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
		<a href={listHref({ state: "open" })} class="{CARD} transition-colors hover:border-acc/40">
			<div class="text-[11px] text-mut">未完成</div>
			<div class="mt-1 text-2xl font-semibold text-txt">{open.length}</div>
			<div class="mt-1 truncate text-[11px] text-mut2">共 {data.issues.length} 张</div>
		</a>
		<a
			href={data.me ? listHref({ state: "open", assignee: data.me }) : "/login"}
			class="{CARD} transition-colors hover:border-acc/40 {waiting.length ? 'border-warn/60 bg-warn/[0.06]' : ''}"
		>
			<div class="flex items-center gap-1.5 text-[12px] font-medium {waiting.length ? 'text-warn' : 'text-mut'}">
				{#if waiting.length}<StateIcon bucket="待拍板" class="size-3.5" />{/if}
				等你处理
			</div>
			<div class="mt-1 text-2xl font-semibold {waiting.length ? 'text-warn' : 'text-txt'}">{waiting.length}</div>
			<div class="mt-1 truncate text-[12px] {waiting.length ? 'text-txt2' : 'text-mut2'}">待拍板 {decideN} · 指派给你 {mineN}</div>
		</a>
		<a href={listHref({ state: "open", bucket: "待认领" })} class="{CARD} transition-colors hover:border-acc/40">
			<div class="text-[11px] text-mut">没人接</div>
			<div class="mt-1 text-2xl font-semibold text-txt">{unclaimed.length}</div>
			<div class="mt-1 truncate text-[11px] text-mut2">{unclaimedGroups.map((g) => `${g.r === "—" ? "未标角色" : g.r} ${g.list.length}`).join(" · ") || "没有待认领的单"}</div>
		</a>
		<a href={listHref({ state: "open", bucket: "进行中" })} class="{CARD} transition-colors hover:border-acc/40">
			<div class="text-[11px] text-mut">进行中</div>
			<div class="mt-1 text-2xl font-semibold text-txt">{running.length}</div>
			<div class="mt-1 truncate text-[11px] text-mut2">{runningStale ? `其中 ${runningStale} 张停滞` : "都在推进"}</div>
		</a>
			<a
				href={problemsN ? listHref({ quick: "problems" }) : listHref({ state: "open" })}
				class="{CARD} transition-colors hover:border-acc/40 {problemsN ? 'border-danger/60 bg-danger/[0.05]' : ''}"
			>
				<div class="text-[12px] font-medium {problemsN ? 'text-danger' : 'text-mut'}">问题单</div>
				<div class="mt-1 text-2xl font-semibold {problemsN ? 'text-danger' : 'text-txt'}">{problemsN}</div>
				<div class="mt-1 truncate text-[12px] {problemsN ? 'text-txt2' : 'text-mut2'}">超期 {overdueN} · 停滞 {staleN}</div>
			</a>
		<a href="/events" class="{CARD} transition-colors hover:border-acc/40">
			<div class="text-[11px] text-mut">近 7 日新建</div>
			<div class="mt-1 text-2xl font-semibold text-txt">{data.week.opened}</div>
			<div class="mt-1 truncate text-[11px] text-mut2">关闭 {data.week.closed} · 评论 {data.week.commented}</div>
		</a>
		</div>
	</section>

	<!-- 阶段进度：全宽。整行排开阶段卡；当前阶段高亮，点卡直达该阶段的工单列表 -->
	<section class={CARD}>
		<div class="mb-3 flex flex-wrap items-baseline gap-2">
			<h3 class="text-[13px] font-semibold text-txt">阶段进度</h3>
			<span class="text-[11px] text-mut2">Gitea 里程碑{data.aggregate ? " · 按项目分组" : " · 点阶段看该阶段的工单"}</span>
			<a class="text-[11px] text-acc/80 hover:text-acc" href={projectId === "all" ? "/roadmap" : "/roadmap?project=" + encodeURIComponent(projectId)}>阶段图 →</a>
		</div>
		{#if !data.milestones.length}
			{@render empty(data.aggregate ? "这些项目都还没有建阶段（里程碑）" : "这个项目还没有建阶段（里程碑）")}
			<p class="mt-2 text-[11px] leading-relaxed text-mut2">
				建了里程碑、把工单挂上去，这里会自动显示每个阶段完成了几张。
			</p>
		{:else}
			{#each stageGroups as g (g.repo)}
				<div class={data.aggregate ? "mb-3 last:mb-0" : ""}>
					{#if data.aggregate}
						<div class="mb-1.5 text-[11px] font-medium text-txt2">{g.repo.split("/")[1] ?? g.repo}</div>
					{/if}
					<div class="-mx-1 flex gap-3 overflow-x-auto px-1 pb-1">
						{#each g.stages as s (s.id)}
							<a
								href={stageHref(s)}
								class="min-w-[150px] flex-1 rounded-xl border p-3 transition-colors hover:border-acc/40 {s.active
									? 'border-acc/50 bg-acc/5'
									: 'border-line bg-panel2/40'} {s.closedState ? 'opacity-75' : ''}"
							>
								<div class="flex items-center gap-2">
									{#if s.badge}
										<span class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] font-semibold {s.active
											? 'bg-acc/20 text-acc'
											: s.closedState
												? 'bg-emerald-400/15 text-emerald-300'
												: 'bg-white/5 text-txt2'}">{s.badge}</span>
									{/if}
									<!-- 标题允许换行：六卡并排时空间紧，截断会把阶段名裁没；卡片等高，最多两行 -->
									<span class="min-w-0 flex-1 self-start text-[13px] font-semibold leading-snug {s.closedState ? 'text-mut' : 'text-txt'}">{s.rest}</span>
									{#if s.closedState}
										<span class="shrink-0 text-[11px] text-emerald-300" title="该阶段已收口">✓</span>
									{:else if s.active}
										<span class="shrink-0 rounded bg-acc/15 px-1.5 py-0.5 text-[10px] text-acc">当前</span>
									{/if}
								</div>
								{#if s.empty}
									<div class="mt-2.5 text-[11px] text-mut2">还没挂工单</div>
								{:else}
									<div class="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/5">
										<div class="h-full rounded-full {s.closedState ? 'bg-emerald-400/70' : 'bg-acc'}" style={`width:${s.pct}%`}></div>
									</div>
									<div class="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
										<span class="text-mut2">{s.closed} / {s.total} 张{s.closedState ? " · 已收口" : ""}</span>
										{#if s.due}
											<span class="{s.dueOver && !s.closedState ? 'text-amber-300' : 'text-mut2'}" title="到对照日：该对照一次出口标准了">{s.due}{s.dueOver && !s.closedState ? " 已到对照日" : ""}</span>
										{/if}
									</div>
								{/if}
							</a>
						{/each}
					</div>
				</div>
			{/each}
		{/if}
	</section>

	<!-- 状态分布 -->
	<section class={CARD}>
		{@render head("未完成工单的状态分布", `${open.length} 张`)}
		{#if !open.length}
			{@render empty("没有未完成的工单")}
		{:else}
			<div class="flex h-2.5 overflow-hidden rounded-full bg-white/5">
				{#each buckets as x (x.b)}
					<a
						href={listHref({ state: "open", bucket: x.b })}
						class="h-full {BAR[x.b] ?? BAR['其他']}"
						style={`width:${(x.n / open.length) * 100}%`}
						title="{x.b} {x.n}"
					></a>
				{/each}
			</div>
			<div class="mt-2.5 flex flex-wrap gap-1.5">
				{#each buckets as x (x.b)}
					<a
						href={listHref({ state: "open", bucket: x.b })}
						class="rounded border px-2 py-0.5 text-[11px] transition-[filter] hover:brightness-125 {BUCKET_STYLE[x.b] ?? BUCKET_STYLE['其他']}"
					>{x.b} {x.n}</a>
				{/each}
			</div>
		{/if}
	</section>

	<!-- grid-cols-1 = minmax(0, 1fr)：单列时不换行的标题才不会把列撑出屏幕 -->
	<div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
		<!-- 手机上「等你处理」排最前 -->
		<section class="{CARD} order-first lg:order-none">
			{@render head("等你处理", data.me ? `${waiting.length} 张` : "登录后显示指派给你的单")}
			{#if !data.me}
				{@render empty("登录后这里列出待拍板和指派给你的工单")}
			{:else if !waiting.length}
				{@render empty("没有等你的单")}
			{:else}
				<div class="-mx-4 divide-y divide-line/60 overflow-hidden">
					{#each waiting as it (it.repo + "#" + it.n)}{@render row(it, true, true)}{/each}
				</div>
			{/if}
		</section>

		<section class="{CARD} lg:col-span-2">
			{@render head("进行中", `${running.length} 张`)}
			{#if !running.length}
				{@render empty("现在没有进行中的工单")}
			{:else}
				<div class="-mx-4 divide-y divide-line/60 overflow-hidden">
					{#each running as it (it.repo + "#" + it.n)}{@render row(it)}{/each}
				</div>
			{/if}
		</section>

		<section class={CARD}>
			{@render head("没人接的单", `${unclaimed.length} 张待认领`)}
			{#if !unclaimed.length}
				{@render empty("没有待认领的单")}
			{:else}
				{#each unclaimedGroups as g (g.r)}
					<div class="mb-1 flex items-center gap-1.5">
						<span class="rounded border px-1.5 py-0.5 text-[10px] {roleStyle(g.r) || 'border-line2 bg-panel2 text-txt2'}">{g.r === "—" ? "未标角色" : g.r}</span>
						<span class="text-[11px] text-mut2">{g.list.length} 张</span>
					</div>
					<div class="-mx-4 mb-2 divide-y divide-line/40 overflow-hidden">
						{#each g.list.slice(0, 4) as it (it.repo + "#" + it.n)}{@render row(it, false, true)}{/each}
					</div>
					{#if g.list.length > 4}
						<a href={listHref({ state: "open", bucket: "待认领", ...(g.r === "—" ? {} : { role: g.r }) })} class="mb-2 inline-block text-[11px] text-acc hover:underline"
							>还有 {g.list.length - 4} 张 →</a
						>
					{/if}
				{/each}
			{/if}
		</section>

		<section class="{CARD} lg:col-span-2">
			{@render head("最近工单", "按最近更新，带状态")}
			{#if !recent.length}
				{@render empty("暂无工单")}
			{:else}
				<div class="-mx-4 divide-y divide-line/60 overflow-hidden">
					{#each recent as it (it.repo + "#" + it.n)}{@render row(it, true)}{/each}
				</div>
			{/if}
		</section>
	</div>

	<div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
		<section class={CARD}>
			{@render head("角色在手", `${open.length} 张未完成`)}
			{#if !Object.keys(roleN).length}
				{@render empty("没有带角色标签的未完成工单")}
			{:else}
				{#each roleOrder as r (r)}
					<a href={listHref({ state: "open", role: r })} class="group flex items-center gap-2 py-1">
						<span class="w-10 shrink-0 text-[12px] text-txt2">{r}</span>
						<span class="h-1.5 flex-1 overflow-hidden rounded-full bg-white/5">
							<span class="block h-full rounded-full {roleBar(r)} transition-[width] group-hover:brightness-125" style={`width:${(roleN[r] / roleMax) * 100}%`}></span>
						</span>
						<span class="w-6 shrink-0 text-right text-[12px] text-txt">{roleN[r]}</span>
					</a>
				{/each}
			{/if}
		</section>

		<section class={CARD}>
			{@render head("工单 Token", cost.n ? `${cost.n} 张有数据 · 最多的 5 张` : "")}
			{#if !cost.n}
				{@render empty("还没有成本数据（日报采集后同步过来）")}
			{:else}
				<div class="flex flex-wrap items-baseline gap-x-3">
					<span class="text-2xl font-semibold text-txt">{fmtNum(cost.total)}</span>
					<span class="text-[11px] text-mut2">执行约 {fmtDur(cost.min)}</span>
				</div>
				<div class="-mx-4 mt-2 divide-y divide-line/40 overflow-hidden">
					{#each cost.top as t (t.it.repo + "#" + t.it.n)}
						<button
							type="button"
							class="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-white/5"
							onclick={() => (openIssue = { n: t.it.n, repo: t.it.repo })}
						>
							<span class="w-9 shrink-0 font-mono text-xs text-mut2">#{t.it.n}</span>
							<span class="issue-title min-w-0 flex-1 truncate text-[12px] {t.it.state === 'closed' ? 'text-mut' : 'text-txt'}">
								{@html renderTitle(t.it.title)}
							</span>
							<span class="w-16 shrink-0 text-right font-mono text-[11px] text-txt2">{fmtNum(t.total)}</span>
						</button>
					{/each}
				</div>
				<p class="mt-2 text-[11px] text-mut2">只统计已有成本数据的工单。</p>
			{/if}
		</section>
	</div>

	<section class={CARD}>
		{@render head("最近动态", "开单 / 关单 / 评论，不含标签变动")}
		{#if !data.events.length}
			{@render empty("还没有动态")}
		{:else}
			<div class="-mx-4 divide-y divide-line/40 overflow-hidden">
				{#each data.events.slice(0, 12) as e (e.id)}
					{#if e.issueNumber > 0}
						<button
							type="button"
							class="flex w-full items-start gap-2 px-4 py-1.5 text-left transition-colors hover:bg-white/5"
							onclick={() => (openIssue = { n: e.issueNumber, repo: e.repo })}
						>
							{@render ev(e)}
						</button>
					{:else}
						<div class="flex items-start gap-2 px-4 py-1.5">{@render ev(e)}</div>
					{/if}
				{/each}
			</div>
		{/if}
	</section>
</div>

{#if openIssue !== null}
	<!-- 速8：抽屉首次打开才加载 -->
	{#await import("#lib/components/IssueDrawer.svelte") then D}
		{@const Drawer = D.default}
		<Drawer
			number={openIssue.n}
			repo={openIssue.repo}
			pulse={issuePulse.id}
			project={projectId}
			loggedIn={!!data.me}
			isAdmin={page.data.user?.isAdmin}
			login={data.me}
			labels={data.labels}
			members={data.members}
			onClose={() => (openIssue = null)}
			onSelect={(n, repo) => (openIssue = { n, repo })}
			siblings={navList}
			onActionDone={() => refreshAll()}
		/>
	{/await}
{/if}

{#if showNew}
	<NewIssueModal
		project={projectId}
		projects={data.aggregate ? data.projects : undefined}
		projectLabel={data.project.label}
		labels={data.labels}
		members={data.members}
		onClose={() => (showNew = false)}
		onCreated={(n, repo) => (openIssue = { n, repo })}
	/>
{/if}
