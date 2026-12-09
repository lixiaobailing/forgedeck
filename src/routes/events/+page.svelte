<script lang="ts">
// ── 动态页：最近 100 条 Gitea 事件（侧边栏「动态」入口）─────────
// 点击任一条 → /issues?issue=n&repo=… 直达工单抽屉；@我 条目高亮。
// 筛选：类型（新建 / 评论 / 关闭重开 / 编辑 / 标签 / 指派 / 推送 / 其它）+ 仓库 + 关键词，可叠加。
import { goto, refreshAll } from "$app/navigation";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import { evIcon, evText, evKind, fmtAgo, EV_KINDS, type Ev, type EvKind } from "#lib/eventsDisplay.ts";
import { renderTitle } from "#lib/titleMd.ts";
import { makeNameLookup } from "#lib/members.ts";

let { data }: PageProps = $props();

const events = $derived(data.events as Ev[]);
const myLogin = $derived(page.data.user?.login ?? "");
/** 账号 → 中文别名（事件操作人显示「制作人/测试/…」） */
const nameOf = $derived(makeNameLookup(data.members ?? []));

// 未登录无法判断「@我」：按钮禁用并提示登录，避免高亮了却显示全量的自相矛盾
let onlyMention = $state(false);
let kind = $state<"all" | EvKind>("all");
let repo = $state("");
let q = $state("");

/** 各类型 / 各仓库在当前这批事件里各有几条（筛选项只列有的，带数量） */
const kindCounts = $derived.by(() => {
	const m: Record<string, number> = {};
	for (const e of events) {
		const k = evKind(e);
		m[k] = (m[k] ?? 0) + 1;
	}
	return m;
});
const repoOptions = $derived.by(() => {
	const m = new Map<string, number>();
	for (const e of events) {
		const r = e.repo || "";
		m.set(r, (m.get(r) ?? 0) + 1);
	}
	return [...m.entries()].sort((a, b) => b[1] - a[1]);
});
// 筛选条件变了之后，已选的仓库可能不在当前这批事件里（比如只剩一种仓库）：回退「全部仓库」
$effect(() => {
	if (repo && !repoOptions.some(([r]) => r === repo)) repo = "";
});

const hasFilter = $derived(kind !== "all" || !!repo || !!q.trim());

const shown = $derived.by(() => {
	const needle = q.trim().toLowerCase();
	return events.filter((e) => {
		if (onlyMention && myLogin && !e.mentions.includes(myLogin.toLowerCase())) return false;
		if (kind !== "all" && evKind(e) !== kind) return false;
		if (repo && (e.repo || "") !== repo) return false;
		if (needle) {
			const hit =
				(" #" + e.issueNumber).includes(needle) ||
				(e.title || "").toLowerCase().includes(needle) ||
				(e.snippet || "").toLowerCase().includes(needle) ||
				(e.actor || "").toLowerCase().includes(needle) ||
				nameOf(e.actor).toLowerCase().includes(needle);
			if (!hit) return false;
		}
		return true;
	});
});

function resetFilters() {
	kind = "all";
	repo = "";
	q = "";
}

function openIssue(e: Ev) {
	if (!e.issueNumber) return;
	const qs = new URLSearchParams({ issue: String(e.issueNumber) });
	if (e.repo) qs.set("repo", e.repo);
	goto("/issues?" + qs.toString());
}

// ── 管理员：清理乱码事件（编码事故留下的损坏快照，如 "????" 或替换符）──
const isAdmin = $derived(!!page.data.user?.isAdmin);
const garbled = $derived(events.filter((e) => /\?{2,}|\uFFFD|\u25C6\u25C6/.test(e.title || "")));
let cleaning = $state(false);
async function cleanGarbled() {
	if (!garbled.length || cleaning) return;
	if (!confirm(`检测到 ${garbled.length} 条标题乱码的事件快照（历史编码事故遗留，工单本体已修复）。\n删除这些事件记录？此操作不可撤销。`)) return;
	cleaning = true;
	try {
		const r = await fetch("/api/events", {
			method: "DELETE",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ids: garbled.map((e) => e.id) })
		});
		const d = await r.json().catch(() => ({ ok: false }));
		if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
		await refreshAll();
	} catch (err) {
		alert("清理失败：" + String(err).slice(0, 80));
	} finally {
		cleaning = false;
	}
}
</script>

<svelte:head>
	<title>ForgeDeck · 动态</title>
</svelte:head>

<section>
	<div class="mb-3 flex flex-wrap items-center gap-3">
		<h2 class="text-[15px] font-semibold">动态</h2>
		<span class="text-xs text-mut">
			{#if hasFilter || (onlyMention && myLogin)}显示 {shown.length} / 最近 {events.length} 条{:else}最近 {events.length} 条{/if}
			· 仅保留 90 天
		</span>
		<div class="ml-auto flex items-center gap-1.5 text-xs">
			{#if myLogin}
				<button
					type="button"
					class="rounded-full border px-3 py-1 transition-colors {onlyMention
						? 'border-acc/40 bg-acc/15 text-acc'
						: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
					onclick={() => (onlyMention = !onlyMention)}
				>@我提及</button>
			{:else}
				<a href="/login" class="rounded-full border border-line2 bg-panel2 px-3 py-1 text-txt2 transition-colors hover:text-txt" title="登录后可筛选 @你的提及">@我提及</a>
			{/if}
			{#if isAdmin && garbled.length}
				<button
					type="button"
					disabled={cleaning}
					class="rounded-full border border-red-400/40 bg-red-400/10 px-3 py-1 text-red-200 transition-colors hover:bg-red-400/20 disabled:opacity-50"
					onclick={cleanGarbled}
					title="检测到标题乱码的历史事件快照，点击清理（仅管理员）"
				>🧹 清理乱码事件 {garbled.length}</button>
			{/if}
			<a href="/issues" class="rounded-md border border-line2 bg-panel2 px-3 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt">全部工单 →</a>
		</div>
	</div>

	<!-- 筛选条：类型 chips（只列这批事件里有的类型，带数量）+ 仓库 + 关键词 -->
	<div class="mb-3 space-y-2 rounded-xl border border-line bg-panel p-3">
		<div class="flex flex-wrap items-center gap-1.5">
			<span class="mr-1 w-10 shrink-0 text-[11px] font-medium text-mut2">类型</span>
			<button
				type="button"
				class="rounded-full border px-3 py-0.5 text-xs transition-colors {kind === 'all'
					? 'border-acc/40 bg-acc/15 text-acc'
					: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
				onclick={() => (kind = 'all')}
			>全部 <span class="font-mono text-[10px] text-mut2">{events.length}</span></button>
			{#each EV_KINDS as k (k.kind)}
				{#if kindCounts[k.kind]}
					<button
						type="button"
						class="rounded-full border px-3 py-0.5 text-xs transition-colors {kind === k.kind
							? 'border-acc/40 bg-acc/15 text-acc'
							: 'border-line2 bg-panel2 text-txt2 hover:text-txt'}"
						onclick={() => (kind = kind === k.kind ? "all" : k.kind)}
						title="只看{k.label}类事件（再点一次取消）"
					>{k.label} <span class="font-mono text-[10px] {kind === k.kind ? 'text-acc/80' : 'text-mut2'}">{kindCounts[k.kind]}</span></button>
				{/if}
			{/each}
			<span class="mx-1.5 h-4 w-px bg-line"></span>
			<select
				aria-label="仓库"
				bind:value={repo}
				class="rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none"
			>
				<option value="">全部仓库</option>
				{#each repoOptions as [r, c] (r)}
					<option value={r}>{r ? (r.includes("/") ? r.split("/")[1] : r) : "（未知仓库）"}（{c}）</option>
				{/each}
			</select>
			<input
				type="text"
				bind:value={q}
				placeholder="搜 #编号 / 标题 / 评论 / 操作人"
				aria-label="关键词"
				maxlength="80"
				class="min-w-[160px] flex-1 rounded-md border border-line bg-panel2 px-2.5 py-1 text-xs text-txt placeholder-mut2 outline-none focus:border-acc/40 max-sm:text-[16px]"
			/>
			{#if hasFilter}
				<button type="button" class="rounded-md border border-line2 px-2.5 py-0.5 text-[11px] text-mut hover:border-acc/40 hover:text-txt" onclick={resetFilters}>↺ 清空</button>
			{/if}
		</div>
	</div>

	{#if shown.length === 0}
		<div class="rounded-xl border border-line bg-panel px-4 py-10 text-center text-sm text-mut">
			{#if onlyMention && myLogin && !hasFilter}
				没有 @你的提及记录
			{:else if hasFilter}
				没有符合条件的事件
				<button type="button" class="ml-2 text-acc hover:underline" onclick={resetFilters}>清空筛选</button>
			{:else}
				暂无动态（Gitea webhook 事件会记录在这里）
			{/if}
		</div>
	{:else}
		<div class="divide-y divide-line/60 overflow-hidden rounded-xl border border-line bg-panel2/50">
			{#each shown as e (e.id)}
				{@const mentioned = myLogin && e.mentions.includes(myLogin.toLowerCase())}
				<button
					type="button"
					class="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors {mentioned
						? 'bg-acc/8 hover:bg-acc/12'
						: 'hover:bg-white/5'}"
					onclick={() => openIssue(e)}
					disabled={!e.issueNumber}
				>
					<span class="mt-0.5 shrink-0 text-[15px]">{evIcon(e)}</span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2 text-[13px]">
							{#if e.issueNumber}
								<span class="shrink-0 font-mono text-[11px] text-mut2">#{e.issueNumber}</span>
							{/if}
							<span class="min-w-0 truncate font-medium {e.issueNumber ? 'text-txt' : 'text-txt2'}">{@html renderTitle(e.title || "—")}</span>
							{#if mentioned}
								<span class="shrink-0 rounded bg-acc/15 px-1.5 py-0.5 text-[10px] text-acc">@我</span>
							{/if}
							{#if e.repo}
								<span class="shrink-0 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-mut">{e.repo}</span>
							{/if}
						</div>
						<div class="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-mut2">
							<span class="text-txt2">@{nameOf(e.actor)}</span>
							<span>{evText(e)}</span>
							{#if e.snippet}
								<span class="min-w-0 truncate text-mut">「{e.snippet}」</span>
							{/if}
							<span class="ml-auto shrink-0">{fmtAgo(e.ts)}</span>
						</div>
					</div>
					{#if e.issueNumber}
						<span class="mt-1 shrink-0 text-mut2">→</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
</section>
