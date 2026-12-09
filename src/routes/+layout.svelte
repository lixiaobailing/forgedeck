<script lang="ts">
	import "../app.css";
	import { navigating, page } from "$app/state";
	import { invalidate } from "$app/navigation";
	import { fade, fly } from "svelte/transition";
	import { version } from '$app/env';
	import { dur } from "#lib/motion.ts";
	import { display, pref, setPref, initPrefs, validAccent, validTheme } from "#lib/stores/prefs.svelte.ts";
	import { APP_VERSION } from "#lib/appVersion.ts";
	import { device, watchDevice } from "#lib/stores/device.svelte.ts";
	import { initRecentDocs } from "#lib/stores/recentDocs.svelte.ts";
	import WidgetPanel from "#lib/components/WidgetPanel.svelte";
	import StateIcon from "#lib/components/StateIcon.svelte";
	import NotificationBell from "#lib/components/NotificationBell.svelte";
	import CommandPalette from "#lib/components/CommandPalette.svelte";
	import Lightbox from "#lib/components/Lightbox.svelte";
	import OnboardingTour from "#lib/components/OnboardingTour.svelte";
	import { docViewer, syPanel, closeSyPanel } from "#lib/stores/docViewer.svelte.ts";
	import { issuePulse } from "#lib/stores/pulse.svelte.ts";
	import { startTour, initOnboarding } from "#lib/stores/onboarding.svelte.ts";

	let { children, data } = $props();

	// ── 登录态变化 → 从服务端拉偏好（登出回退本地）；「最近打开」按账号切换 ──
	$effect(() => {
		void initPrefs(data.user?.login ?? null);
		initRecentDocs(data.user?.login ?? null);
	});

	// ── 新手引导：首次进入自动开始（登录页不弹；顶栏 ? 可随时重看）──
	$effect(() => {
		void initOnboarding(data.user?.login ?? null, page.url.pathname !== "/login");
	});

	// ── 主题色：偏好里的强调色写入根变量（text-acc / bg-acc / border-acc 等工具类都读它）──
	$effect(() => {
		document.documentElement.style.setProperty("--color-acc", validAccent(pref.v.accent));
	});

	// ── 数据主题（深色默认 / 浅色）：变量覆盖在 app.css 的 [data-theme="light"] ──
	$effect(() => {
		if (validTheme(pref.v.theme) === "light") document.documentElement.dataset.theme = "light";
		else delete document.documentElement.dataset.theme;
	});

	// ── 界面动效开关：关闭时全站动画/过渡静止（app.css 的 [data-motion="off"]）──
	$effect(() => {
		if (pref.v.motion === "off") document.documentElement.dataset.motion = "off";
		else delete document.documentElement.dataset.motion;
	});

	// ── 顶部导航进度条：路由切换期间给反馈（NAS 上 Gitea / 思源往返有几百毫秒）──
	// 12% 起步 → 缓动到 84%；完成的瞬间冲到 100% 并淡出。
	let progress = $state({ on: false, w: 12, fade: false });
	let progressOn = false; // 非响应式：仅供 effect 内部判断
	let progressBusy = false;
	let progressRaf = 0;
	let progressTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const busy = navigating.to !== null;
		if (busy === progressBusy) return;
		progressBusy = busy;
		if (progressTimer) clearTimeout(progressTimer);
		if (progressRaf) cancelAnimationFrame(progressRaf);
		if (busy) {
			progressOn = true;
			progress = { on: true, w: 12, fade: false };
			progressRaf = requestAnimationFrame(() => progress.w = 84);
		} else if (progressOn) {
			progressOn = false;
			progress.w = 100;
			progress.fade = true;
			progressTimer = setTimeout(() => progress.on = false, 300);
		}
	});

	// ── 设备形态监听：跨越 md 断点时切换 PC / 手机布局 ──
	$effect(() => {
		watchDevice();
	});
	// 路由切换交叉淡入（View Transitions）实测未过：当前 Chromium 与根节点 zoom 组合下
	// 导航即抛「Transition was aborted because of invalid state」并弹错误浮层（2026-12-05），
	// 撤回；候选池保持记录，等浏览器修复后再试。

	// ── 手机端侧边栏抽屉：独立于偏好里的 sidebarOpen（PC 侧的开关状态不被手机污染）──
	let mobileNav = $state(false);
	// 路由变化自动收起（点完导航项即关闭抽屉）
	$effect(() => {
		void page.url.pathname;
		void page.url.search;
		mobileNav = false;
	});

	// ── 工作区切换（多 Gitea 组织时可按组织过滤侧边栏项目；默认取服务端返回的第一个组织）──
	let selectedOrg = $state("");
	const activeOrg = $derived(selectedOrg || (data.orgs?.[0]?.name ?? ""));

	// ── 视图（总览 / 列表+看板 / 阶段图+关系图）：顶栏三组按钮，仅项目界面显示 ──
	// 「总览」只针对当前选中的项目，是这个按钮的独立入口（侧边栏项目链接默认不落到它，除非当前就在总览上）。
	const isIssueRoute = $derived(["/overview", "/issues", "/board", "/roadmap", "/mindmap"].includes(page.url.pathname));
	// 项目链接的落点：在项目界面跟随当前视图；其它页面用「默认视图」偏好
	const modePath = $derived(isIssueRoute
		? page.url.pathname
		: pref.v.defaultView === "board" ? "/board" : "/issues");
	const withProject = (path: string, id: string) => id === "all" ? path : `${path}?project=${encodeURIComponent(id)}`;
	const activeId = $derived(page.url.searchParams.get("project") ?? "all");
	const overviewLinks = $derived([
		{ href: "/", icon: "◈", label: "总览", active: page.url.pathname === "/" },
		// 能力开关：未启用 Token / 思源时不出侧边栏入口（对应模块服务端也零请求）
		...data.features?.token
			? [
				{
					href: "/token",
					icon: "⚡",
					label: "Token 消耗",
					active: page.url.pathname === "/token"
				}
			]
			: [],

		{
			href: "/events",
			icon: "🔔",
			label: "动态",
			active: page.url.pathname === "/events"
		},

		...data.features?.siyuan
			? [
				{
					href: "/archive",
					icon: "🗂",
					label: "思源笔记",
					active: page.url.pathname === "/archive"
				}
			]
			: [],

		{
			href: "/settings",
			icon: "⚙",
			label: "设置",
			active: page.url.pathname === "/settings"
		}
	]);
	const projectLinks = $derived(
		(data.projects ?? [{ id: "all", name: "工单总看板", repo: "" }])
			.filter((p) => !selectedOrg || p.id === "all" || p.repo.toLowerCase().startsWith(selectedOrg.toLowerCase() + "/"))
			.map((p) => ({
				href: withProject(modePath, p.id),
				label: p.name,
				repo: p.repo,
				// 仅在项目界面高亮，避免回到总览等页面后残留选中样式
				active: isIssueRoute && activeId === p.id
			}))
	);
	const pageLabel = $derived(
		page.url.pathname === "/"
			? "总览"
			: page.url.pathname === "/overview"
				? "项目总览"
				: page.url.pathname === "/issues"
				? "工单列表"
				: page.url.pathname === "/board"
					? "看板视图"
					: page.url.pathname === "/roadmap"
						? "阶段图"
						: page.url.pathname === "/token"
							? "Token 消耗"
							: page.url.pathname === "/events"
								? "动态"
									: page.url.pathname === "/archive"
										? "思源笔记"
									: page.url.pathname === "/settings"
										? "设置"
										: ""
	);

	// ── 超期 / 停滞角标（3.3）：每 60s 拉一次当前项目的汇总；页面隐藏时暂停 ──
	// 私有模式的游客（登录页）除外：接口一律 401，轮询只剩控制台噪声
	const apiOpen = $derived(!!data.user || !!data.publicAccess);
	let alerts = $state<{ overdue: number; stale: number }>({ overdue: 0, stale: 0 });
	async function loadAlerts() {
		if (document.hidden) return;
		try {
			// counts=1：只要两个计数，不带清单/水位（完整 summary 是给悬浮面板和机器人的）
			const r = await fetch(`/api/summary?project=${encodeURIComponent(activeId)}&counts=1`);
			if (!r.ok) return;
			const d = await r.json();
			alerts = {
				overdue: d?.counts?.overdue ?? 0,
				stale: d?.counts?.stale ?? 0
			};
		} catch {
			/* 离线时保留上次 */
		}
	}
	$effect(() => {
		if (!apiOpen) return;
		void activeId;
		void loadAlerts();
		const t = setInterval(() => void loadAlerts(), 60_000);
		return () => clearInterval(t);
	});

	// 告警条点击 → 列表页直达「问题单」筛选（超期 ∪ 停滞）
	const alertHref = $derived(
		`/issues?quick=problems${activeId === "all" ? "" : `&project=${encodeURIComponent(activeId)}`}`
	);

	let wsOpen = $state(false);

	// ── 版本过期检测：部署新版本后提示用户刷新（零开销端点 + 页面隐藏时暂停）──
	let stale = $state(false);
	$effect(() => {
		const t = setInterval(async () => {
				if (document.hidden) return;
				try {
					const r = await fetch("/api/version", { cache: "no-store" });
					const d = await r.json() as { version?: string };
					if (d?.version && d.version !== version) stale = true;
				} catch {
					/* 离线时跳过 */
				}
		}, 60_000);
		return () => clearInterval(t);
	});

	// ── 工单更新脉搏：webhook 落库 → events 最大 id 变化 → 总览/列表/看板自动刷新 ──
	// 20s 轮询零开销端点（页面隐藏时暂停，切回前台立即查一次）。基线 = 布局加载时的事件 id
	// （+layout.server.ts 下发的 data.pulse），之后任何变化都精确对应「页面数据抓取之后」的更新。
	// 变化即 invalidate("custom:pulse") → 三个工单页声明了 depends 的 server load 重跑拉新数据；
	// 同时更新 issuePulse store，开着的工单抽屉据此静默重拉详情。
	$effect(() => {
		if (!apiOpen) return;
		let seen = typeof data.pulse === "number" ? data.pulse : 0;
		// 合并窗口：机器人连发 / 批量操作会在几十秒里落一串事件，逐条 invalidate 就是逐条整页重拉。
		// 事件变化只排一个定时器，8 秒内合并成一次重拉；期间来再多事件也只刷新一次。
		let pending = false;
		let lastFire = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const check = async () => {
			if (document.hidden) return;
			try {
				const r = await fetch("/api/pulse", { cache: "no-store" });
				const d = await r.json() as { ok?: boolean; id?: number };
				if (d?.ok && typeof d.id === "number" && d.id !== seen) {
					seen = d.id;
					issuePulse.id = d.id;
					if (pending) return;
					pending = true;
					timer = setTimeout(
						() => {
							pending = false;
							lastFire = Date.now();
							if (!document.hidden) void invalidate("custom:pulse");
						},
						Math.max(0, lastFire + 8000 - Date.now())
					);
				}
			} catch {
				/* 离线时跳过 */
			}
		};
		void check();
		const t = setInterval(() => void check(), 20_000);
		const onVis = () => void check();
		document.addEventListener("visibilitychange", onVis);
		return () => {
			clearInterval(t);
			if (timer) clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVis);
		};
	});

	// ── 视口高度补偿：zoom 缩放下 100vh 会大于可见高度 ──
	// 手机端不做根节点 zoom（1.25 倍会把 375px 可视宽度压成 300px，是窄屏溢出的头号元凶），
	// 改用与 PC 视觉一致的字号基线：html 字号 16.25px，rem 单位等比放大。
	let vhPx = $state("100vh");
	function applyVh() {
		vhPx = Math.round(window.innerHeight / (device.mobile ? 1 : display.fontScale)) + "px";
		document.documentElement.style.setProperty("--ui-vh", vhPx);
	}
	$effect(() => {
		applyVh();
		window.addEventListener("resize", applyVh);
		return () => window.removeEventListener("resize", applyVh);
	});
	$effect(() => {
		if (typeof document === "undefined") return;
		const html = document.documentElement;
		if (device.mobile) {
			// 手机：不缩放根节点，仅放大 rem 基线（px 单位的元素保持原大小，由各页面响应式类适配）
			html.style.zoom = "1";
			html.style.fontSize = "16px";
		} else {
			html.style.fontSize = "";
			html.style.zoom = String(display.fontScale);
		}
	});
	void pref;
</script>

<!-- min-height 用 --ui-vh（物理视口高 ÷ 缩放比）：根节点 zoom 会把 100vh 放大，
     导致内容再短页面也多出一段可滚动余量；用补偿变量后内容放不下才出现滚动 -->
{#snippet sidebarInner()}
	<div class="relative flex items-center gap-2 px-4 py-4">
		<button
			type="button"
			class="flex items-center gap-2 font-semibold text-txt"
			onclick={() => wsOpen = !wsOpen}
		>
				<span class="grid size-6 place-items-center rounded-md bg-acc/15 text-xs text-acc">FD</span>
			{selectedOrg || (data.orgs[0]?.name ?? "Gitea")}
			<span class="text-mut2">▾</span>
		</button>
		{#if wsOpen}
			<button
				type="button"
				class="fixed inset-0 z-40 cursor-default"
				aria-label="关闭工作区菜单"
				onclick={() => wsOpen = false}
			></button>
				<div class="absolute left-3 top-14 z-50 w-60 rounded-xl border border-line bg-panel p-2 shadow-2xl">
				<div class="px-2 pb-1.5 text-[11px] text-mut2">工作区（Gitea 组织）</div>
				{#if (data.orgs?.length ?? 0) > 1}
					<button
						type="button"
						class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/5"
							onclick={() => { selectedOrg = ""; wsOpen = false; }}
					>
							<span class="grid size-6 place-items-center rounded-md bg-white/10 text-[10px] text-txt2">ALL</span>
						<span class="text-[13px] text-txt">全部工作区</span>
							{#if !selectedOrg}<span class="ml-auto text-[10px] text-emerald-300">● 当前</span>{/if}
					</button>
				{/if}
				{#each data.orgs ?? [] as org, i (org.name)}
						{@const isCur = selectedOrg ? selectedOrg === org.name : (data.orgs?.length ?? 0) <= 1 && i === 0}
					<button
						type="button"
						class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/5"
							onclick={() => { selectedOrg = org.name; wsOpen = false; }}
					>
							<span class="grid size-6 place-items-center rounded-md bg-acc/15 text-[10px] text-acc">
								{org.name.slice(0, 2).toUpperCase()}
							</span>
						<div class="min-w-0">
							<div class="truncate text-[13px] text-txt">{org.name}</div>
							{#if org.fullName}
								<div class="truncate text-[10px] text-mut2">{org.fullName}</div>
							{/if}
						</div>
						{#if isCur}
							<span class="ml-auto text-[10px] text-emerald-300">● 当前</span>
						{/if}
					</button>
				{/each}
				<div class="my-1.5 h-px bg-line/60"></div>
				<a
					href="{data.urls.gitea}/org/{activeOrg}/teams"
					target="_blank"
					rel="noreferrer"
					class="block rounded-md px-2 py-1.5 text-[12px] text-txt2 hover:bg-white/5 hover:text-txt"
					title="需先登录 Gitea"
				>⚙ 管理组织与成员</a>
				<a
					href="/settings?tab=项目"
					class="block rounded-md px-2 py-1.5 text-[12px] text-txt2 hover:bg-white/5 hover:text-txt"
					onclick={() => wsOpen = false}
				>▦ 管理项目</a>
			</div>
		{/if}
	</div>

		<nav class="mt-2 flex-1 space-y-4 overflow-y-auto px-3 text-[13px]">
		<div>
				<div class="px-2 pb-1 text-fd-xs font-semibold tracking-wider text-mut">概览</div>
			{#each overviewLinks as item (item.href)}
				<a
					href={item.href}
					class="flex items-center gap-2 rounded-md border-l-[3px] px-2 py-1.5 transition-colors {item.active
						? 'border-acc bg-acc/16 font-semibold text-acc'
						: 'border-transparent text-txt2 hover:bg-white/5 hover:text-txt'}"
				>
						<span class="w-4 text-center text-[12px] {item.active ? 'text-acc' : 'text-mut'}">{item.icon}</span>
					<span class="truncate">{item.label}</span>
				</a>
			{/each}
		</div>
		<div>
				<div class="px-2 pb-1 text-fd-xs font-semibold tracking-wider text-mut">项目</div>
			{#each projectLinks as item (item.href)}
				<a
					href={item.href}
					class="block truncate rounded-md border-l-[3px] px-2 py-1.5 transition-colors {item.active
						? 'border-acc bg-acc/16 font-semibold text-acc'
						: 'border-transparent text-txt2 hover:bg-white/5 hover:text-txt'}"
					>
						<span class="truncate">{item.label}</span>
					</a>
			{/each}
			<a
				href="/settings?tab=项目"
				class="block rounded-md px-2 pt-1 text-[12px] text-mut transition-colors hover:text-acc"
				title="在设置里添加项目（仓库 + 可选标签）"
			>+ 添加项目</a>
		</div>
	</nav>

	<!-- 超期 / 停滞提醒（点击直达列表页「问题单」筛选） -->
	{#if alerts.overdue + alerts.stale > 0}
		<a
			href={alertHref}
			class="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[12px] text-amber-200 transition-colors hover:bg-amber-400/20"
		>
			<span>⚠</span>
			<span class="flex-1">
					{#if alerts.overdue}<span class="font-medium">{alerts.overdue}</span> 张超期{/if}
					{#if alerts.overdue && alerts.stale} · {/if}
					{#if alerts.stale}<span class="font-medium">{alerts.stale}</span> 张停滞{/if}
			</span>
			<span class="text-mut2">→</span>
		</a>
	{/if}

	<div class="border-t border-line/60 p-3">
		{#if device.mobile}
			<button
				type="button"
				class="mb-2 w-full rounded-lg border border-line2 bg-panel2 px-3 py-1.5 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
				onclick={() => mobileNav = false}
			>✕ 收起导航</button>
		{:else}
			<div class="mb-2 px-1">
				<button
					type="button"
					class="text-[12px] text-mut transition-colors hover:text-txt"
					onclick={() => setPref("sidebarOpen", false)}
				>◀ 收起侧边栏</button>
			</div>
		{/if}
		{#if data.user}
			<div class="flex items-center gap-2 px-1">
					<img src={data.user.avatarUrl} alt="" class="size-7 rounded-full bg-panel2" />
				<div class="min-w-0 flex-1">
					<div class="truncate text-[13px] font-medium text-txt">{data.user.login}</div>
					<div class="truncate text-[11px] text-mut2">{data.user.email}</div>
				</div>
					<a href="/settings" class="text-mut hover:text-acc" title="设置">⚙</a>
			</div>
		{:else}
			<a
				href="/login"
				class="flex items-center justify-center rounded-lg border border-line2 bg-panel2 px-3 py-1.5 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
			>登录 Gitea 账户</a>
		{/if}
	</div>
{/snippet}

<div class="flex" style="min-height: var(--ui-vh, 100vh);">
	{#if progress.on}
		<!-- 导航进度条：贴视口顶缘。scaleX 变换（美术清单第二批）：不动 width -->

		<div
			class="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5"
			aria-hidden="true"
		>
			<div
				class="h-full w-full origin-left bg-acc shadow-[0_0_10px_var(--color-acc)] transition-[transform,opacity] ease-out {progress.fade ? 'opacity-0 duration-300' : 'opacity-100 duration-700'}"
				style="transform: scaleX({progress.w / 100})"
			></div>
		</div>
	{/if}
	{#if data.features?.demo}
		<!-- 演示模式通栏（美术清单 §5.3）：贴在顶栏下方，避免用户把演示数据当真实数据操作 -->
			<div class="sticky top-12 z-20 flex h-7 items-center justify-center gap-2 border-b border-warn/25 bg-warn/[0.12] px-3 text-[12px] text-warn">
			<StateIcon bucket="待拍板" class="size-3.5" />
				<span>演示模式 · 数据为内置示例，只读 · 部署时请去掉 <code class="font-mono">DEMO_MODE</code></span>
		</div>
	{/if}
	{#if device.mobile}
		<!-- 手机：侧边栏为抽屉 + 遮罩；顶栏左侧 ☰ 呼出 -->
		{#if mobileNav}
			<button
				type="button"
				class="fixed inset-0 z-[64] cursor-default bg-black/55"
				aria-label="关闭导航"
				onclick={() => mobileNav = false}
				transition:fade={{ duration: dur(160) }}
			></button>
			<aside
				data-tour="sidebar"
				class="fixed inset-y-0 left-0 z-[65] flex w-[82vw] max-w-xs flex-col border-r border-line/60 bg-panel shadow-2xl"
				style="height: var(--ui-vh, {vhPx}); top: 0;"
				transition:fly={{ x: -48, duration: dur(220) }}
			>
				{@render sidebarInner()}
			</aside>
		{/if}
	{:else if display.sidebarOpen}
		<aside
			data-tour="sidebar"
			class="fixed inset-y-0 left-0 z-40 flex w-56 shrink-0 flex-col border-r border-line/60 bg-panel/40"
			style="height: var(--ui-vh, {vhPx}); top: 0;"
		>
			{@render sidebarInner()}
		</aside>
	{:else}
		<!-- 收起后的展开按钮：左下角、加宽加明显（与侧边栏底部「收起」位置对称） -->
		<button
			type="button"
			class="fixed bottom-3 left-3 z-30 flex w-44 items-center justify-center gap-2 rounded-xl border border-line2 bg-panel/95 px-4 py-2.5 text-[13px] text-txt2 shadow-xl backdrop-blur transition-colors hover:border-acc/40 hover:text-txt"
			onclick={() => setPref("sidebarOpen", true)}
			title="展开侧边栏"
		>
			<span class="text-acc">▶</span>
			展开侧边栏
		</button>
	{/if}

	<div class="min-w-0 flex-1 {device.mobile ? '' : display.sidebarOpen ? 'ml-56' : ''}">
		{#if stale}
			<button
				type="button"
				class="fixed right-4 top-14 z-[60] flex items-center gap-2 rounded-lg border border-amber-400/40 bg-amber-400/15 px-4 py-2 text-[13px] text-amber-200 shadow-xl backdrop-blur"
				onclick={() => location.reload()}
			>
				门户已发布新版本，点击刷新
			</button>
		{/if}
		<header
			class="sticky top-0 z-30 border-b border-line/60 bg-panel/90"
		>
			<div class="flex h-12 items-center gap-2 px-3 sm:gap-3 sm:px-4">
				{#if device.mobile}
					<!-- 手机：☰ 呼出侧边栏抽屉 -->
					<button
						type="button"
						class="grid size-9 shrink-0 place-items-center rounded-md text-lg text-txt2 hover:bg-white/5"
						aria-label="打开导航"
						aria-expanded={mobileNav}
						onclick={() => mobileNav = !mobileNav}
					>☰</button>
				{/if}
				<a href="/" class="shrink-0 font-semibold tracking-wide text-txt">
					<span class="sm:hidden">门户</span>
					<span class="hidden sm:inline">ForgeDeck</span>
				</a>
				{#if isIssueRoute}
					<!-- 视图切换：三组按钮（总览 / 列表+看板 / 阶段图+关系图），仅项目界面显示，切换时保持当前项目 -->
					<div class="flex items-center gap-1.5 text-xs" data-tour="views">
						<div class="flex overflow-hidden rounded-md border border-line bg-panel2">
							<a
								href={withProject("/overview", activeId)}
								class="px-2.5 py-1 transition-colors {page.url.pathname === '/overview'
									? 'bg-acc/15 text-acc'
									: 'text-txt2 hover:text-txt'}"
							>总览</a>
						</div>
						<div class="flex overflow-hidden rounded-md border border-line bg-panel2">
							<a
								href={withProject("/issues", activeId)}
								class="px-2.5 py-1 transition-colors {page.url.pathname === '/issues'
									? 'bg-acc/15 text-acc'
									: 'text-txt2 hover:text-txt'}"
							>列表</a>
							<a
								href={withProject("/board", activeId)}
								class="px-2.5 py-1 transition-colors {page.url.pathname === '/board'
									? 'bg-acc/15 text-acc'
									: 'text-txt2 hover:text-txt'}"
							>看板</a>
						</div>
						<div class="flex overflow-hidden rounded-md border border-line bg-panel2">
							<a
								href={withProject("/roadmap", activeId)}
								class="px-2.5 py-1 transition-colors {page.url.pathname === '/roadmap'
									? 'bg-acc/15 text-acc'
									: 'text-txt2 hover:text-txt'}"
							>阶段图</a>
							<a
								href={withProject("/mindmap", activeId)}
								class="px-2.5 py-1 transition-colors {page.url.pathname === '/mindmap'
									? 'bg-acc/15 text-acc'
									: 'text-txt2 hover:text-txt'}"
							>关系图</a>
						</div>
					</div>
				{:else if pageLabel}
					<span class="hidden text-mut2 sm:inline">/</span>
					<span class="hidden truncate text-[13px] text-txt2 sm:inline">{pageLabel}</span>
				{/if}
				<div class="ml-auto flex items-center gap-1 sm:gap-4 sm:text-xs sm:text-mut">
					<span data-tour="search" class="contents"><CommandPalette /></span>
					{#if data.features?.token}<WidgetPanel />{/if}
					<span data-tour="bell" class="contents"><NotificationBell /></span>
					<button
						type="button"
						data-tour="help"
						class="grid size-7 place-items-center rounded-md text-[13px] text-mut2 transition-colors hover:bg-white/5 hover:text-txt"
						title="新手引导"
						aria-label="新手引导"
						onclick={startTour}
					>?</button>
					{#if data.user}
						<span class="hidden text-txt2 sm:inline">{data.user.login}</span>
						<span class="hidden mx-1 text-mut2 sm:inline">·</span>
						<a href="/settings" data-tour="settings" class="text-acc/80 hover:text-acc">
							<span class="hidden sm:inline">已登录</span>
							<span class="sm:hidden" title="设置">⚙</span>
						</a>
					{:else}
						<span class="hidden text-mut2 sm:inline">游客只读 ·</span>
						<a href="/login" class="text-acc/80 hover:text-acc">
							<span class="hidden sm:inline">登录后可操作</span>
							<span class="sm:hidden">登录</span>
						</a>
					{/if}
				</div>
			</div>
		</header>

		<!-- /mindmap 全幅：关系图画布占满顶栏以下整个内容区（其余页面保持 max-w-6xl 居中） -->
		<main class="mx-auto {page.url.pathname === "/mindmap" ? "w-full px-3 pb-3" : "max-w-6xl px-3 py-4 sm:px-4 sm:py-5"}">
			{@render children()}
		</main>
	</div>

	{#if syPanel.v !== null}
		<!-- 思源阅读：左侧伴随面板（工单详情在右侧时并排展开）。
		     抽屉懒加载：marked + DOMPurify（约 30KB gzip）随组件 chunk——静态引到布局层
		     意味着每个页面（含登录页）首屏都背一份；两个抽屉都是纯 props 驱动，可安全动态加载 -->
		{#await import("#lib/components/SyDocDrawer.svelte") then M}
			{@const Sy = M.default}
			<Sy id={syPanel.v} onClose={closeSyPanel} />
		{/await}
	{/if}
	{#if docViewer.v?.kind === "gitea"}
		{#await import("#lib/components/DocDrawer.svelte") then M}
			{@const Doc = M.default}
			<Doc repo={docViewer.v.repo} path={docViewer.v.path} />
		{/await}
	{/if}

	<!-- 图片灯箱：阅读区图片放大（压在所有抽屉 / 面板之上） -->
	<Lightbox />

	<!-- 新手引导：首次进入自动开始，顶栏 ? 重看 -->
	<OnboardingTour />

	<!-- 版本号（右下角小字）：点击进入版本更新内容页。z-30 低于各抽屉遮罩，抽屉打开时自然被盖住 -->
	<a
		href="/changelog"
		class="fixed bottom-1.5 right-3 z-30 rounded px-1 font-mono text-[11px] text-mut2/70 transition-colors hover:text-acc"
		title="版本更新内容"
	>{APP_VERSION}</a>
</div>
