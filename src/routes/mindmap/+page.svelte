<script lang="ts">
	// ── 已完成工单关系图（知识图谱）────────────────────────────────
	// 节点 = 已完成工单；边 = 正文 #引用（双向合并去重）。
	// 力导向布局（无外部依赖：纯 SVG + 简单物理模拟，每次 load 后迭代收敛）；
	// 交互：拖节点 / 悬停高亮邻接边与节点 / 点节点开抽屉 / 按仓库与角色筛选 / 缩放平移。
	import { refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import type { PageProps } from "./$types";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { fmtCompact as fmtTok } from "#lib/format.ts";
	import { ROLES as ROLES_CORE } from "#lib/constants.ts";
	import { BUCKET_STYLE } from "#lib/buckets.ts";

	let { data }: PageProps = $props();

	const projectId = $derived(page.url.searchParams.get("project") ?? "all");
	const repoShort = (r: string) => r.split("/")[1] ?? r;

	interface Node {
		key: string;
		n: number;
		repo: string;
		title: string;
		bucket: string;
		role: string;
		assignees: string[];
		milestoneTitle: string;
		updated: string;
		cost: number;
		// 布局状态（本地，不落库）
		x: number;
		y: number;
		vx: number;
		vy: number;
		degree: number;
	}

	const allNodes = $derived(data.nodes as Node[]);
	const edgeList = $derived(data.edges);

	// ── 筛选：仓库（聚合视图）+ 角色 ──
	let filterRepo = $state("");
	let filterRole = $state("全部");
	const repoOptions = $derived([...new Set(allNodes.map((n) => n.repo))]);
	const ROLES = ["全部", ...ROLES_CORE] as const;
	const visibleNodes = $derived.by(() => {
		let list = allNodes;
		if (filterRepo) list = list.filter((n) => n.repo === filterRepo);
		if (filterRole !== "全部") list = list.filter((n) => n.role === filterRole);
		return list;
	});
	const visibleKeys = $derived(new Set(visibleNodes.map((n) => n.key)));
	const visibleEdges = $derived(edgeList.filter((e) => visibleKeys.has(e.from) && visibleKeys.has(e.to)));

	// ── 力导向布局：固定迭代次数（响应快、结果稳定），按度数定卡片宽度 ──
	// 画布尺寸 = 顶栏以下可用区域的实测值（ResizeObserver），viewBox / 指针换算直接跟随；
	// 力导向边界用防抖后的 simW/simH——拖窗口时连续 resize 只重排一次。
	let W = $state(2150);
	let H = $state(1400);
	let simW = $state(2150);
	let simH = $state(1400);
	const NODE_GAP = 12; // 卡片间距
	const nodeWidth = (n: Node) => 128 + Math.min(60, n.degree * 8);
	const nodeHeight = () => 52;
	// 布局缓存：签名 = 节点键集合 + 边数。派生会在水合与筛选变化时反复执行，
	// 300 轮斥力迭代 × N² 很贵——同样的图不重算（拖动改位置直接落在缓存对象上，保持语义）。
	let layoutCache: { sig: string; result: { nodes: Node[]; edges: Array<{ a: Node; b: Node }> } | null } = {
		sig: "",
		result: null
	};
	/** 节点键的确定散列：碰撞抖动用它，去掉 Math.random（服务端与客户端布局必须一致） */
	const keyHash = (s: string): number => {
		let h = 0;
		for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
		return h;
	};
	// 数据或筛选变化 → 重新布局
	const layout = $derived.by(() => {
		const sig =
			visibleNodes.map((n) => n.key).join(",") +
			"|" +
			visibleEdges.map((e) => e.from + ">" + e.to).join(",") +
			"|" +
			data.project.id +
			"|" +
			simW + "x" + simH;
		if (layoutCache.result && layoutCache.sig === sig) return layoutCache.result;
		const nodes = visibleNodes.map((n) => ({ ...n, x: 0, y: 0, vx: 0, vy: 0, degree: 0 }));
		const byKey = new Map(nodes.map((n) => [n.key, n] as const));
		const edges = visibleEdges
			.map((e) => ({ a: byKey.get(e.from), b: byKey.get(e.to) }))
			.filter((e): e is { a: Node; b: Node } => !!e.a && !!e.b);
		for (const e of edges) {
			e.a.degree += 1;
			e.b.degree += 1;
		}
		// 初始：按仓库分列的网格摆放（比随机初始化收敛更稳、更美观）
		const repos = [...new Set(nodes.map((n) => n.repo))];
		let seedIdx = 0;
		for (const r of repos) {
			const group = nodes.filter((n) => n.repo === r);
			const perRow = Math.max(4, Math.ceil(Math.sqrt(group.length)));
			group.forEach((n, i) => {
				n.x = simW * 0.15 + ((seedIdx % 4) + (i % perRow) * 0.6) * (simW / 4) + (i % 2) * 40;
				n.y = 60 + Math.floor(i / perRow) * 90 + (seedIdx % 3) * 50;
			});
			seedIdx += 1;
		}
		// 迭代：斥力（库仑）+ 引力（边，胡克）+ 向心（防止飘出画布）
		const ITER = 300;
		const REPULSE = 60000; // 卡片大，斥力加大（画布同步放大，允许用户缩放看细节）
		const SPRING = 0.015;
		const SPRING_LEN = 240;
		const CENTER = 0.004;
		const DAMP = 0.82;
		const clamp = (n: Node) => {
			n.x = Math.max(90, Math.min(simW - 90, n.x));
			n.y = Math.max(44, Math.min(simH - 44, n.y));
		};
		for (let it = 0; it < ITER; it++) {
			for (let i = 0; i < nodes.length; i++) {
				const a = nodes[i];
				for (let j = i + 1; j < nodes.length; j++) {
					const b = nodes[j];
					let dx = a.x - b.x;
					let dy = a.y - b.y;
					let d2 = dx * dx + dy * dy;
					if (d2 < 1) {
						const ang = (keyHash(a.key + "|" + b.key) % 628) / 100;
						dx = Math.cos(ang) * 2;
						dy = Math.sin(ang) * 2;
						d2 = 4;
					}
					const d = Math.sqrt(d2);
					// 斥力按度数放大（枢纽节点占更大空间）
					const f = (REPULSE * (1 + Math.min(4, (a.degree + b.degree) * 0.25))) / d2;
					const fx = (dx / d) * f;
					const fy = (dy / d) * f;
					a.vx += fx;
					a.vy += fy;
					b.vx -= fx;
					b.vy -= fy;
				}
			}
			for (const e of edges) {
				const dx = e.b.x - e.a.x;
				const dy = e.b.y - e.a.y;
				const d = Math.max(1, Math.hypot(dx, dy));
				const f = SPRING * (d - SPRING_LEN);
				const fx = (dx / d) * f;
				const fy = (dy / d) * f;
				e.a.vx += fx;
				e.a.vy += fy;
				e.b.vx -= fx;
				e.b.vy -= fy;
			}
			for (const n of nodes) {
				n.vx += (simW / 2 - n.x) * CENTER;
				n.vy += (simH / 2 - n.y) * CENTER;
				n.vx *= DAMP;
				n.vy *= DAMP;
				n.x += Math.max(-24, Math.min(24, n.vx));
				n.y += Math.max(-24, Math.min(24, n.vy));
				clamp(n);
			}
		}
		// 矩形碰撞松弛：卡片是长方形，力迭代后仍会重叠——
		// 反复把重叠的卡片沿最小重叠轴推开，直到无重叠或达到轮数上限
		const halfW = (n: Node) => nodeWidth(n) / 2 + NODE_GAP;
		const halfH = () => nodeHeight() / 2 + NODE_GAP;
		for (let pass = 0; pass < 300; pass++) {
			let moved = false;
			for (let i = 0; i < nodes.length; i++) {
				for (let j = i + 1; j < nodes.length; j++) {
					const a = nodes[i];
					const b = nodes[j];
					const ox = halfW(a) + halfW(b) - Math.abs(a.x - b.x);
					const oy = halfH() + halfH() - Math.abs(a.y - b.y);
					if (ox > 0 && oy > 0) {
						moved = true;
						if (ox < oy) {
							const s = (a.x < b.x ? -1 : 1) * (ox / 2);
							a.x += s;
							b.x -= s;
						} else {
							const s = (a.y < b.y ? -1 : 1) * (oy / 2);
							a.y += s;
							b.y -= s;
						}
					}
				}
			}
			if (!moved) break;
			// 边界钳制（推挤可能把卡片推出画布）
			for (const n of nodes) clamp(n);
		}
		const result = { nodes, edges };
		layoutCache = { sig, result };
		return result;
	});

	// ── 视口变换：缩放（滚轮）+ 平移（空白处拖动）──
	let scale = $state(1);
	let tx = $state(0);
	let ty = $state(0);
	function onWheel(e: WheelEvent) {
		e.preventDefault();
		const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
		const mx = ((e.clientX - rect.left) / rect.width) * W;
		const my = ((e.clientY - rect.top) / rect.height) * H;
		const k = e.deltaY < 0 ? 1.12 : 1 / 1.12;
		const next = Math.max(0.35, Math.min(3, scale * k));
		// 缩放围绕鼠标位置
		tx = mx - ((mx - tx) * next) / scale;
		ty = my - ((my - ty) * next) / scale;
		scale = next;
	}
	let panning = $state<{ sx: number; sy: number; tx: number; ty: number } | null>(null);
	function onBgDown(e: PointerEvent) {
		if ((e.target as Element).closest("[data-node]")) return;
		panning = { sx: e.clientX, sy: e.clientY, tx, ty };
	}
	function onBgMove(e: PointerEvent) {
		if (!panning) return;
		const rect = svgEl?.getBoundingClientRect();
		if (!rect) return;
		tx = panning.tx + ((e.clientX - panning.sx) / rect.width) * W;
		ty = panning.ty + ((e.clientY - panning.sy) / rect.height) * H;
	}
	function onBgUp() {
		panning = null;
	}
	function resetView() {
		scale = 1;
		tx = 0;
		ty = 0;
	}

	// ── 拖节点 ──
	let dragNode = $state<{ key: string; dx: number; dy: number } | null>(null);
	function onNodeDown(e: PointerEvent, n: Node, w = 0, h = 0) {
		e.stopPropagation();
		const rect = svgEl?.getBoundingClientRect();
		if (!rect) return;
		const mx = ((e.clientX - rect.left) / rect.width) * W;
		const my = ((e.clientY - rect.top) / rect.height) * H;
		dragNode = { key: n.key, dx: mx - n.x, dy: my - n.y };
	}
	function onNodeMove(e: PointerEvent) {
		if (!dragNode || !svgEl) return;
		const rect = svgEl.getBoundingClientRect();
		const mx = ((e.clientX - rect.left) / rect.width) * W;
		const my = ((e.clientY - rect.top) / rect.height) * H;
		const n = layout.nodes.find((x) => x.key === dragNode!.key);
		if (n) {
			n.x = Math.max(40, Math.min(W - 40, (mx - dragNode.dx) / scale + tx / scale));
			n.y = Math.max(30, Math.min(H - 30, (my - dragNode.dy) / scale + ty / scale));
		}
	}
	function onNodeUp() {
		dragNode = null;
	}

	// ── 悬停 / 查找定位：焦点节点的邻接高亮 ──
	// 焦点 = 悬停的节点；没有悬停时用「查找定位」选中的节点（保持高亮，方便对照着找关系）
	let hoverKey = $state("");
	let svgEl: SVGSVGElement | undefined = $state();
	let canvasEl: HTMLDivElement | undefined = $state();
	// 画布实测尺寸（viewBox / 指针换算跟随容器）
	$effect(() => {
		if (!canvasEl) return;
		const ro = new ResizeObserver((entries) => {
			for (const en of entries) {
				const cw = Math.max(480, Math.round(en.contentRect.width));
				const ch = Math.max(360, Math.round(en.contentRect.height));
				if (Math.abs(cw - W) > 1 || Math.abs(ch - H) > 1) {
					W = cw;
					H = ch;
				}
			}
		});
		ro.observe(canvasEl);
		return () => ro.disconnect();
	});
	// 重排防抖：窗口边缘拖动时 250ms 内的连续变化只重算一次力导向
	$effect(() => {
		const w = W;
		const h = H;
		const t = setTimeout(() => {
			simW = w;
			simH = h;
		}, 250);
		return () => clearTimeout(t);
	});
	const adj = $derived.by(() => {
		const focus = hoverKey || locateKey;
		if (!focus) return null;
		const set = new Set<string>([focus]);
		for (const e of visibleEdges) {
			if (e.from === focus) set.add(e.to);
			if (e.to === focus) set.add(e.from);
		}
		return set;
	});
	// 悬停时邻接边加亮：边的端点是否在邻接集里
	const edgeHot = (e: { from: string; to: string }) => (adj ? adj.has(e.from) && adj.has(e.to) : false);
	const nodeDim = (key: string) => (adj ? !adj.has(key) : false);

	// ── 查找定位：#编号 或 标题片段 → 选中节点居中并保持高亮 ──
	let locateKey = $state("");
	let searchQ = $state("");
	let searchOpen = $state(false);
	const searchMatches = $derived.by(() => {
		const q = searchQ.trim().toLowerCase().replace(/^#/, "");
		if (!q) return [];
		return visibleNodes
			.filter((n) => String(n.n).includes(q) || n.title.toLowerCase().includes(q))
			.slice(0, 8);
	});
	/** 定位：把视图平移到该节点居中（保持当前缩放），并锁定高亮 */
	function locateNode(n: Node) {
		locateKey = n.key;
		searchQ = "";
		searchOpen = false;
		// 必须用【布局副本】的坐标：searchMatches 来自原始数据节点，其 x/y 未定义（NaN 源）
		const laid = layout.nodes.find((x) => x.key === n.key);
		const px = laid ? laid.x : W / 2;
		const py = laid ? laid.y : H / 2;
		tx = W / 2 - px * scale;
		ty = H / 2 - py * scale;
	}
	function clearLocate() {
		locateKey = "";
	}

	// ── 打开抽屉 ──
	let openIssue = $state<{ n: number; repo?: string } | null>(null);
	function openNode(n: Node) {
		openIssue = { n: n.n, repo: n.repo };
	}

	// ── 节点配色：按仓库（同看板稳定取色）──
	const REPO_COLORS: Record<string, string> = {};
	function repoColor(repo: string): string {
		if (!REPO_COLORS[repo]) {
			const palette = ["#8ab4ff", "#34d399", "#a78bfa", "#fbbf24", "#fb7185"];
			let h = 0;
			for (let i = 0; i < repo.length; i++) h = (h * 31 + repo.charCodeAt(i)) | 0;
			REPO_COLORS[repo] = palette[Math.abs(h) % palette.length];
		}
		return REPO_COLORS[repo];
	}
	/** 标题精炼：去前缀（复验 #n： / 子任务： / 【xxx】）→ 按卡片宽度截两行（maxLines 行） */
	function trimTitle(title: string, maxChars: number, line = 0): string {
		const clean = title.replace(/^(复验\s*#\d+[：:]?\s*|子任务[：:]\s*|【[^】]*】\s*)/, "").replace(/\s+/g, " ").trim();
		const max = Math.max(6, maxChars);
		if (clean.length <= max * 2) {
			if (line === 0) return clean.slice(0, max) || " ";
			return clean.length > max ? clean.slice(max, max * 2) + (clean.length > max * 2 ? "…" : "") : "";
		}
		if (line === 0) return clean.slice(0, max);
		return clean.slice(max, max * 2 - 1) + "…";
	}

	// 有关联的节点 vs 孤立节点（无边的）：孤立节点默认半透明，突出关系网
	const isolatedKeys = $derived.by(() => {
		const deg = new Map<string, number>();
		for (const e of visibleEdges) {
			deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
			deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
		}
		return new Set(visibleNodes.filter((n) => !deg.get(n.key)).map((n) => n.key));
	});
	let showIsolated = $state(true);
	const shownNodes = $derived(showIsolated ? layout.nodes : layout.nodes.filter((n) => !isolatedKeys.has(n.key)));
	const shownKeys = $derived(new Set(shownNodes.map((n) => n.key)));
	const shownEdges = $derived(visibleEdges.filter((e) => shownKeys.has(e.from) && shownKeys.has(e.to)));
	// 节点中心坐标表（边定位用；节点卡以左上角 transform 定位）
	const nodePos = $derived.by(() => {
		const m = new Map<string, { x: number; y: number }>();
		for (const n of shownNodes) m.set(n.key, { x: n.x, y: n.y });
		return m;
	});
	const connectedCount = $derived(layout.nodes.length - isolatedKeys.size);

	const hasFilter = $derived(!!filterRepo || filterRole !== "全部");
</script>

<svelte:head>
	<title>ForgeDeck · 关系图{data.aggregate ? "" : ` · ${data.project.name}`}</title>
</svelte:head>

<!-- 满高布局：顶栏（h-12）+ main 底距（pb-3）之外的全部区域都给关系图 -->
<div class="flex flex-col gap-2 overflow-hidden" style="height: calc(var(--ui-vh, 100vh) - 60px);">
<div class="flex-none flex flex-wrap items-center gap-3">
	<h2 class="text-[15px] font-semibold">关系图 · 已完成工单{data.aggregate ? " · 全部项目" : ` · ${data.project.name}`}</h2>
	<span class="text-xs text-mut">
		{layout.nodes.length} 张已完成 · 有关联 {connectedCount} · 孤立 {isolatedKeys.size} · {data.edges.length} 条关联 · 更新于 {data.updated}
	</span>
	<label class="flex items-center gap-1.5 text-[11px] text-mut2">
		<input type="checkbox" bind:checked={showIsolated} class="accent-[var(--color-acc)]" />
		显示无关联的单
	</label>
	{#if hasFilter}
		<button
			type="button"
			class="rounded-md border border-line2 px-2.5 py-0.5 text-[11px] text-mut hover:border-acc/40 hover:text-txt"
			onclick={() => { filterRepo = ""; filterRole = "全部"; }}
		>↺ 清空筛选</button>
	{/if}
</div>

<!-- 筛选条 -->
<div class="flex-none flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-panel px-3 py-2 text-xs">
	<!-- 查找定位：#编号 / 标题片段 → 选中节点居中并保持高亮 -->
	<div class="relative">
		<input
			type="text"
			bind:value={searchQ}
			placeholder="查找定位：#编号 / 标题"
			aria-label="查找定位工单"
			maxlength="60"
			class="w-52 rounded-md border border-line bg-panel2 px-2.5 py-1 text-xs text-txt placeholder-mut2 outline-none focus:border-acc/40"
			onfocus={() => { if (searchMatches.length) searchOpen = true; }}
			oninput={() => (searchOpen = true)}
			onkeydown={(e) => {
				if (e.key === "Enter" && searchMatches.length) locateNode(searchMatches[0]);
				if (e.key === "Escape") { searchQ = ""; searchOpen = false; }
			}}
		/>
		{#if searchOpen && searchMatches.length}
			<div class="absolute z-30 mt-1 w-80 overflow-hidden rounded-lg border border-line2 bg-panel shadow-xl">
				{#each searchMatches as m (m.key)}
					<button
						type="button"
						class="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-white/5"
						onclick={() => locateNode(m)}
					>
						<span class="shrink-0 font-mono text-[10px] text-mut2">#{m.n}</span>
						<span class="min-w-0 flex-1 truncate text-txt2">{m.title}</span>
						<span class="shrink-0 rounded border px-1 py-0 text-[9px] {BUCKET_STYLE[m.bucket] ?? BUCKET_STYLE['其他']}">{m.bucket}</span>
						<span class="shrink-0 text-[9px] text-acc">定位 →</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>
	{#if locateKey}
		<button
			type="button"
			class="rounded-md border border-acc/50 bg-acc/15 px-2 py-0.5 text-[11px] text-acc transition-colors hover:bg-acc/25"
			onclick={clearLocate}
			title="取消定位高亮"
		>📍 已定位 ✕</button>
	{/if}
	{#if data.aggregate}
		<select bind:value={filterRepo} class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none" aria-label="仓库筛选">
			<option value="">全部仓库</option>
			{#each repoOptions as r (r)}
				<option value={r}>{repoShort(r)}</option>
			{/each}
		</select>
	{/if}
	<span class="text-[11px] text-mut2">角色</span>
	{#each ROLES as r (r)}
		<button
			type="button"
			class="rounded-full border px-2.5 py-0.5 transition-colors {filterRole === r
				? 'border-acc/40 bg-acc/15 text-acc'
				: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
			onclick={() => (filterRole = r)}
		>{r}</button>
	{/each}
	<span class="ml-auto text-[10px] text-mut2">滚轮缩放 · 空白处拖动平移 · 拖节点调整布局 · 悬停高亮关联 · 点节点开抽屉</span>
	<button type="button" class="rounded-md border border-line2 px-2 py-0.5 text-[10px] text-mut hover:text-txt" onclick={resetView}>↺ 复位视图</button>
</div>

<div bind:this={canvasEl} class="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-line bg-panel">
	<svg
		bind:this={svgEl}
		viewBox="0 0 {W} {H}"
		class="absolute inset-0 block h-full w-full touch-none select-none"
		onwheel={onWheel}
		onpointerdown={onBgDown}
		onpointermove={(e) => { onBgMove(e); onNodeMove(e); }}
		onpointerup={() => { onBgUp(); onNodeUp(); }}
		onpointerleave={() => { onBgUp(); onNodeUp(); }}
		role="img"
		aria-label="已完成工单关系图"
	>
		<g transform={`translate(${tx} ${ty}) scale(${scale})`}>
			<!-- 边 -->
			{#each shownEdges as e (e.from + "->" + e.to)}
				{@const a = nodePos.get(e.from)}
				{@const b = nodePos.get(e.to)}
				{#if a && b}
					<line
						x1={a.x} y1={a.y} x2={b.x} y2={b.y}
						stroke={edgeHot(e) ? "#8ab4ff" : "#64748b"}
						stroke-opacity={edgeHot(e) ? 0.9 : adj ? 0.1 : 0.35}
						stroke-width={edgeHot(e) ? 2 : 1.2}
					/>
				{/if}
			{/each}
			<!-- 节点：圆角矩形卡片，标题两行截断，精炼展示 -->
			{#each shownNodes as n (n.key)}
				{@const w = 128 + Math.min(60, n.degree * 8)}
				{@const h = 52}
				{@const dim = nodeDim(n.key)}
				{@const isolated = isolatedKeys.has(n.key)}
				<g
					data-node={n.key}
					transform={`translate(${n.x - w / 2} ${n.y - h / 2})`}
					class="cursor-pointer {dragNode?.key === n.key ? 'cursor-grabbing' : ''}"
					opacity={dim ? 0.25 : isolated ? 0.55 : 1}
					role="button"
					tabindex="-1"
					aria-label={`#${n.n} ${n.title}（已完成，${n.milestoneTitle || n.bucket}）`}
					onpointerdown={(e) => onNodeDown(e, n, w, h)}
					onmouseenter={() => (hoverKey = n.key)}
					onmouseleave={() => (hoverKey = "")}
					onclick={() => openNode(n)}
					onkeydown={(e) => { if (e.key === "Enter") openNode(n); }}
				>
					<!-- 悬停光晕 / 定位环 -->
					<rect x={-6} y={-6} width={w + 12} height={h + 12} rx={14} fill={repoColor(n.repo)} fill-opacity={hoverKey === n.key ? 0.22 : 0} />
					{#if locateKey === n.key}
						<rect x={-4} y={-4} width={w + 8} height={h + 8} rx={12} fill="none" stroke="#8ab4ff" stroke-width="1.5" stroke-dasharray="5 4" class="pointer-events-none" />
					{/if}
					<!-- 主体：圆角矩形（四角圆润弧度），左侧色条标仓库 -->
					<rect width={w} height={h} rx={10} fill="#1b1f27" stroke={repoColor(n.repo)} stroke-width={locateKey === n.key ? 2 : hoverKey === n.key ? 2 : 1.2} />
					<rect width={4} height={h} rx={2} fill={repoColor(n.repo)} />
					<!-- 行 1：编号 + 精炼标题（一行放不下两行） -->
					<text x={10} y={16} font-size="10" font-family="monospace" class="fill-mut2">#{n.n}</text>
					<text x={34} y={16} font-size="10.5" class="fill-txt">{trimTitle(n.title, Math.floor((w - 44) / 10.5))}</text>
					<text x={34} y={29} font-size="10.5" class="fill-txt">{trimTitle(n.title, Math.floor((w - 44) / 10.5), 1)}</text>
					<!-- 行 2：阶段 / 状态 + Token -->
					<text x={10} y={44} font-size="9" class="fill-mut2">{(n.milestoneTitle || n.bucket).slice(0, 14)}</text>
					{#if n.cost > 0}
						<text x={w - 10} y={44} text-anchor="end" font-size="9" class="fill-amber-300/80">⚡{fmtTok(n.cost)}</text>
					{/if}
				</g>
			{/each}
		</g>
	</svg>
	{#if layout.nodes.length === 0}
		<div class="absolute inset-0 grid place-items-center text-sm text-mut">
			没有符合条件的已完成工单{hasFilter ? "（试试清空筛选）" : ""}
		</div>
	{/if}
	<!-- 图例 -->
	<div class="absolute bottom-2 left-3 flex flex-wrap items-center gap-2 text-[10px] text-mut2">
		{#each Object.entries(REPO_COLORS).slice(0, 6) as [repo, color] (repo)}
			<span class="flex items-center gap-1"><span class="inline-block size-2 rounded-full" style={`background:${color}`}></span>{repoShort(repo)}</span>
		{/each}
		<span>· 卡片大小 = 关联数 · ⚡ = 归集 Token · 左侧色条 = 仓库</span>
	</div>
</div>
</div>

{#if !data.nodes.length}
	<div class="mt-4 rounded-xl border border-dashed border-line2 p-8 text-center text-sm text-mut">
		还没有已完成的工单。工单完成后会自动进入这里，按正文 #引用织成关系网。
	</div>
{/if}

{#if !data.user}
	<div class="mt-3 text-center text-[11px] text-mut2">游客只读 · 登录后可操作工单</div>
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
			labels={[]}
			members={[]}
			onClose={() => (openIssue = null)}
			onSelect={(n, repo) => (openIssue = { n, repo })}
		/>
	{/await}
{/if}
