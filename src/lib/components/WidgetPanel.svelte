<script lang="ts">
	// ── 小组件悬浮面板：日报摘要 ──────────────────────────────────
	// 交互（复刻桌面小组件按钮）：hover 按钮显示，移开消失；
	// 点击固定（pinned），再次点击取消固定并关闭。
	// 完整日报/月报界面见 /token 页。水位分组与格式化收口在 $lib/pools。
	import { groupPools, fmtNum, pctColor, type Pool } from "#lib/pools.ts";
import { device } from "#lib/stores/device.svelte.ts";
import { page } from "$app/state";

	// 私有模式的游客拿不到汇总接口；公开模式的游客可以看
	const canFetch = $derived(!!page.data.user || !!page.data.publicAccess);

	let hoverOpen = $state(false);
	let pinned = $state(false);
	let loaded = $state(false);

	// outside-click：面板固定时点按钮与面板之外任何位置都收起（与通知铃一致）
	let btnEl: HTMLElement | undefined = $state();
	let panelEl: HTMLElement | undefined = $state();
	function onDocPointerDown(e: PointerEvent) {
		if (!(pinned || hoverOpen)) return;
		const t = e.target as Node | null;
		if (!t) return;
		if (btnEl?.contains(t) || panelEl?.contains(t)) return;
		pinned = false;
		hoverOpen = false;
	}

	// 手机端没有 hover：按钮点击即切换开合（pinned 充当开关），不走悬停逻辑
	let hideTimer: ReturnType<typeof setTimeout> | undefined;
	function enter() {
		if (device.mobile) return;
		if (hideTimer) clearTimeout(hideTimer);
		hoverOpen = true;
		void load();
	}
	function leave() {
		if (device.mobile) return;
		if (hideTimer) clearTimeout(hideTimer);
		hideTimer = setTimeout(() => (hoverOpen = false), 180);
	}
	function clickButton() {
		pinned = !pinned;
		if (pinned) {
			if (hideTimer) clearTimeout(hideTimer);
			hoverOpen = true;
		} else {
			hoverOpen = false;
		}
		void load();
	}

	interface SummaryData {
		updated: string;
		pools: Pool[];
		today: {
			day: string;
			total: number;
			reqs: number;
			providers: Array<{ name: string; total: number; reqs: number }>;
		};
		days: Array<{ day: string; total: number; reqs: number }>;
	}

	let summary = $state<SummaryData | null>(null);
	let error = $state("");

	const show = $derived(pinned || hoverOpen);

	async function load() {
		if (loaded) return;
		error = "";
		// 私有模式的游客：接口一律 401，直接给提示（不再显示成「接口数据异常」）
		if (!canFetch) {
			error = "登录后可查看 Token 消耗";
			return;
		}
		loaded = true;
		try {
			const s = await fetch("/api/summary").then((r) => r.json());
			// 形状校验：接口异常时按失败处理（重试），避免渲染期 undefined 崩溃
			if (!s || !Array.isArray(s.pools) || !s.today || !Array.isArray(s.today.providers)) {
				throw new Error("接口数据异常");
			}
			summary = s as SummaryData;
		} catch (e) {
			error = String(e).slice(0, 80);
			loaded = false;
		}
	}

	const poolGroups = $derived(groupPools(summary?.pools ?? []));
	const maxDaily = $derived(Math.max(1, ...(summary?.days ?? []).map((d) => d.total)));
</script>

<svelte:window onpointerdown={onDocPointerDown} />

<!-- 按钮 -->
<button
	type="button"
	bind:this={btnEl}
	class="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] transition-colors {pinned
		? 'bg-acc/12 text-acc'
		: 'text-txt2 hover:bg-white/5 hover:text-txt'}"
	onmouseenter={enter}
	onmouseleave={leave}
	onclick={clickButton}
	title="Token 消耗（悬停预览，点击固定）"
>
	<span class="sm:hidden" aria-hidden="true">▦</span>
	<span class="hidden sm:inline">▦ Token 消耗</span>
</button>

<!-- 悬浮面板：手机端占满 header 以下区域（顶栏按钮小，面板占近满屏更易读）。
     注意：header 带 backdrop-filter，会成为 fixed 子元素的包含块——所以只能用 top 定位，
     用 bottom 会相对 header 计算（PC 端 top-14 也是同一道理）。
     背景 98% 不透明：95% 时底下的大号粗体数字会透上来（毛玻璃压不住）。 -->
{#if show}
	<div
		bind:this={panelEl}
		class="{device.mobile
			? 'inset-x-2 top-[calc(100%+8px)] max-h-[calc(var(--ui-vh,100vh)-76px)]'
			: 'right-3 top-14 w-[370px] max-w-[92vw]'} fixed z-50 overflow-hidden rounded-2xl border border-line/70 bg-panel/[0.98] shadow-2xl"
		role="group"
		aria-label="Token 消耗小组件"
		onmouseenter={enter}
		onmouseleave={leave}
	>
		<div class="flex items-center gap-2 border-b border-line/60 px-4 py-2.5">
			<span class="text-[13px] font-semibold text-txt">Token 消耗 · 日报摘要</span>
			<a
				href="/token"
				class="ml-auto text-[11px] text-acc/80 hover:text-acc"
				title="查看完整日报"
				onclick={() => (pinned = false)}
			>完整日报 ↗</a>
		</div>

		<div class="max-h-[74vh] overflow-y-auto p-4">
			{#if error}
				<div class="text-xs text-red-300/80">{error}</div>
			{:else if !summary}
				<div class="py-8 text-center text-xs text-mut">加载中…</div>
			{:else if summary}

				<!-- 今日用量 -->
				<div class="mb-4">
					<div class="mb-2 flex items-baseline justify-between">
						<span class="text-[12px] font-medium text-txt2">今日用量 · {summary.today.day.slice(5)}</span>
						<span class="text-[10px] text-mut2">更新 {summary.updated.slice(11)}</span>
					</div>
					<div class="grid grid-cols-2 gap-2">
						<div class="rounded-lg bg-panel2/80 p-2.5">
							<div class="text-[10px] text-mut">Token 总量</div>
							<div class="font-mono text-lg font-semibold text-txt"> {fmtNum(summary.today.total)}</div>
						</div>
						<div class="rounded-lg bg-panel2/80 p-2.5">
							<div class="text-[10px] text-mut">请求数</div>
							<div class="font-mono text-lg font-semibold text-txt"> {fmtNum(summary.today.reqs)}</div>
						</div>
					</div>
					<div class="mt-2 space-y-1.5">
						{#each (summary.today?.providers ?? []).slice(0, 4) as pr}
							{@const pct = summary.today.total > 0 ? (pr.total / summary.today.total) * 100 : 0}
							<div class="flex items-center gap-2 text-[11px]">
								<span class="w-16 min-w-0 shrink-0 truncate text-txt2" title={pr.name}>{pr.name}</span>
								<div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-panel2">
									<div class="h-full rounded-full bg-acc/70" style="width: {Math.max(3, pct)}%"></div>
								</div>
								<span class="w-16 shrink-0 text-right font-mono whitespace-nowrap text-mut"> {fmtNum(pr.total)}</span>
							</div>
						{/each}
					</div>
				</div>

				<!-- 套餐水位（GLM 合并；千问并入余额区，排 DeepSeek 旁） -->
				<div class="space-y-2">
					{#each poolGroups as g (g.key)}
						{@const isBalanceCard = g.rows.every((p) => p.key.startsWith("ds:") || p.key === "qwen")}
						<div class="rounded-xl border border-line/60 bg-panel2/60 p-3">
							<div class="mb-1.5 flex items-center gap-1.5">
								<span
									class="size-1.5 rounded-full {g.live
										? 'bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.8)]'
										: 'bg-mut2'}"
								></span>
								<span class="truncate text-[12px] font-medium text-txt">{g.name}</span>
								{#if g.plan}
									<span class="rounded border border-line2 bg-panel2 px-1 py-0.5 text-[10px] text-mut">{g.plan}</span>
								{/if}
							</div>
							{#if g.error}
								<div class="text-[11px] text-red-300/80">查询失败：{g.error}</div>
							{:else if isBalanceCard}
								<!-- 余额式展示（DeepSeek / 千问 Essential） -->
								<div class="space-y-1">
									{#each g.rows as p (p.key)}
										<div class="flex items-baseline justify-between text-[11px]">
											<span class="truncate text-txt2">{p.name.replace("（快照）", "")}</span>
											<span class="font-mono whitespace-nowrap text-txt"
												>余  {fmtNum(p.remaining)} {p.unit}</span
											>
										</div>
									{/each}
								</div>
							{:else}
								<div class="space-y-2">
									{#each g.rows as p (p.key)}
										<div>
											<div class="mb-0.5 flex items-baseline justify-between text-[10px] text-mut">
												<span class="text-txt2">{p.window ?? p.name}</span>
												<span class="font-mono whitespace-nowrap {p.pct !== null && p.pct !== undefined
													? p.pct >= 80
														? 'text-red-300'
														: p.pct >= 50
															? 'text-amber-300'
															: 'text-acc'
													: 'text-mut'}">
													{p.pct !== null && p.pct !== undefined
														? `${p.pct.toFixed(1)}% · 余 ${fmtNum(p.remaining)}`
														: `${fmtNum(p.remaining)} ${p.unit}`}
												</span>
											</div>
											{#if p.pct !== null && p.pct !== undefined}
												<div class="h-1.5 overflow-hidden rounded-full bg-panel2">
													<div
														class="h-full rounded-full {pctColor(p.pct)}"
														style="width: {Math.min(100, Math.max(2, p.pct))}%"
													></div>
												</div>
											{/if}
										</div>
									{/each}
								</div>
							{/if}
						</div>
					{/each}
				</div>

				<!-- 每日趋势（横条进度条列表） -->
				<div class="mt-4">
					<div class="mb-2 text-[12px] font-medium text-txt2">每日趋势 · 近 14 日</div>
					<div class="space-y-1">
						{#each summary.days as d (d.day)}
							<div class="flex items-center gap-2">
								<span class="w-10 shrink-0 font-mono text-[10px] text-mut2">{d.day.slice(5)}</span>
								<div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-panel2">
									<div
										class="h-full rounded-full bg-acc/60"
										style="width: {(d.total / maxDaily) * 100}%"
									></div>
								</div>
								<span class="w-14 shrink-0 text-right font-mono text-[10px] whitespace-nowrap text-mut"
									> {fmtNum(d.total)}</span
								>
							</div>
						{/each}
							</div>
						</div>
				{/if}
			</div>
		</div>
{/if}
