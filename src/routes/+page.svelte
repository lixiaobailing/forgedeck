<script lang="ts">
	// ── 总览页（独立内容界面）：Token 消耗汇总 + 协作效能 + 最近 15 条工单 ──
	// KPI 胶囊直达列表页对应筛选；?issue=123&repo=… 自动打开工单抽屉（通知中心入口）。
	import type { PageProps } from "./$types";
	import { refreshAll, goto } from "$app/navigation";
	import { page } from "$app/state";
	import StateIcon from "#lib/components/StateIcon.svelte";
	import NewIssueModal from "#lib/components/NewIssueModal.svelte";
	import { display, pref, setWaterKeys } from "#lib/stores/prefs.svelte.ts";
	import { makeNameLookup } from "#lib/members.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { groupPools, fmtNum, pctColor, type Pool } from "#lib/pools.ts";
	import { BUCKET_STYLE } from "#lib/buckets.ts";
	import { showProjectChip, showRoleChip, roleStyle } from "#lib/issueChips.ts";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { fmtAgo } from "#lib/format.ts";
	let { data }: PageProps = $props();

	const nameOf = $derived(makeNameLookup(data.members));
	// 抽屉只在客户端打开（?issue= 直达在挂载后生效），避免 SSR/水合差异。
	// 记住「已应用过的直达签名」：同签名（关闭后）不重开；新签名（通知铃跳来另一张单）→ 打开。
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
	let showNew = $state(false);

	function closeDrawer() {
		openIssue = null;
		const sp = new URL(page.url.href).searchParams;
		if (sp.has("issue") || sp.has("repo")) {
			sp.delete("issue");
			sp.delete("repo");

			// shallow 下 reset 默认为 false：关抽屉不重置滚动与焦点（旧代码把 noScroll/keepFocus
			// 误放进 state 里，实际没生效，Kit 3 里这两个选项已合并成 reset）
			goto(`/${[...sp.keys()].length ? "?" + sp.toString() : ""}`, {
				shallow: true,
				replace: true
			});
		}
	}

	// ── 实时套餐水位：客户端异步拉 /api/summary（60s 缓存），不阻塞首屏 SSR ──
	let pools = $state<Pool[]>([]);
	let poolsLoaded = $state(false);
	let poolsRefreshing = $state(false);
	let poolsErr = $state("");

	async function loadPools(fresh = false) {
		if (fresh) poolsRefreshing = true;
		try {
			const r = await fetch("/api/summary" + (fresh ? "?fresh=1" : ""));
			if (!r.ok) throw new Error("HTTP " + r.status);
			const d = await r.json();
			if (Array.isArray(d?.pools)) pools = d.pools;
			poolsErr = "";
		} catch (e) {
			poolsErr = String(e).slice(0, 60);
		} finally {
			poolsLoaded = true;
			poolsRefreshing = false;
		}
	}
	$effect(() => {
		void loadPools();
	});

	const poolGroups = $derived(groupPools(pools));

	// ── 水位展示选择：用户挑 1~2 组（偏好云端/本地同步）；未选/失配时回退前 1 组 ──
	const visibleGroups = $derived.by(() => {
		if (!poolGroups.length) return [];
		const sel = pref.v.waterKeys ?? [];
		const picked = poolGroups.filter((g) => sel.includes(g.key));
		return picked.length ? picked : [poolGroups[0]];
	});
	let waterEdit = $state(false);
	// 显式选择（可能为空 = 未配置）
	const rawSel = $derived((pref.v.waterKeys ?? []).filter((k) => poolGroups.some((g) => g.key === k)));
	// 有效选择：未配置时回退第一组（面板勾选态与卡片展示同口径）
	const waterSel = $derived(rawSel.length ? rawSel : poolGroups.length ? [poolGroups[0].key] : []);
	function toggleWater(key: string) {
		const cur = waterSel;
		if (cur.includes(key)) {
			// 至少保留 1 个
			if (cur.length <= 1) return;
			setWaterKeys(cur.filter((k) => k !== key));
		} else {
			// 最多 2 个：已满时挤掉最早的
			setWaterKeys([...cur, key].slice(-2));
		}
	}

	// ── 趋势折线（SVG 坐标系：600×150）+ 7/14/30 切换 + 悬浮数值 ──
	let trendRange = $state<7 | 14 | 30>(14);
	const trendDays = $derived(data.token.days30.slice(-trendRange));
	const maxDaily = $derived(Math.max(1, ...trendDays.map((d) => d.total)));
	const TREND_W = 600;
	const TREND_H = 150;

	const trendPts = $derived(trendDays.map((d, i) => ({
		x: (i + 0.5) * TREND_W / trendDays.length,
		y: TREND_H - 14 - d.total / maxDaily * (TREND_H - 30),
		d
		}))
	);
	// Catmull-Rom → 三次贝塞尔：折线带弧度（无数据点直线退化）
	function smoothPath(pts: Array<{ x: number; y: number }>): string {
		if (pts.length < 2) return pts.map((p) => `${p.x} ${p.y}`).join(" L ");
		let d = `M ${pts[0].x} ${pts[0].y}`;
		for (let i = 0; i < pts.length - 1; i++) {
			const p0 = pts[Math.max(0, i - 1)];
			const p1 = pts[i];
			const p2 = pts[i + 1];
			const p3 = pts[Math.min(pts.length - 1, i + 2)];
			const c1x = p1.x + (p2.x - p0.x) / 6;
			const c1y = p1.y + (p2.y - p0.y) / 6;
			const c2x = p2.x - (p3.x - p1.x) / 6;
			const c2y = p2.y - (p3.y - p1.y) / 6;
			d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
		}
		return d;
	}
	const trendLineD = $derived(smoothPath(trendPts));
	const trendAreaD = $derived(
		trendPts.length > 1
			? `${smoothPath(trendPts)} L ${trendPts[trendPts.length - 1].x} ${TREND_H - 14} L ${trendPts[0].x} ${TREND_H - 14} Z`
			: ""
	);
	let hoverIdx = $state(-1);
	const hoverPt = $derived(hoverIdx >= 0 && hoverIdx < trendPts.length ? trendPts[hoverIdx] : null);
	/** 触摸：手指按在图上哪一格就显示那一天的数值（手机没有 hover） */
	let trendEl: SVGSVGElement | undefined = $state();
	function onTrendTouch(e: TouchEvent) {
		const r = trendEl?.getBoundingClientRect();
		if (!r || r.width === 0) return;
		const x = e.touches[0].clientX - r.left;
		const i = Math.min(trendPts.length - 1, Math.max(0, Math.floor(x / r.width * trendPts.length)));
		hoverIdx = i;
		e.preventDefault(); // 按住图上不滚动页面
	}
	function fmtDay(n: number): string {
		return n.toLocaleString("zh-CN");
	}

	// ── 协作效能小卡 ──
	const maxRoleCount = $derived(Math.max(1, ...data.collab.roleCounts.map((r) => r.count)));
	const maxFlow = $derived(Math.max(1, ...data.collab.created14, ...data.collab.closed14));
	const totalCreated14 = $derived(data.collab.created14.reduce((a, b) => a + b, 0));
	const totalClosed14 = $derived(data.collab.closed14.reduce((a, b) => a + b, 0));

	// ── 环比：今日 vs 昨日、近 7 日 vs 前 7 日（都来自近 30 日序列）；工单近 7 日新建 / 关闭 ──
	const yesterday = $derived(data.token.days30[data.token.days30.length - 2]);
	const todayDelta = $derived.by(() => {
		const y = yesterday?.total ?? 0;
		return y > 0 ? (data.token.today.total - y) / y * 100 : null;
	});
	const last7 = $derived(data.token.days30.slice(-7).reduce((a, d) => a + d.total, 0));
	const prev7 = $derived(data.token.days30.slice(-14, -7).reduce((a, d) => a + d.total, 0));
	const weekDelta = $derived(prev7 > 0 ? (last7 - prev7) / prev7 * 100 : null);
	const created7 = $derived(data.collab.created14.slice(-7).reduce((a, b) => a + b, 0));
	const closed7 = $derived(data.collab.closed14.slice(-7).reduce((a, b) => a + b, 0));
	/** 环比文案：↑ / ↓ / 持平（±0.05% 以内） */
	function fmtDelta(pct: number): string {
		if (Math.abs(pct) < 0.05) return "持平";
		return `${pct > 0 ? "↑" : "↓"} ${Math.abs(pct).toFixed(1)}%`;
	}
</script>

<svelte:head>
	<title>ForgeDeck · 总览</title>
</svelte:head>

<svelte:window
	onkeydown={(e) => {
		if (e.key === "Escape" && waterEdit) waterEdit = false;
	}}
></svelte:window>

<div class="space-y-6">
	<!-- ── 区块 0：今日焦点带（美术清单 §1.5）——首屏第一眼：现在该处理什么 ── -->
	{#if data.issueStats.pending || data.issueStats.overdue || data.issueStats.stale}
		<div class="flex flex-wrap items-center gap-2">
			{#if data.issueStats.pending}
				<a href="/issues?bucket=%E5%BE%85%E6%8B%8D%E6%9D%BF" class="fd-badge fd-badge-l3 bg-warn/90 border-warn px-3 py-1.5 text-[13px] text-[#1a1206]">
					<StateIcon bucket="待拍板" />
					<span class="text-[16px] font-bold">{data.issueStats.pending}</span>
					<span>张待拍板</span>
				</a>
			{/if}
			{#if data.issueStats.overdue}
				<a href="/issues?f=overdue" class="fd-badge fd-badge-l2 border-danger/45 bg-danger/20 px-3 py-1.5 text-[13px] text-danger">
					<StateIcon bucket="超期" />
					<span class="text-[16px] font-bold">{data.issueStats.overdue}</span>
					<span>张超期</span>
				</a>
			{/if}
			{#if data.issueStats.stale}
				<a href="/issues?f=stale" class="fd-badge fd-badge-l2 border-stall/45 bg-stall/20 px-3 py-1.5 text-[13px] text-stall">
					<StateIcon bucket="停滞" />
					<span class="text-[16px] font-bold">{data.issueStats.stale}</span>
					<span>张停滞</span>
				</a>
			{/if}
		</div>
	{/if}
	<!-- ── 区块 1：Token 消耗总览（能力开关：未挂日报数据且无套餐 Key 时整块隐藏）── -->
	{#if page.data.features?.token}
	<section class="rounded-2xl border border-line bg-panel p-3.5 sm:p-5">
			<div class="mb-4 flex flex-wrap items-center gap-3">
				<h2 class="text-[15px] font-semibold text-txt">Token 消耗</h2>
			<span class="text-xs text-mut">今日 {data.token.today.day} · 本月 {data.token.month.month}</span>
				<a
					href="/token"
					class="ml-auto rounded-md border border-acc/35 bg-acc/10 px-3 py-1 text-xs text-acc transition-colors hover:bg-acc/20"
				>完整日报 / 月报 →</a>
			</div>

			<!-- 核心指标卡 -->
			<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
			<div class="rounded-xl border border-line bg-panel2 p-4">
					<div class="text-[11px] text-mut2">今日消耗（{data.token.today.day}）</div>
					<div class="mt-1 flex items-baseline gap-2">
						<span class="font-mono text-2xl font-bold text-txt">{fmtNum(data.token.today.total)}</span>
						<span class="text-xs text-mut">tokens · {data.token.today.reqs} 次</span>
					</div>
					{#if data.token.today.providers.length}
						<div class="mt-2 flex flex-wrap gap-1.5">
							{#each data.token.today.providers.slice(0, 4) as pr, i (i)}
							<span class="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">
								{pr.name} {fmtNum(pr.total)}
							</span>
							{/each}
						</div>
					{:else}
						<div class="mt-2 text-[11px] text-mut2">今日暂无已同步请求</div>
					{/if}
					<!-- 环比：今日 vs 昨日（昨日无消耗时不比较） -->
				<div class="mt-1.5 border-t border-line/60 pt-1.5 text-[11px] text-mut2">
						{#if todayDelta !== null}
							较昨日 {fmtNum(yesterday.total)}
						<span class="ml-1 font-mono {todayDelta > 0 ? 'text-amber-300/90' : 'text-emerald-300/90'}">{fmtDelta(todayDelta)}</span>
						{:else}
							昨日无消耗，暂无环比
						{/if}
					</div>
				</div>

			<div class="rounded-xl border border-line bg-panel2 p-4">
					<div class="text-[11px] text-mut2">本月累计（{data.token.month.month}）</div>
					<div class="mt-1 flex items-baseline gap-2">
						<span class="font-mono text-2xl font-bold text-txt">{fmtNum(data.token.month.total)}</span>
						<span class="text-xs text-mut">tokens · {data.token.month.reqs} 次</span>
					</div>
				<div class="mt-2 flex flex-wrap gap-1.5 text-[10px] text-mut">
						<span class="rounded bg-white/5 px-1.5 py-0.5">活跃 {data.token.month.activeDays} 天</span>
						{#if data.token.month.cache}
						<span class="rounded border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300" title="缓存命中的输入不重复计费，相当于省下这部分输入 Token">
								缓存命中 {data.token.month.cache.rate}% · 节省 {fmtNum(data.token.month.cache.saved)}
							</span>
						{/if}
						{#each data.token.month.providers.slice(0, 2) as pr, i (i)}
							<span class="rounded bg-white/5 px-1.5 py-0.5">{pr.name} {fmtNum(pr.total)}</span>
						{/each}
					</div>
					<!-- 日均按本月已过天数（含今天）摊 -->
				<div class="mt-1.5 border-t border-line/60 pt-1.5 text-[11px] text-mut2">
					本月日均 <span class="font-mono text-mut">{fmtNum(data.token.month.total / Math.max(1, Number(data.token.today.day.slice(8))))}</span> tokens
					</div>
				</div>

			<div class="rounded-xl border border-line bg-panel2 p-4">
				<div class="text-[11px] text-mut2">工单态势（{data.aggregate ? "全部仓库" : data.project.name}）</div>
					<div class="mt-1 flex items-baseline gap-2">
						<span class="font-mono text-2xl font-bold text-txt">{data.issueStats.open}</span>
						<span class="text-xs text-mut">进行中 / 共 {data.issueStats.total} 张</span>
					</div>
					<div class="mt-2 flex flex-wrap gap-1.5 text-[10px]">
						<!-- 胶囊直达对应筛选 -->
						<a
							href="/issues?bucket=%E5%BE%85%E6%8B%8D%E6%9D%BF&state=all"
							class="rounded border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-amber-300 hover:bg-amber-400/20"
							title="查看全部待拍板"
						>待拍板 {data.issueStats.pending}</a>
						<a
							href="/issues?bucket=%E8%BF%9B%E8%A1%8C%E4%B8%AD"
							class="rounded border border-acc/25 bg-acc/10 px-1.5 py-0.5 text-acc hover:bg-acc/20"
							title="查看全部进行中"
						>执行中 {data.issueStats.inProgress}</a>
						{#if data.issueStats.overdue}
							<a
								href="/issues?f=overdue"
								class="rounded bg-red-400/20 px-1.5 py-0.5 text-red-300 hover:bg-red-400/30"
								title="查看全部超期"
							>超期 {data.issueStats.overdue}</a>
						{/if}
						{#if data.issueStats.stale}
							<a
								href="/issues?f=stale"
								class="rounded bg-amber-400/20 px-1.5 py-0.5 text-amber-300 hover:bg-amber-400/30"
								title="查看全部停滞"
							>停滞 {data.issueStats.stale}</a>
						{/if}
					</div>
				<div class="mt-2 border-t border-line/60 pt-1.5 text-[11px] text-mut2">近 7 日新建 {created7} · 关闭 {closed7}</div>
				</div>
			</div>

			<!-- 套餐实时水位 + 近 30 日消耗折线 -->
			<div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
			<div class="rounded-xl border border-line bg-panel2/60 p-4">
					<div class="mb-2.5 flex items-center justify-between">
						<button
							type="button"
							class="group flex items-center gap-1 rounded px-1 text-xs font-medium text-txt2 transition-colors hover:text-acc"
							onclick={() => waterEdit = !waterEdit}
							title="点击选择要展示的套餐（1~2 个）"
						>
							套餐实时水位
						<span class="text-[10px] text-mut2 group-hover:text-acc/80">✎</span>
						</button>
						<div class="flex items-center gap-2">
							<span class="text-[10px] text-mut2">● 实时 · ○ 快照</span>
							<button
								type="button"
								class="rounded border border-line2 px-2 py-0.5 text-[10px] text-mut transition-colors hover:border-acc/40 hover:text-txt disabled:opacity-50"
								disabled={poolsRefreshing}
								onclick={() => void loadPools(true)}
								title="跳过缓存强制刷新（同时会重新请求智谱 / DeepSeek 接口）"
							>{poolsRefreshing ? "刷新中…" : "↻ 刷新"}</button>
						</div>
					</div>
					{#if !poolsLoaded}
						<div class="py-6 text-center text-xs text-mut2">正在读取实时水位…</div>
					{:else if poolsErr && visibleGroups.length === 0}
						<div class="py-4 text-xs text-amber-300">水位接口暂不可用：{poolsErr}</div>
					{:else if visibleGroups.length === 0}
						<div class="py-4 text-xs text-mut2">暂无套餐数据</div>
					{:else}
						<div class="space-y-2.5">
							{#each visibleGroups as g, gi (g.key)}
							<div class="rounded-lg border border-line/80 bg-panel px-3 py-2">
									<div class="flex items-center gap-1.5 text-xs">
										<span class={g.live ? "text-emerald-400" : "text-mut2"}>{g.live ? "●" : "○"}</span>
										<span class="font-medium text-txt">{g.name}</span>
										{#if g.plan}
										<span class="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{g.plan}</span>
										{/if}
										{#if g.error}
											<span class="ml-auto text-[11px] text-amber-300">查询失败</span>
										{:else if g.rows.length === 1 && g.rows[0].pct === null}
										<span class="ml-auto font-mono text-xs text-acc">
											余 {fmtNum(g.rows[0].remaining)} {g.rows[0].unit}
										</span>
										{/if}
									</div>
									{#if !g.error}
										{#each g.rows as p, pi (pi)}
											{#if p.pct !== null && p.pct !== undefined}
												<div class="mt-1.5">
												<div class="mb-0.5 flex items-center justify-between text-[11px] text-mut">
														<span>{p.window || "额度"}</span>
														<span class="font-mono">
															{fmtNum(p.used)} / {fmtNum(p.total)} {p.unit}（{p.pct.toFixed(1)}%）
														</span>
													</div>

													<div
														class="h-1.5 overflow-hidden rounded-full bg-white/8"
													>
														<div
															class="h-full rounded-full transition-all {pctColor(p.pct)}"
															style="width: {Math.min(100, Math.max(2, p.pct))}%"
														></div>
													</div>
												</div>
											{/if}
										{/each}
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				</div>

				<div class="flex flex-col rounded-xl border border-line bg-panel2/60 p-4">
					<div class="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
						<span class="text-xs font-medium text-txt2">
							消耗趋势
							<!-- 近 7 日合计与环比（vs 前 7 日） -->
							<span class="ml-1.5 font-normal text-[10px] text-mut2">近 7 日 {fmtNum(last7)}{#if weekDelta !== null} · {fmtDelta(weekDelta)}{/if}</span>
						</span>
						<div class="flex items-center gap-2">
							<span class="font-mono text-[10px] text-mut2">峰值 {fmtNum(maxDaily)}</span>
							<div class="flex overflow-hidden rounded-md border border-line text-[10px]">
								{#each [7, 14, 30] as r (r)}
									<button
										type="button"
										class="px-2 py-0.5 transition-colors {trendRange === r ? 'bg-acc/15 text-acc' : 'text-mut2 hover:text-txt'}"
										onclick={() => trendRange = r as 7 | 14 | 30}
									>{r} 日</button>
								{/each}
							</div>
						</div>
					</div>
					<!-- 图表块沉底（mt-auto）：与左侧水位卡底边对齐，消除下方空白 -->
					<div class="relative mt-auto">
						<svg
							bind:this={trendEl}
							viewBox="0 0 {TREND_W} {TREND_H}"
							class="h-36 w-full touch-pan-y"
							role="img"
							aria-label="近 {trendRange} 日 Token 消耗曲线图"
							ontouchstart={onTrendTouch}
							ontouchmove={onTrendTouch}
							ontouchend={() => hoverIdx = -1}
							ontouchcancel={() => hoverIdx = -1}
						>
							<defs>
								<linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
									<stop
										offset="0%"
										style="stop-color: var(--color-acc)"
										stop-opacity="0.28"
									></stop>

									<stop
										offset="100%"
										style="stop-color: var(--color-acc)"
										stop-opacity="0"
									></stop>
								</linearGradient>
							</defs>
							<!-- 网格基线 + Y 轴刻度参考线（max 与 max/2） -->

							<line
								x1="0"
								y1={TREND_H - 14}
								x2={TREND_W}
								y2={TREND_H - 14}
								stroke="#232830"
								stroke-width="1"
							></line>

							<line
								x1="0"
								y1={14 + (TREND_H - 30) / 2}
								x2={TREND_W}
								y2={14 + (TREND_H - 30) / 2}
								stroke="#232830"
								stroke-width="0.5"
								stroke-dasharray="4 4"
							></line>

							<line
								x1="0"
								y1="14"
								x2={TREND_W}
								y2="14"
								stroke="#232830"
								stroke-width="0.5"
								stroke-dasharray="4 4"
							></line>

							<!-- 平滑曲线（Catmull-Rom 贝塞尔）+ 面积 -->
							{#if trendAreaD}
								<path d={trendAreaD} fill="url(#trendFill)"></path>
							{/if}
							<path
								d={trendLineD}
								fill="none"
								style="stroke: var(--color-acc)"
								stroke-width="2"
								stroke-linecap="round"
							></path>
							<!-- 数据点（今日高亮）+ 悬浮命中区 -->
							{#each trendPts as p, i (p.d.day)}
								<circle
									cx={p.x}
									cy={p.y}
									r={i === trendPts.length - 1 ? 4 : hoverIdx === i ? 4 : 2.5}
									style="fill: var(--color-acc)"
									fill-opacity={i === trendPts.length - 1 || hoverIdx === i ? 1 : 0.6}
								></circle>
								<rect
									role="presentation"
									x={p.x - TREND_W / trendPts.length / 2}
									y="0"
									width={TREND_W / trendPts.length}
									height={TREND_H}
									fill="transparent"
									onmouseenter={() => hoverIdx = i}
									onmouseleave={() => hoverIdx = -1}
								></rect>
							{/each}
						</svg>
						<!-- 跟手 tooltip（HTML 浮层）；限宽并钉在卡片内，最左/最右的点也不会被裁出去 -->
						{#if hoverPt}
							<div
								class="pointer-events-none absolute z-10 w-max max-w-[70%] -translate-x-1/2 -translate-y-full rounded-lg border border-line/70 bg-panel/95 px-2.5 py-1.5 text-[11px] shadow-xl backdrop-blur"
								style="left: clamp(18%, {hoverPt.x / TREND_W * 100}%, 82%); top: {hoverPt.y / TREND_H * 100}%;"
							>
								<div class="font-mono text-mut2">{hoverPt.d.day.slice(5)}</div>
								<div class="font-mono font-semibold text-txt">{fmtDay(hoverPt.d.total)} tokens</div>
								<div class="text-mut">{hoverPt.d.reqs} 次请求</div>
							</div>
						{/if}
					</div>
					<!-- 日期轴（与折线点列对齐；30 日时抽稀显示） -->
					<div class="flex">
						{#each trendDays as d, i (d.day)}
							<span
								class="flex-1 text-center font-mono text-[9px] {d.day === data.token.today.day
									? 'text-acc'
									: hoverIdx === i ? 'text-txt' : 'text-mut2'}"
							>
								{trendRange === 30 ? i % 5 === 0 ? d.day.slice(8) : "" : d.day.slice(8)}
							</span>
						{/each}
					</div>
				</div>
		</div>
	</section>
	{/if}

	<!-- ── 区块 1.5：各项目简要阶段（里程碑完成度）── -->
	{#if data.projectStages.length}
		<section class="rounded-2xl border border-line bg-panel p-3.5 sm:p-5">
			<div class="mb-3 flex flex-wrap items-center gap-3">
				<h2 class="text-[15px] font-semibold text-txt">各项目阶段</h2>
				<span class="text-xs text-mut">按里程碑统计的简要进度 · 对照日 = 该对照一次出口标准</span>
				<a href="/roadmap" class="ml-auto text-xs text-acc/80 hover:text-acc">阶段图 →</a>
				<a href="/mindmap" class="text-xs text-acc/80 hover:text-acc">关系图 →</a>
			</div>
			<div class="space-y-3">
				{#each data.projectStages as proj (proj.repo)}
					<div class="rounded-xl border border-line bg-panel2/60 p-3">
						<div class="mb-1.5 flex items-center gap-2">
							<span class="text-[13px] font-medium text-txt">{proj.name}</span>
						</div>
						<div class="flex flex-wrap gap-1.5">
							{#each proj.stages as st (st.id)}
								{@const total = st.open + st.closed}
								{@const pct = total ? Math.round(st.closed / total * 100) : 0}
								<a
									href="/issues?state=all&milestone={st.id}"
									class="group min-w-[150px] flex-1 rounded-lg border border-line bg-panel px-2.5 py-1.5 transition-colors hover:border-acc/40"
									style={`border-left:3px solid ${st.state === "closed" ? "#34d399" : "var(--color-acc)"}`}
									title={st.title}
								>
									<div class="flex items-center justify-between gap-2">
										<span class="truncate text-[11px] font-medium text-txt2" title={st.title}>
											{st.state === "closed" ? "✓ " : ""}{st.title.slice(0, 18)}
										</span>
										<span class="shrink-0 font-mono text-[10px] text-mut2">{st.closed}/{total}</span>
									</div>
									<div class="mt-1 h-1 overflow-hidden rounded-full bg-white/5">
										<div
											class="h-full rounded-full {st.state === 'closed' ? 'bg-emerald-400/70' : 'bg-acc/80'}"
											style={`width:${pct}%`}
										></div>
									</div>
								</a>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/if}

	<!-- ── 区块 2：协作效能 ── -->
	<section class="rounded-2xl border border-line bg-panel p-3.5 sm:p-5">
		<div class="mb-3 flex flex-wrap items-center gap-3">
			<h2 class="text-[15px] font-semibold text-txt">协作效能</h2>
			<span class="text-xs text-mut">近 14 日新建 {totalCreated14} · 关闭 {totalClosed14}{totalClosed14 > totalCreated14 ? "（净消耗存量 ✓）" : ""}</span>
			<a href="/issues?state=all" class="ml-auto text-xs text-acc/80 hover:text-acc">全部工单 →</a>
		</div>
		<div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
			<div class="rounded-xl border border-line bg-panel2/60 p-4">
				<div class="mb-2 text-xs font-medium text-txt2">各角色在手单量（进行中口径）</div>
				<div class="space-y-1.5">
					{#each data.collab.roleCounts as r (r.role)}
						<a
							href="/issues?role={encodeURIComponent(r.role)}&state=open"
							class="flex items-center gap-2 text-[11px] hover:text-acc"
							title="查看 {r.role} 名下进行中的单"
						>
							<span class="w-10 shrink-0 text-txt2">{r.role}</span>

							<div
								class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/8"
							>
								<div
									class="h-full rounded-full {r.count / maxRoleCount >= 0.66
										? 'bg-red-400/70'
										: r.count / maxRoleCount >= 0.33 ? 'bg-amber-400/70' : 'bg-acc/60'}"
									style="width: {Math.max(3, r.count / maxRoleCount * 100)}%"
								></div>
							</div>
							<span class="w-8 shrink-0 text-right font-mono text-mut">{r.count}</span>
						</a>
					{/each}
					{#if data.collab.unassigned > 0}
						<a
							href="/issues?f=unassigned&state=open"
							class="flex items-center gap-2 text-[11px] text-mut2 hover:text-acc"
							title="查看无人认领的单"
						>
							<span class="w-10 shrink-0">未定</span>

							<div
								class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/8"
							>
								<div
									class="h-full rounded-full bg-mut2"
									style="width: {Math.max(3, data.collab.unassigned / maxRoleCount * 100)}%"
								></div>
							</div>
							<span class="w-8 shrink-0 text-right font-mono">{data.collab.unassigned}</span>
						</a>
					{/if}
				</div>
			</div>
			<div class="rounded-xl border border-line bg-panel2/60 p-4">
				<div class="mb-2 flex items-center justify-between text-xs font-medium text-txt2">
					<span>近 14 日 新建 / 关闭</span>
					<span class="flex items-center gap-2 text-[10px] font-normal text-mut2">
						<span class="flex items-center gap-1"><span class="size-1.5 rounded-full bg-acc"></span>新建</span>
						<span class="flex items-center gap-1"><span class="size-1.5 rounded-full bg-emerald-400"></span>关闭</span>
					</span>
				</div>
				<div class="flex h-24 items-end gap-0.5 sm:gap-1">
					{#each data.collab.created14 as c, i (i)}
						<div
							class="group flex min-w-0 flex-1 flex-col items-center justify-end gap-0.5"
							title="{data.token.days30[16 + i]?.day ?? ''}：新建 {c} · 关闭 {data.collab.closed14[i]}"
						>
							<div
								class="flex h-20 w-full items-end justify-center gap-px sm:gap-0.5"
							>
								<div
									class="w-1/2 rounded-t bg-acc/60"
									style="height: {c / maxFlow * 100}%"
								></div>

								<div
									class="w-1/2 rounded-t bg-emerald-400/60"
									style="height: {data.collab.closed14[i] / maxFlow * 100}%"
								></div>
							</div>
							<!-- 窄屏 14 个日期挤不下：只标奇数日 -->
								<span class="w-full truncate text-center font-mono text-[8px] text-mut2 max-sm:[&:nth-child(even)]:invisible">{data.token.days30[16 + i]?.day.slice(8) ?? ""}</span>
						</div>
					{/each}
				</div>
				<!-- 触控端看不了 title：图例下方补一行当天数字 -->

				<div
					class="mt-1 text-center text-[10px] text-mut2 [@media(hover:hover)]:hidden"
				>近 14 日新建 {totalCreated14} · 关闭 {totalClosed14}</div>
			</div>
		</div>
	</section>

	<!-- ── 区块 3：最近 15 条工单信息 ── -->
	<section class="rounded-2xl border border-line bg-panel p-3.5 sm:p-5">
		<div class="mb-3 flex flex-wrap items-center gap-3">
			<h2 class="text-[15px] font-semibold text-txt">最近工单</h2>
			<span class="text-xs text-mut">按最近更新显示最新 {data.recentIssues.length} 条</span>
			<div class="ml-auto flex items-center gap-2 text-xs">
				{#if data.user}
					<button
						type="button"
						class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-[12px] text-acc transition-colors hover:bg-acc/25"
						onclick={() => showNew = true}
					>+ 新建工单</button>
				{/if}
				<a
					href="/issues"
					class="rounded-md border border-line2 bg-panel2 px-3 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
				>全部工单 →</a>
				<a
					href="/board"
					class="rounded-md border border-line2 bg-panel2 px-3 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
				>看板 →</a>
			</div>
		</div>

		{#if !data.giteaOk}
			<div class="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-2.5 text-[13px] text-red-300">
				Gitea 工单源不可达，最近工单暂时为空。
			</div>
		{:else if data.recentIssues.length === 0}
			<div class="rounded-xl border border-line bg-panel2 px-4 py-10 text-center text-sm text-mut">暂无工单</div>
		{:else}
			<div class="divide-y divide-line/60 overflow-hidden rounded-xl border border-line bg-panel2/50">
				{#each data.recentIssues as it (it.repo + "#" + it.n)}
					<button
						type="button"
						class="flex w-full flex-wrap items-center gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-white/5"
						onclick={() => openIssue = { n: it.n, repo: it.repo }}
					>
						{#if display.showNumber}
							<span class="w-9 shrink-0 font-mono text-xs text-mut2">#{it.n}</span>
						{/if}
						<span class="shrink-0 fd-badge {BUCKET_STYLE[it.bucket] ?? BUCKET_STYLE['其他']}">
							<StateIcon bucket={it.bucket} />
							{it.bucket}
						</span>
						<!-- 手机端也给标题留最小宽度：否则标签少时（去重后）标签与标题同行，标题会被挤成一个词 -->
						<span class="issue-title min-w-[45vw] flex-1 truncate text-[13px] font-medium {it.state === 'closed' ? 'text-mut' : 'text-txt'} sm:min-w-[180px]">
							{@html renderTitle(it.title)}
						</span>
						<div class="flex flex-wrap items-center gap-1.5">
							{#if showProjectChip(it, data.aggregate)}
								<span class="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{it.project}</span>
							{/if}
							{#if showRoleChip(it, nameOf, display.showAssignee)}
								<span class="rounded border px-1.5 py-0.5 text-[10px] {roleStyle(it.role) || 'border-line2 bg-panel text-txt2'}">{it.role}</span>
							{/if}
							{#if display.showAssignee}
								{#each it.assignees as a, ai (ai)}
									<span class="rounded-full px-1.5 py-0.5 text-[10px] {roleStyle(nameOf(a), a) || 'bg-acc/10 text-acc/90'}" title="@{a}">@{nameOf(a)}</span>
								{/each}
							{/if}
							{#if it.overdue}
								<span class="rounded bg-red-400/20 px-1.5 py-0.5 text-[10px] text-red-300">超期</span>
							{:else if it.stale}
								<span class="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-300">停滞</span>
							{/if}
							{#if it.comments}
								<span class="text-[11px] text-mut2">💬 {it.comments}</span>
							{/if}
							{#if display.showAgo}
								<span class="w-16 shrink-0 text-right text-[11px] text-mut2">{fmtAgo(it.updated)}</span>
							{/if}
						</div>
					</button>
				{/each}
			</div>
		{/if}
	</section>
</div>

<!-- 套餐水位选择面板（点「套餐实时水位」标题打开；1~2 个，随账户保存） -->
{#if waterEdit}
	<button
		type="button"
		class="fixed inset-0 z-40 cursor-default bg-black/50"
		aria-label="关闭水位选择"
		onclick={() => waterEdit = false}
	></button>

	<div
		class="fixed left-1/2 top-20 z-50 w-[440px] max-w-[94vw] -translate-x-1/2 rounded-xl border border-line bg-panel p-4 shadow-2xl sm:top-24"
		role="dialog"
		aria-label="选择展示的套餐水位"
	>
		<div class="mb-1 flex items-center gap-2">
			<span class="text-[14px] font-semibold text-txt">选择展示的套餐水位</span>

			<span
				class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2"
			>已选 {waterSel.length} / 2</span>

			<button
				type="button"
				class="ml-auto text-mut2 hover:text-txt"
				onclick={() => waterEdit = false}
				aria-label="关闭"
			>✕</button>
		</div>
		<p class="mb-3 text-[11px] text-mut2">勾选 1~2 个套餐展示在总览页；点击「套餐实时水位」标题可随时改。选择随账户云端保存。</p>
		<div class="max-h-[50vh] space-y-1.5 overflow-y-auto">
			{#each poolGroups as g (g.key)}
				{@const on = waterSel.includes(g.key)}
				{@const full = !on && waterSel.length >= 2}
				<button
					type="button"
					disabled={full}
					class="flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors {on
						? 'border-acc/40 bg-acc/10'
						: full
							? 'cursor-not-allowed border-line bg-panel2/50 opacity-40'
							: 'border-line bg-panel2 hover:border-acc/30'}"
					onclick={() => toggleWater(g.key)}
				>
					<span class="flex size-4 shrink-0 items-center justify-center rounded border text-[10px] leading-none {on ? 'border-acc bg-acc text-bg' : 'border-line2 text-transparent'}">✓</span>
					<span class="min-w-0 flex-1">
						<span class="flex items-center gap-1.5">
							<span class={g.live ? 'text-emerald-400' : 'text-mut2'}>{g.live ? "●" : "○"}</span>
							<span class="truncate text-[13px] text-txt">{g.name}</span>
							{#if g.plan}
								<span class="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{g.plan}</span>
							{/if}
						</span>
						<span class="mt-0.5 block truncate text-[10px] text-mut2">
							{g.rows.map((r) => r.window || (r.name.includes("余额") ? "余额" : "额度")).join(" / ")}
							{#if g.rows[0]?.remaining !== null && g.rows[0]?.remaining !== undefined}
								· 余 {fmtNum(g.rows[0].remaining)} {g.rows[0].unit}
							{/if}
						</span>
					</span>
				</button>
			{/each}
		</div>
		<div class="mt-3 flex items-center justify-between">
			<span class="text-[10px] text-mut2">
				{rawSel.length === 0
					? "未手动选择，默认展示第一组"
					: waterSel.length === 1 ? "还可再选 1 个" : "已满 2 个，取消一个可换选"}
			</span>

			<button
				type="button"
				class="rounded-md bg-acc/85 px-4 py-1.5 text-[12px] font-medium text-bg hover:bg-acc"
				onclick={() => waterEdit = false}
			>完成</button>
		</div>
	</div>
{/if}

{#if showNew}
	<NewIssueModal
		project="all"
		projects={data.projects}
		projectLabel=""
		labels={data.labels}
		members={data.members}
		onClose={() => showNew = false}
		onCreated={(n, repo) => openIssue = { n, repo }}
	/>
{/if}

{#if openIssue !== null}
	<!-- 速8：抽屉（及其顶部的 marked+DOMPurify 包）首次打开才加载，五个主页面首屏不再背它 -->
	{#await import("#lib/components/IssueDrawer.svelte") then D}
		{@const Drawer = D.default}
		<Drawer
			number={openIssue.n}
			repo={openIssue.repo}
			pulse={issuePulse.id}
			project="all"
			loggedIn={!!data.user}
			isAdmin={data.user?.isAdmin}
			login={data.user?.login}
			labels={data.labels}
			members={data.members}
			onClose={closeDrawer}
			onSelect={(n, repo) => openIssue = { n, repo }}
			onActionDone={() => refreshAll()}
		/>
	{/await}
{/if}
