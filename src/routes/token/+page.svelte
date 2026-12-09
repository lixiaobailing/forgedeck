<script lang="ts">
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	type Tab = "日报" | "月报";
	let tab = $state<Tab>("日报");

	// 日报：月份与日期选择
	const months = $derived(data.months);
	let curMonth = $state("");
	let curFile = $state("");
	let reportLoading = $state(false);
	let reportError = $state("");

	// 安1：日报/月报用「沙箱 iframe + 独立视图端点」渲染。此前是 fetch 原文 + srcdoc——
	// srcdoc 文档继承父页 CSP，逼得 /token 整页放开 script-src；改 src 直连
	// /api/reports/view（响应自带 sandbox CSP，不透明源）后，/token 回到严格版。
	let reportSrc = $state("");
	let monthlySrc = $state("");

	$effect(() => {
		// 数据到达后默认选最新一天
		if (!curMonth && months.length) {
			curMonth = months[0].month;
			curFile = months[0].files[months[0].files.length - 1];
		}
	});

	function pickMonth(m: string) {
		curMonth = m;
		const hit = months.find((x) => x.month === m);
		curFile = hit ? hit.files[hit.files.length - 1] : "";
	}

	// 选中日报变化 → 换 iframe 地址（onload 后清 loading）
	$effect(() => {
		if (!curMonth || !curFile) return;
		reportLoading = true;
		reportError = "";
		reportSrc = `/api/reports/view?m=${encodeURIComponent(curMonth)}&f=${encodeURIComponent(curFile)}`;
	});

	// ── 全月日历（含无日报日期）+ 用量着色 ──
	const dayTotals = $derived(data.dayTotals as Record<string, number>);
	const maxMonthTotal = $derived.by(() => {
		if (!curMonth) return 1;
		return Math.max(
			1,
			...Object.entries(dayTotals)
				.filter(([day]) => day.startsWith(curMonth))
				.map(([, v]) => v)
		);
	});
	interface CalDay {
		day: string; // YYYY-MM-DD
		dayNum: number;
		hasReport: boolean;
		total: number;
	}
	const monthDayList = $derived.by(() => {
		if (!curMonth) return [] as CalDay[];
		const [y, m] = curMonth.split("-").map(Number);
		const daysInMonth = new Date(y, m, 0).getDate();
		const withReport = new Set(
			(months.find((x) => x.month === curMonth)?.files ?? []).map((f) => f.replace(".html", ""))
		);
		const out: CalDay[] = [];
		for (let i = 1; i <= daysInMonth; i += 1) {
			const day = `${curMonth}-${String(i).padStart(2, "0")}`;
			out.push({ day, dayNum: i, hasReport: withReport.has(day), total: dayTotals[day] ?? 0 });
		}
		return out;
	});
	// 用量深浅蓝（相对当月最大值分四档；无日报的日期灰色）
	function heatTone(day: string, hasReport: boolean): string {
		if (!hasReport) return "border-transparent bg-panel2/40 text-mut2";
		const t = dayTotals[day] ?? 0;
		if (t <= 0) return "border-line2 bg-panel2/70 text-mut";
		const ratio = t / (maxMonthTotal || 1);
		if (ratio >= 0.75) return "border-acc/60 bg-acc/70 text-bg font-medium";
		if (ratio >= 0.5) return "border-acc/50 bg-acc/45 text-txt";
		if (ratio >= 0.25) return "border-acc/35 bg-acc/25 text-txt";
		return "border-acc/25 bg-acc/12 text-txt2";
	}

	// 月报：月份选择 + 月报原文件内嵌
	let monthlyTab = $state("");
	const monthlyOptions = $derived(months.filter((m) => m.monthlyFile).map((m) => m.month));

	let monthlyLoading = $state(false);
	let monthlyError = $state("");

	$effect(() => {
		if (tab !== "月报") return;
		if (!monthlyTab && monthlyOptions.length) monthlyTab = monthlyOptions[0];
		if (!monthlyTab) return;
		const hit = months.find((x) => x.month === monthlyTab);
		if (!hit?.monthlyFile) return;
		monthlyLoading = true;
		monthlyError = "";
		monthlySrc = `/api/reports/view?m=${encodeURIComponent(monthlyTab)}&f=${encodeURIComponent(hit.monthlyFile)}`;
	});

	function fmt(n: number | null | undefined): string {
		if (n === null || n === undefined) return "—";
		if (n >= 1e8) return (n / 1e8).toFixed(2) + " 亿";
		if (n >= 1e4) return (n / 1e4).toFixed(1) + " 万";
		return n.toLocaleString("zh-CN");
	}

	// ── 工单成本排行（issue_rollup 只读快照；无数据时整块隐藏）──
	interface CostRow {
		repo: string;
		n: number;
		title: string;
		bucket: string;
		state: string;
		total: number;
		input: number;
		cache_read: number;
		output: number;
		reqs: number;
		life_min: number;
		queue_min: number;
		exec_min: number;
		active_min: number;
		idle_pct: number;
		sessions: number;
		reworks?: number;
		rework_tokens?: number;
		rework_min?: number;
	}
	const fmtMin = (m: number | null | undefined) => {
		if (!m || m <= 0) return "—";
		if (m < 60) return Math.round(m) + "m";
		return Math.floor(m / 60) + "h" + String(Math.round(m % 60)).padStart(2, "0") + "m";
	};
	const costRows = $derived((data.costs ?? []) as CostRow[]);
	const costMeta = $derived(data.costMeta ?? null);
	// 异常检测：Token 总量 ≥ 有消耗工单中位数的 3 倍 → 标红（找瓶颈用，不是 KPI）
	const costMedian = $derived.by(() => {
		const ts = costRows.filter((c) => c.total > 0).map((c) => c.total).sort((a, b) => a - b);
		if (!ts.length) return 0;
		const mid = Math.floor(ts.length / 2);
		return ts.length % 2 ? ts[mid] : (ts[mid - 1] + ts[mid]) / 2;
	});
	const isOutlier = (c: CostRow) => costMedian > 0 && c.total >= costMedian * 3;
	const costBudgets = $derived((data.costBudgets ?? {}) as Record<string, number>);
</script>

<svelte:head>
	<title>ForgeDeck · Token 消耗</title>
</svelte:head>

<div class="mb-4 flex flex-wrap items-center gap-3">
	<h2 class="text-[17px] font-semibold">Token 消耗</h2>
	<div class="flex items-center gap-1">
		{#if tab === "日报"}
			<button
				type="button"
				class="rounded-full border border-line2 bg-panel px-4 py-1 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
				onclick={() => (tab = "月报")}
			>
				查看月报
			</button>
			{:else}
				<button
					type="button"
					class="rounded-full border border-line2 bg-panel px-4 py-1 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
					onclick={() => (tab = "日报")}
				>
					返回日报
				</button>
			{/if}
		</div>
	</div>

	{#if costRows.length}
		<section class="mb-5 rounded-xl border border-line bg-panel p-4">
			<div class="mb-2 flex flex-wrap items-center gap-2">
				<h3 class="text-[15px] font-semibold">工单成本排行</h3>
				<span class="text-[11px] text-mut2">
					近 {costMeta?.window_days ?? 30} 天 AI 会话按单归集（会话参与多单时消耗按单均分）· {costMeta?.computed_at ?? "—"} 计算
				</span>
				{#if costMeta}
					<span class="ml-auto text-[11px] text-mut2">
						归集 {fmt(costMeta.assigned_tokens ?? 0)}{costMeta.rework_tokens ? " · 其中返工 " + fmt(costMeta.rework_tokens) : ""} · 未归属 {fmt(costMeta.unassigned_project_tokens ?? 0)} · 平台及其它 {fmt(costMeta.platform_other_tokens ?? 0)}
					</span>
				{/if}
			</div>
			<div class="overflow-x-auto">
				<table class="w-full min-w-[820px] border-collapse text-[12px]">
					<thead>
						<tr class="border-b border-line text-left text-mut2">
							<th class="py-1.5 pr-2 font-normal">工单</th>
							<th class="py-1.5 pr-2 text-right font-normal">Token 总</th>
							<th class="py-1.5 pr-2 text-right font-normal">输入 / 缓存读</th>
							<th class="py-1.5 pr-2 text-right font-normal">请求</th>
							<th class="py-1.5 pr-2 text-right font-normal">生命周期</th>
							<th class="py-1.5 pr-2 text-right font-normal">排队</th>
							<th class="py-1.5 pr-2 text-right font-normal">执行</th>
							<th class="py-1.5 pr-2 text-right font-normal">模型活跃</th>
							<th class="py-1.5 pr-2 text-right font-normal">空转比</th>
							<th class="py-1.5 pr-2 text-right font-normal" title="最后一次打回之后重做的 Token（均摊口径）">返工</th>
							<th class="py-1.5 text-right font-normal">预算</th>
						</tr>
					</thead>
					<tbody>
						{#each costRows as c (c.repo + "#" + c.n)}
							{@const bkey = c.repo + "#" + c.n}
							{@const budget = costBudgets[bkey]}
							{@const over = budget != null && c.total > budget}
							<tr class="border-b border-line/40 last:border-b-0">
								<td class="py-1.5 pr-2">
									<a class="text-acc/90 hover:underline" href={"/issues?issue=" + c.n + "&repo=" + encodeURIComponent(c.repo)}>
										<span class="font-mono text-[11px]">{c.repo.split("/")[1] ?? c.repo}#{c.n}</span>
										<span class="ml-1 text-txt2">{c.title}</span>
										{#if isOutlier(c)}
											<span class="ml-1 rounded bg-red-400/20 px-1 py-0.5 text-[10px] text-red-300" title="Token 总量 ≥ 同类中位数的 3 倍">异常偏高</span>
										{/if}
									</a>
								</td>
								<td class="py-1.5 pr-2 text-right font-mono {over ? "font-semibold text-red-300" : ""}">{fmt(c.total)}</td>
								<td class="py-1.5 pr-2 text-right font-mono text-mut2">{fmt(c.input)} / {fmt(c.cache_read)}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{c.reqs}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{fmtMin(c.life_min)}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{fmtMin(c.queue_min)}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{fmtMin(c.exec_min)}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{fmtMin(c.active_min)}</td>
								<td class="py-1.5 pr-2 text-right font-mono">{c.exec_min > 0 ? Math.round(c.idle_pct * 100) + "%" : "—"}</td>
								<td class="py-1.5 pr-2 text-right font-mono {c.reworks ? "text-amber-300/90" : "text-mut2"}" title={c.reworks ? "打回 " + c.reworks + " 次，重做消耗 " + fmt(c.rework_tokens ?? 0) + " / 活跃 " + fmtMin(c.rework_min) : "无打回"}>
									{c.reworks ? fmt(c.rework_tokens ?? 0) : "—"}
								</td>
								<td class="py-1.5 text-right font-mono {over ? "text-red-300" : budget != null ? "text-mut2" : "text-mut2/50"}">
									{budget != null ? fmt(budget) + (over ? " ⚠超" : "") : "—"}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</section>
	{/if}

		{#if tab === "日报"}
		{#if months.length === 0}
			<div class="rounded-xl border border-line bg-panel px-4 py-10 text-center text-sm text-mut">
				日报归档不可达（等待每日 00:05 同步或目录为空）
			</div>
		{:else}
			<div class="mb-3 flex flex-wrap items-center gap-1.5">
				<div class="flex max-w-full gap-1.5 overflow-x-auto pb-1">
					{#each months as m (m.month)}
						<button
							type="button"
							class="shrink-0 rounded-full border px-3 py-1 text-xs transition-colors {curMonth === m.month
								? 'border-acc/40 bg-acc/15 text-acc'
								: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
							onclick={() => pickMonth(m.month)}
						>
							{m.month}
						</button>
					{/each}
				</div>
				{#if curMonth && data.monthStats?.[curMonth]}
					<span class="w-full rounded border border-emerald-400/25 bg-emerald-400/10 px-2 py-1 text-[11px] text-emerald-300 sm:w-auto sm:ml-auto" title="缓存命中的输入不重复计费">
						{curMonth} 缓存命中 {data.monthStats[curMonth].rate}% · 节省 {fmt(data.monthStats[curMonth].saved)} tokens
					</span>
				{/if}
			</div>
	<!-- 日期网格：PC 11 列（每行 10 天，第 11 列留给 31 号）；手机 7 列自然流式（格子够大，好点按）。
	     显式定位用 CSS 变量 --r/--c 给出，仅在 sm 以上生效（见文件底部 <style>） -->
	<div class="day-grid grid grid-cols-7 gap-1.5 sm:max-w-3xl sm:grid-cols-11">
		{#each monthDayList as d (d.day)}
			{@const f = d.day + ".html"}
			{@const tone = heatTone(d.day, d.hasReport)}
			<button
				type="button"
				class="day-cell rounded-md border py-1.5 text-center text-xs transition-colors {curFile === f
					? 'ring-2 ring-acc/60 font-medium'
					: 'hover:border-line2'} {tone}"
				style={d.dayNum === 31
					? "--r: 3; --c: 11;"
					: `--r: ${Math.ceil(d.dayNum / 10)}; --c: ${(d.dayNum - 1) % 10 + 1};`}
				title={d.total > 0
					? `${d.day} · ${fmt(d.total)} tokens${d.hasReport ? "" : " · 无日报"}`
					: `${d.day} · 无用量记录`}
				onclick={() => {
					if (d.hasReport) curFile = f;
				}}
				disabled={!d.hasReport}
			>
				{d.dayNum}
			</button>
		{/each}
		{#if monthDayList.length <= 30}
			<div class="day-cell hidden rounded-md border border-transparent py-1.5 sm:block" style="--r: 1; --c: 11;"></div>
			<div class="day-cell hidden rounded-md border border-transparent py-1.5 sm:block" style="--r: 2; --c: 11;"></div>
		{/if}
	</div>
		<div class="mb-4 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-mut2">
			<span>用量：</span>
			<span class="rounded bg-panel2/40 px-1.5 py-0.5">无</span>
			<span class="rounded bg-acc/12 px-1.5 py-0.5">少</span>
			<span class="rounded bg-acc/25 px-1.5 py-0.5">中</span>
			<span class="rounded bg-acc/45 px-1.5 py-0.5">多</span>
			<span class="rounded bg-acc/70 px-1.5 py-0.5 text-bg">高峰</span>
			<span class="basis-full sm:basis-auto sm:ml-2">数据来自 NAS 上的日报副本（随本机日报刷新自动同步，每日 00:05 兜底），本机关机后仍可查看历史。</span>
		</div>
		{#if reportError}
			<div class="rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-300">
				日报加载失败：{reportError}
			</div>
		{:else if reportLoading}
			<div class="rounded-xl border border-line bg-panel px-4 py-16 text-center text-sm text-mut">
				加载中…
			</div>
		{/if}
		<!-- 日报正文：sandbox iframe 直连 /api/reports/view（allow-scripts，无同源；
		     文档自带 sandbox CSP，脚本拿不到门户 Cookie/接口——复审 P0-2 + 安1） -->
		{#if reportSrc}
			<iframe
				sandbox="allow-scripts"
				src={reportSrc}
				title="日报内容"
				class="mt-2 w-full rounded-lg border border-line bg-[#0b0d10]"
				style="height: min(78vh, 1400px);"
				onload={() => (reportLoading = false)}
			></iframe>
		{/if}
	{/if}
{:else}
	<div class="mb-3 flex flex-wrap items-center gap-1.5">
		{#each monthlyOptions as m (m)}			<button
				type="button"
				class="rounded-full border px-3 py-1 text-xs transition-colors {monthlyTab === m
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
				onclick={() => (monthlyTab = m)}
			>
				{m}
			</button>
		{/each}
	</div>
	{#if monthlyOptions.length === 0}
		<div class="rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-10 text-center text-sm text-amber-300">
			尚无月报文件（每月末日报任务生成，如 2026-11-月报.html）
		</div>
	{:else if monthlyError}
		<div class="rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-300">
			月报加载失败：{monthlyError}
		</div>
	{:else if monthlyLoading}
		<div class="rounded-xl border border-line bg-panel px-4 py-16 text-center text-sm text-mut">加载中…</div>
	{/if}
	<!-- 月报正文：同一沙箱策略 -->
	{#if monthlySrc}
		<iframe
			sandbox="allow-scripts"
			src={monthlySrc}
			title="月报内容"
			class="mt-2 w-full rounded-lg border border-line bg-[#0b0d10]"
			style="height: min(78vh, 1400px);"
			onload={() => (monthlyLoading = false)}
		></iframe>
	{/if}
{/if}

<style>
	/* 日期网格：手机 7 列自然流式；sm 以上用 --r/--c 显式定位成「每行 10 天 + 第 11 列留 31 号」 */
	@media (min-width: 640px) {
		.day-cell {
			grid-row: var(--r);
			grid-column: var(--c);
		}
	}
</style>
