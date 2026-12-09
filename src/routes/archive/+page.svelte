<script lang="ts">
	// ── 思源归档页：笔记本切换 + 目录树浏览 + 全文检索 + 门户内阅读 ──────
	// 树由服务端 buildTree 预先聚合；客户端只负责展开/折叠与关键词过滤。
	// 点文档 → 门户内阅读抽屉（openSyDoc），不再跳思源网页端。
	import type { PageProps } from "./$types";
	import { goto } from "$app/navigation";
	import { openSyDoc } from "#lib/stores/docViewer.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { recentDocs, clearRecentDocs } from "#lib/stores/recentDocs.svelte.ts";
	import type { SyNode } from "#lib/server/siyuan.ts";

	let { data }: PageProps = $props();

	let expanded = $state<Set<string>>(new Set());
	// 默认展开第一层目录
	$effect(() => {
		const first = new Set<string>();
		for (const n of data.tree) if (n.kind === "dir") first.add(pathOf(n));
		expanded = first;
	});

	function pathOf(n: SyNode): string {
		return (n.id ?? "") + "|" + n.name;
	}
	function toggle(n: SyNode) {
		const k = pathOf(n);
		const next = new Set(expanded);
		if (next.has(k)) next.delete(k);
		else next.add(k);
		expanded = next;
	}

	// 关键词过滤（对路径即时过滤，不重新请求）；命中时自动展开包含匹配项的目录
	let query = $state("");
	const q = $derived(query.trim().toLowerCase());
	function filterTree(nodes: SyNode[], prefix: string): SyNode[] {
		if (!q) return nodes;
		const out: SyNode[] = [];
		for (const n of nodes) {
			const full = prefix + "/" + n.name;
			if (n.kind === "doc" && full.toLowerCase().includes(q)) {
				out.push(n);
				continue;
			}
			const kids = filterTree(n.children, full);
			if (kids.length) out.push({ ...n, children: kids });
		}
		return out;
	}
	const shownTree = $derived(filterTree(data.tree, ""));
	const shownCount = $derived.by(() => {
		const count = (ns: SyNode[]): number => ns.reduce((a, n) => a + (n.kind === "doc" ? 1 : 0) + count(n.children), 0);
		return count(shownTree);
	});
	// 搜索时全部展开
	const isOpen = (n: SyNode) => !!q || expanded.has(pathOf(n));

	function pickNotebook(name: string) {
		goto(name === (data.defaultNotebook ?? "") ? "/archive" : `/archive?nb=${encodeURIComponent(name)}`, { reset: false });
	}

	function fmtUpdated(u: string): string {
		// 思源 updated 为 YYYYMMDDHHMMSS
		if (u?.length === 14) return `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)} ${u.slice(8, 10)}:${u.slice(10, 12)}`;
		return u ?? "";
	}
	function ago(u: string): string {
		if (u?.length !== 14) return "";
		const t = new Date(`${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}T${u.slice(8, 10)}:${u.slice(10, 12)}:${u.slice(12, 14)}+08:00`).getTime();
		const m = Math.floor((Date.now() - t) / 60_000);
		if (m < 60) return Math.max(1, m) + " 分钟前";
		const h = Math.floor(m / 60);
		if (h < 24) return h + " 小时前";
		const d = Math.floor(h / 24);
		if (d < 30) return d + " 天前";
		return Math.floor(d / 30) + " 个月前";
	}

	function agoMs(t: number): string {
		const m = Math.floor((Date.now() - t) / 60_000);
		if (m < 1) return "刚刚";
		if (m < 60) return m + " 分钟前";
		const h = Math.floor(m / 60);
		return h < 24 ? h + " 小时前" : Math.floor(h / 24) + " 天前";
	}

	// ── 全文检索（思源索引；输入停顿 300ms 后查询）──
	let ftQ = $state("");
	let ftHits = $state<Array<{ id: string; rootId: string; docName: string; hpath: string; boxName: string; type: string; content: string }>>([]);
	let ftBusy = $state(false);
	let ftTimer: ReturnType<typeof setTimeout> | undefined;
	function onFtInput() {
		if (ftTimer) clearTimeout(ftTimer);
		ftTimer = setTimeout(() => void runFt(), 300);
	}
	async function runFt() {
		const s = ftQ.trim();
		if (!s) {
			ftHits = [];
			return;
		}
		ftBusy = true;
		try {
			const r = await fetch("/api/siyuan/search?q=" + encodeURIComponent(s));
			const d = await r.json();
			ftHits = d.ok ? (d.hits ?? []) : [];
		} catch {
			ftHits = [];
		} finally {
			ftBusy = false;
		}
	}
</script>

<svelte:head>
	<title>ForgeDeck · 思源笔记</title>
</svelte:head>

{#if !data.features?.siyuan}
	<div class="mb-4 rounded-lg border border-line bg-panel px-4 py-3 text-[13px] text-txt2">
		🗂 <b class="text-txt">未启用思源集成</b>——这是可选模块。在服务端环境变量配置
		<code class="rounded bg-panel2 px-1 font-mono text-[12px]">SIYUAN_HOST</code> 与
		<code class="rounded bg-panel2 px-1 font-mono text-[12px]">SIYUAN_TOKEN</code> 后重启即可解锁：目录树浏览、全文检索、门户内阅读。
	</div>
{:else if data.error}
	<div class="mb-4 rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-2.5 text-[13px] text-amber-300">
		思源笔记不可达：{data.error}
	</div>
{/if}

{#if data.features?.siyuan}
<section class="mb-4 flex flex-wrap items-baseline gap-3">
	<h2 class="text-[15px] font-semibold">思源笔记{data.current ? ` · ${data.current}` : ""}</h2>
	<span class="text-xs text-mut">{q ? `${shownCount} / ${data.total} 篇匹配` : `${data.total} 篇文档`}</span>
	<a
		href={data.urls.siyuan}
		class="ml-auto text-xs text-acc/80 hover:text-acc"
		target="_blank"
		rel="noreferrer">打开思源 ↗</a
	>
</section>
{/if}

<!-- 项目文档（docs 镜像，Game/Project/ 下）固定置顶：与当前浏览笔记本无关 -->
{#if data.projectDocs.length}
	<div class="mb-4 rounded-xl border border-acc/30 bg-acc/5 p-3">
		<div class="mb-2 flex flex-wrap items-center gap-2 px-1">
			<span class="text-[12px] font-semibold text-txt">🗂 项目文档（docs 镜像）</span>
			<span class="text-[10px] text-mut2">共 {data.projectTotal} 篇 · 来源项目仓 docs 镜像 · 权威源在 Gitea</span>
			<button
				type="button"
				class="ml-auto text-[11px] text-acc/80 hover:text-acc"
				onclick={() => pickNotebook(data.docsNotebook)}
				title="切到 {data.docsNotebook} 笔记本浏览完整目录树"
			>打开完整目录 →</button>
		</div>
		<!-- 手机端：横向滑动的一行（12 篇纵排会把最近更新 / 目录顶出首屏）；PC 端三列网格 -->
		<div
			data-project-docs
			class="grid gap-1 sm:grid-cols-2 lg:grid-cols-3 max-sm:snap-x max-sm:flex max-sm:snap-mandatory max-sm:gap-2 max-sm:overflow-x-auto max-sm:pb-1 max-sm:[scrollbar-width:none]"
		>
			{#each data.projectDocs as d (d.id)}
				<button
					type="button"
					class="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/5 max-sm:w-[68vw] max-sm:shrink-0 max-sm:snap-start max-sm:border max-sm:border-line/60 max-sm:bg-panel2"
					onclick={() => openSyDoc(d.id)}
					title="{d.hpath} · {fmtUpdated(d.updated)}"
				>
					<span class="shrink-0 text-[12px]">📄</span>
					<span class="min-w-0 flex-1 truncate text-[12px] text-txt">{d.name}</span>
					<span class="shrink-0 text-[10px] text-mut2">{ago(d.updated)}</span>
				</button>
			{/each}
		</div>
	</div>
{/if}

<!-- 笔记本切换 -->
<div class="mb-3 flex flex-wrap items-center gap-1.5">
	{#each data.notebooks as nb (nb.id)}
		<button
			type="button"
			class="rounded-full border px-3 py-1 text-xs transition-colors {data.current === nb.name
				? 'border-acc/40 bg-acc/15 text-acc'
				: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
			onclick={() => pickNotebook(nb.name)}
			title="切换笔记本"
		>{nb.name}</button>
	{/each}
</div>

<!-- 全文检索：搜的是所有笔记本的正文内容（思源索引） -->
<div class="mb-4 rounded-xl border border-line bg-panel p-3.5">
	<div class="flex items-center gap-2">
		<span class="text-[13px]">🔍</span>
		<input
			type="text"
			bind:value={ftQ}
			oninput={onFtInput}
			placeholder="全文搜索：正文、标题、代码块里的内容（所有笔记本）…"
			class="min-w-0 flex-1 rounded-lg border border-line bg-panel2 px-3 py-1.5 text-[13px] text-txt placeholder-mut2 outline-none focus:border-acc/40 max-sm:text-[16px]"
		/>
		{#if ftBusy}<span class="shrink-0 text-[11px] text-mut2">搜索中…</span>{/if}
	</div>
	{#if ftQ.trim()}
		<div class="mt-2 space-y-1">
			{#if ftHits.length === 0 && !ftBusy}
				<div class="px-2 py-4 text-center text-xs text-mut2">没有找到包含「{ftQ.trim()}」的内容</div>
			{:else}
				{#each ftHits as h (h.rootId)}
					<button
						type="button"
						class="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/5"
						onclick={() => openSyDoc(h.rootId)}
					>
						<span class="mt-0.5 shrink-0 text-[13px]">🗂</span>
						<span class="min-w-0 flex-1">
							<span class="flex flex-wrap items-center gap-1.5 text-[12px]">
								<span class="truncate font-medium text-txt">{h.docName}</span>
								<span class="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-mut">{h.boxName}</span>
								<span class="truncate font-mono text-[10px] text-mut2">{h.hpath}</span>
							</span>
							<span class="mt-0.5 line-clamp-2 block text-[12px] text-txt2">{h.content}</span>
						</span>
					</button>
				{/each}
			{/if}
		</div>
	{/if}
</div>

<div class="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
	<!-- 最近更新（左栏）：上面是本机的「最近打开」 -->
	<div class="min-w-0 space-y-3">
		{#if recentDocs.list.length}
			<div class="rounded-xl border border-line bg-panel p-3">
				<div class="mb-1.5 flex items-center justify-between px-1">
					<span class="text-[12px] font-semibold text-txt2">🕐 最近打开</span>
					<button
						type="button"
						class="text-[11px] text-mut2 transition-colors hover:text-txt"
						onclick={clearRecentDocs}
						title="清空本机的最近打开记录"
					>清空</button>
				</div>
				<div class="space-y-0.5">
					{#each recentDocs.list.slice(0, 6) as d (d.id)}
						<button
							type="button"
							data-recent-doc={d.id}
							class="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/5"
							onclick={() => openSyDoc(d.id)}
							title="{d.where}"
						>
							<span class="min-w-0 flex-1 truncate text-[12px] text-txt">{d.name}</span>
							<span class="shrink-0 text-[11px] text-mut2">{agoMs(d.at)}</span>
						</button>
					{/each}
				</div>
			</div>
		{/if}
	<div class="min-w-0 rounded-xl border border-line bg-panel p-3">
		<div class="mb-2 px-1 text-[12px] font-semibold text-txt2">最近更新</div>
		<div class="space-y-1">
			{#each data.recent as d (d.id)}
				<button
					type="button"
					class="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/5"
					onclick={() => openSyDoc(d.id)}
					title="{d.hpath} · {fmtUpdated(d.updated)}"
				>
					<span class="mt-0.5 shrink-0 text-[12px]">📄</span>
					<span class="min-w-0 flex-1">
						<span class="block truncate text-[12px] text-txt">{d.name}</span>
						<span class="block truncate text-[10px] text-mut2">{d.hpath.split("/").filter(Boolean).slice(0, -1).join(" / ") || "根目录"} · {ago(d.updated)}</span>
					</span>
				</button>
			{:else}
				<div class="px-2 py-4 text-center text-xs text-mut2">暂无文档</div>
			{/each}
		</div>
	</div>
	</div>

	<!-- 目录树 + 按名过滤（右栏） -->
	<div class="min-w-0 rounded-xl border border-line bg-panel p-3">
		<div class="mb-2 flex items-center gap-2">
			<input
				type="text"
				bind:value={query}
				placeholder="按路径过滤…"
				class="w-full rounded-lg border border-line bg-panel2 px-3 py-1.5 text-[13px] text-txt placeholder-mut2 outline-none focus:border-acc/40 max-sm:text-[16px]"
			/>
		</div>
		{#snippet treeNode(nodes: SyNode[], depth: number)}
			{#each nodes as n (n.kind + n.name + (n.id ?? ""))}
				{@const isDir = n.kind === "dir"}
				{@const open = isDir && isOpen(n)}
				<div>
					{#if isDir}
						<button
							type="button"
							class="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[13px] transition-colors hover:bg-white/5"
							style="padding-left: {depth * 16 + 6}px"
							onclick={() => toggle(n)}
						>
							<span class="w-4 shrink-0 text-[10px] text-mut2">{open ? "▾" : "▸"}</span>
							<span class="shrink-0">{open ? "📂" : "📁"}</span>
							<span class="min-w-0 flex-1 truncate text-txt">{n.name}</span>
							{#if n.id}
								<!-- 同名文档即目录本身：可直接阅读 -->
								<span
									role="button"
									tabindex="0"
									class="shrink-0 rounded px-1 text-[10px] text-acc/70 hover:bg-acc/10 hover:text-acc"
									title="打开同名文档"
									onclick={(e) => { e.stopPropagation(); if (n.id) openSyDoc(n.id); }}
									onkeydown={(e) => { if (e.key === "Enter") { e.stopPropagation(); if (n.id) openSyDoc(n.id); } }}
								>📖</span>
							{/if}
						</button>
						{#if open}
							{@render treeNode(n.children, depth + 1)}
						{/if}
					{:else}
						<button
							type="button"
							class="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[13px] transition-colors hover:bg-white/5"
							style="padding-left: {depth * 16 + 6}px"
							onclick={() => n.id && openSyDoc(n.id)}
							title="在门户内阅读"
						>
							<span class="w-4 shrink-0"></span>
							<span class="shrink-0 text-txt2">📄</span>
							<span class="issue-title min-w-0 flex-1 truncate text-txt2">{n.name}</span>
							{#if n.updated}<span class="shrink-0 text-[11px] text-mut2" title={fmtUpdated(n.updated)}>{ago(n.updated)}</span>{/if}
						</button>
					{/if}
				</div>
			{/each}
		{/snippet}

		{#if shownTree.length === 0}
			<div class="rounded-xl border border-dashed border-line2 px-4 py-10 text-center text-sm text-mut">
				{q ? `没有匹配「${query.trim()}」的文档` : "暂无文档"}
			</div>
		{:else}
			<div class="max-h-[68vh] overflow-y-auto pr-1">
				{@render treeNode(shownTree, 0)}
			</div>
		{/if}
	</div>
</div>
