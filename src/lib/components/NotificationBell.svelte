<script lang="ts">
	// ── 顶栏通知中心：事件流水 + @提及未读（数据来自早已落库的 events 表）──
	// 每 60s 拉一次 /api/events（页面隐藏时暂停）；未读 = id 大于已读水位且
	// mentions 包含我的事件。点一条 → /issues?issue=n&repo=… 自动打开工单抽屉。
	// 「🗑 清除」= 把清除水位（clearedId）存 localStorage：本弹窗此后只显示更新的
	// 消息，不动数据库；完整历史永远在左侧「动态」页（/events）。
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { evIcon, evText, fmtAgo, type Ev } from "#lib/eventsDisplay.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { device } from "#lib/stores/device.svelte.ts";

	const myLogin = $derived(page.data.user?.login ?? "");

	let events = $state<Ev[]>([]);
	let open = $state(false);
	let loaded = $state(false);
	let err = $state("");

	// outside-click 关闭：点面板与按钮之外任何位置都收起（不影响那次点击本身生效）
	let btnEl: HTMLElement | undefined = $state();
	let panelEl: HTMLElement | undefined = $state();
	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		const t = e.target as Node | null;
		if (!t) return;
		if (btnEl?.contains(t) || panelEl?.contains(t)) return;
		open = false;
	}

	// 已读水位 + 清除水位：localStorage 按账号隔离
	const seenKey = $derived("portal_seen_events:" + (myLogin || "guest"));
	const clearedKey = $derived("portal_cleared_events:" + (myLogin || "guest"));
	let lastSeen = $state(0);
	let clearedId = $state(0);
	$effect(() => {
		if (typeof localStorage !== "undefined") {
			lastSeen = Number(localStorage.getItem(seenKey) ?? "0") || 0;
			clearedId = Number(localStorage.getItem(clearedKey) ?? "0") || 0;
		}
	});

	// 清除水位之后的新消息（未清除时全部显示）
	const shown = $derived(events.filter((e) => e.id > clearedId));
	const unread = $derived(
		myLogin
			? shown.filter((e) => e.id > lastSeen && e.mentions.includes(myLogin.toLowerCase())).length
			: 0
	);

	// 成员中文别名：首次打开面板时懒加载一次
	let aliasMap = $state<Record<string, string>>({});
	function nameOf(login: string): string {
		return aliasMap[login] || login;
	}

	// 私有模式的游客（登录页）：接口一律 401，不轮询；公开模式的游客可以看动态
	const canPoll = $derived(!!myLogin || !!page.data.publicAccess);

	async function load() {
		if (document.hidden) return;
		if (!canPoll) {
			err = "登录后可查看动态";
			return;
		}
		try {
			const r = await fetch("/api/events?limit=30");
			if (!r.ok) throw new Error("HTTP " + r.status);
			const d = (await r.json()) as { events?: Ev[] };
			events = d.events ?? [];
			loaded = true;
			err = "";
		} catch (e) {
			err = String(e).slice(0, 60);
		}
	}

	$effect(() => {
		if (!canPoll) return;
		void load();
		const t = setInterval(() => void load(), 60_000);
		return () => clearInterval(t);
	});

	function markRead() {
		const max = Math.max(
			events.reduce((acc, e) => Math.max(acc, e.id), 0),
			clearedId
		);
		lastSeen = max;
		try {
			localStorage.setItem(seenKey, String(max));
		} catch {
			/* 隐私模式忽略 */
		}
	}

	/** 清除：把水位推进到最新一条——本弹窗此后只显示新消息，不动数据库 */
	function clearPanel() {
		const max = Math.max(
			events.reduce((acc, e) => Math.max(acc, e.id), 0),
			clearedId
		);
		clearedId = max;
		lastSeen = max;
		try {
			localStorage.setItem(clearedKey, String(max));
			localStorage.setItem(seenKey, String(max));
		} catch {
			/* 隐私模式忽略 */
		}
	}

	function openIssue(e: Ev) {
		if (!e.issueNumber) return;
		open = false;
		const q = new URLSearchParams({ issue: String(e.issueNumber) });
		if (e.repo) q.set("repo", e.repo);
		goto("/issues?" + q.toString());
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") open = false;
	}
</script>

<svelte:window onkeydown={onKeydown} onpointerdown={onDocPointerDown} />

<div class="relative">
	<!-- 手机端只留铃铛图标，面板贴底弹出（顶栏按钮小，面板占近满屏更易读） -->
	<button
		type="button"
		bind:this={btnEl}
		class="relative flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] transition-colors {open
			? 'bg-acc/12 text-acc'
			: 'text-txt2 hover:bg-white/5 hover:text-txt'}"
		onclick={() => {
			open = !open;
			if (open) {
				void load();
				// 首次打开：懒加载成员别名（actor 显示「制作人」等）。
				// 只看 aliasMap 是否已填充——不能带上 !loaded：挂载时的轮询已把 loaded 置 true，那样永远进不来。
				// 私有模式的游客接口一律 401，不拉。
				if (myLogin && Object.keys(aliasMap).length === 0) {
					fetch("/api/members")
						.then((r) => (r.ok ? r.json() : null))
						.then((d) => {
							if (d?.ok && Array.isArray(d.members)) {
								const m: Record<string, string> = {};
								for (const x of d.members) m[x.login] = x.displayName || x.login;
								aliasMap = m;
							}
						})
						.catch(() => {});
				}
			}
		}}
		title="动态与 @提及"
	>
		<span class="sm:hidden" aria-hidden="true">🔔</span>
		<span class="hidden sm:inline">🔔 动态</span>
		{#if unread > 0}
			<span class="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-medium leading-4 text-white">
				{unread > 99 ? "99+" : unread}
			</span>
		{/if}
	</button>

	<!-- 手机端只留铃铛图标；面板占满 header 以下区域（header 的 backdrop-filter 是 fixed 的包含块，只能用 top 定位） -->
	{#if open}
		<div
			bind:this={panelEl}
			class="{device.mobile
				? 'inset-x-2 top-[calc(100%+8px)] max-h-[calc(var(--ui-vh,100vh)-76px)]'
				: 'right-3 top-12 w-[380px] max-w-[92vw]'} fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-line/70 bg-panel/[0.98] shadow-2xl"
			role="group"
			aria-label="动态与提及"
		>
			<div class="flex items-center gap-2 border-b border-line/60 px-4 py-2.5">
				<span class="text-[13px] font-semibold text-txt">最近动态</span>
				{#if unread > 0}
					<span class="rounded bg-red-400/15 px-1.5 py-0.5 text-[10px] text-red-300">@我 {unread} 条未读</span>
				{/if}
				<button
					type="button"
					class="text-[11px] text-mut2 hover:text-txt"
					onclick={markRead}
					title="把当前列表全部标为已读"
				>全部已读</button>
				<span class="text-mut2">·</span>
				<button
					type="button"
					class="text-[11px] text-mut2 hover:text-red-300"
					onclick={clearPanel}
					title="把清除水位推到最新：本弹窗此后只显示新消息（不动数据库，完整历史见左侧「动态」页）"
				>🗑 清除</button>
			</div>
			<div class="min-h-0 flex-1 overflow-y-auto p-2">
				{#if err && !loaded}
					<div class="px-2 py-6 text-center text-xs text-red-300/80">{err}</div>
				{:else if shown.length === 0 && events.length > 0}
					<div class="px-2 py-8 text-center text-xs text-mut2">
						🗑 已清除历史记录，新消息将显示在此<br />
						<span class="text-[10px]">完整历史见左侧「动态」页</span>
					</div>
				{:else if events.length === 0}
					<div class="px-2 py-8 text-center text-xs text-mut2">暂无动态（Gitea webhook 事件会记录在这里）</div>
				{:else}
					{#each shown as e (e.id)}
						{@const mentioned = myLogin && e.mentions.includes(myLogin.toLowerCase())}
						<button
							type="button"
							class="mb-1 flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors {mentioned
								? 'bg-acc/10 hover:bg-acc/15'
								: 'hover:bg-white/5'} {e.id > lastSeen && mentioned ? 'ring-1 ring-acc/30' : ''}"
							onclick={() => openIssue(e)}
							disabled={!e.issueNumber}
						>
							<span class="mt-0.5 shrink-0 text-[13px]">{evIcon(e)}</span>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-1.5 text-[12px]">
									{#if e.issueNumber}
										<span class="shrink-0 font-mono text-[11px] text-mut2">#{e.issueNumber}</span>
									{/if}
									<span class="min-w-0 truncate text-txt2">{@html renderTitle(e.title || "—")}</span>
									{#if mentioned}
										<span class="shrink-0 rounded bg-acc/15 px-1 py-0.5 text-[10px] text-acc">@我</span>
									{/if}
								</div>
								<div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-mut2">
									<span>@{nameOf(e.actor)}</span>
									<span>{evText(e)}</span>
									{#if e.snippet}
										<span class="min-w-0 truncate text-mut">「{e.snippet}」</span>
									{/if}
									<span class="ml-auto shrink-0">{fmtAgo(e.ts)}</span>
								</div>
							</div>
						</button>
					{/each}
					<div class="px-2 pb-1 pt-2 text-center text-[10px] text-mut2">只保留近 90 天事件 · 完整历史见左侧「动态」页</div>
				{/if}
			</div>
		</div>
	{/if}
</div>
