<script lang="ts">
	// ── 工单详情侧滑面板（门户内闭环：查看 / 认领 / 编辑 / 评论 / 换状态 / 派生子任务）──
	// 点遮罩或 ✕ 关闭。所有写操作走 /api/issues/[n]?repo=…|project=…（以登录者身份直达 Gitea）。
	// 评论草稿存 sessionStorage（按单隔离，误关不丢字）；Ctrl/⌘+Enter 快捷发送。
	import DOMPurify from "dompurify";
	import { marked } from "marked";
	import { untrack } from "svelte";
	import { fade, fly } from "svelte/transition";
	import { page } from "$app/state";
	import { refreshAll } from "$app/navigation";
	import LabelPicker from "#lib/components/LabelPicker.svelte";
	import NewIssueModal from "#lib/components/NewIssueModal.svelte";
	import { ALL_BUCKETS, bucketOf, BUCKET_STYLE } from "#lib/buckets.ts";
	import { roleStyle } from "#lib/issueChips.ts";
	import { parseDecision, parseDecisionQuestion, parseDecisionAfter } from "#lib/decisionOptions.ts";
	import { fmtCompact as fmtTok } from "#lib/format.ts";
import { pref, togglePinned, isColPinnable, DEFAULT_COLUMNS } from "#lib/stores/prefs.svelte.ts";
import StateIcon from "#lib/components/StateIcon.svelte";
import { makeNameLookup } from "#lib/members.ts";
	import { renderTitle } from "#lib/titleMd.ts";
	import { openDoc, syPanel, closeSyPanel } from "#lib/stores/docViewer.svelte.ts";
	import { lightbox } from "#lib/stores/lightbox.svelte.ts";
	import { palette } from "#lib/stores/palette.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { enhanceHtml, handleRichClick } from "#lib/richText.ts";
	import { dur } from "#lib/motion.ts";

	interface L {
		name: string;
		color: string;
	}
	interface Rel {
		n: number;
		title: string;
		state: string;
		bucket: string;
	}
	interface Issue {
		number: number;
		title: string;
		body: string;
		state: string;
		labels: string[];
		labelColors: L[];
		assignees: string[];
		author: string;
		refs: Array<{ text: string; url: string }>;
		related: Rel[];
		children: Rel[];
		created: string;
		updated: string;
		due: string | null;
	}
	interface Comment {
		id: number;
		login: string;
		created: string;
		updated?: string; // 最后编辑时间（与 created 不同 = 改过）
		body: string;
	}
	/** 翻页队列里的一张单（由页面按当前视图顺序给出） */
	interface NavItem {
		n: number;
		repo?: string;
		title?: string;
	}
	interface LabelOpt {
		id: number;
		name: string;
		color: string;
	}
	interface Member {
		login: string;
		fullName: string;
		alias?: string;
		displayName?: string;
	}

	let {
		number,
		repo,
		project = "all",
		loggedIn,
		isAdmin = false,
		login = "",
		labels = [],
		members = [],
		onClose,
		onSelect,
		onActionDone,
		siblings = [],
		pulse = 0
	}: {
		number: number;
		repo?: string; // 跨仓直达（聚合视图 / 通知中心）：优先于 project 定位仓库
		project?: string;
		loggedIn: boolean;
		isAdmin?: boolean;
		login?: string;
		labels?: LabelOpt[];
		members?: Member[];
		onClose: () => void;
		onSelect?: (n: number, repo?: string) => void;
		onActionDone?: () => void;
		siblings?: NavItem[]; // 当前视图里的工单顺序（列表排序 / 看板列序）：上一张 / 下一张按它走
		pulse?: number; // 工单更新脉搏（issuePulse.id）：变化时静默重拉详情
	} = $props();

	const giteaBase: string = page.data.urls?.gitea ?? "";

	let issue = $state<Issue | null>(null);
	let issueRepo = $state("");
	let comments = $state<Comment[]>([]);
	let error = $state("");
	let busy = $state(false);
	let opError = $state("");
	// 会话里的 Gitea 令牌已失效（服务端已回退制作人令牌只读打开）：操作前需重新登录
	let authStale = $state(false);
	function relogin() {
		void fetch("/auth/logout", { method: "POST" }).finally(() => {
			location.href = "/login";
		});
	}
	let commentText = $state("");
	let sendBusy = $state(false);

	// ── 面板宽度：默认当前网页的一半；右缘手柄可拖拽调宽（与思源面板同交互），持久化 ──
	// 组件只在点击工单时实例化（纯客户端），初始宽可同步读 localStorage / 视口，无闪变。
	// 拖拽位移按根节点 zoom 换算（html zoom = 字号缩放，clientX 是视觉像素）。
	const LS_WIDTH = "issue_drawer_w";
	let panelW = $state<number | null>(null);
	let resizing = $state<{ startX: number; startW: number } | null>(null);
	let vw = $state(typeof window !== "undefined" ? window.innerWidth : 1440);
	function cssZoom(): number {
		// 根节点缩放实测比值（getComputedStyle().zoom 在部分 Chromium 版本返回倒数，不可信——
		// 与连线层同方案：视觉宽 ÷ 布局宽）
		const de = document.documentElement;
		return de.offsetWidth > 0 ? de.getBoundingClientRect().width / de.offsetWidth : 1;
	}
	function clampW(w: number): number {
		const maxW = vw / cssZoom() - 380; // 右侧至少留 380 看列表 / 看板
		return Math.min(Math.max(w, 380), Math.max(420, maxW));
	}
	function defaultW(): number {
		return clampW(Math.round(window.innerWidth / cssZoom() / 2)); // 当前网页宽度的一半
	}
	if (typeof window !== "undefined") {
		vw = window.innerWidth;
		const saved = Number(localStorage.getItem(LS_WIDTH) ?? "0");
		panelW = saved >= 380 ? clampW(saved) : defaultW();
		if (!saved) {
			// 根节点 zoom 由布局层 effect 设置，可能晚于本组件初始化（初测缩放=1 会多算 25%）：
			// 下一帧重测一次默认宽；用户已拖动或已存档则不覆盖
			requestAnimationFrame(() => {
				if (!userAdjusted && !localStorage.getItem(LS_WIDTH)) panelW = defaultW();
			});
		}
	}
	let userAdjusted = false;
	function startResize(e: PointerEvent) {
		// 不 preventDefault：会抑制后续 dblclick（双击恢复默认失效）；拖拽期间屏蔽文本选择
		userAdjusted = true;
		resizing = { startX: e.clientX, startW: panelW ?? defaultW() };
		document.body.style.userSelect = "none";
	}
	function onResizeMove(e: PointerEvent) {
		if (!resizing) return;
		panelW = clampW(Math.round(resizing.startW + (e.clientX - resizing.startX) / cssZoom()));
	}
	function endResize() {
		if (!resizing) return;
		resizing = null;
		document.body.style.userSelect = "";
		if (panelW) localStorage.setItem(LS_WIDTH, String(panelW));
	}
	function resetWidth() {
		localStorage.removeItem(LS_WIDTH);
		panelW = defaultW();
	}
	function onWinResize() {
		vw = window.innerWidth;
		if (panelW) panelW = clampW(panelW);
	}

	// 编辑态
	let editing = $state(false);
	let editTitle = $state("");
	let editBody = $state("");
	let editLabels = $state<string[]>([]);
	let editAssignees = $state<string[]>([]);
	let editDue = $state("");
	let showAssignEditor = $state(false);

	// 子任务派生
	let showChild = $state(false);

	// 标签选项：跨仓时按单所在仓库实时拉取（LabelPicker 展示的是仓库真实标签表）
	let metaLabels = $state<LabelOpt[] | null>(null);
	const labelOpts = $derived(repo ? (metaLabels ?? labels) : labels);
	$effect(() => {
		metaLabels = null; // 切换单据时重置
		if (!repo) return;
		fetch(`/api/meta?repo=${encodeURIComponent(repo)}`)
			.then((r) => (r.ok ? r.json() : null))
			.then((d) => {
				if (d?.ok && Array.isArray(d.labels) && d.labels.length) metaLabels = d.labels;
			})
			.catch(() => {});
	});

	const apiQuery = $derived(repo ? "repo=" + encodeURIComponent(repo) : "project=" + encodeURIComponent(project));
	const api = $derived(`/api/issues/${number}?${apiQuery}`);
	const fmtTime = (iso: string) => (iso ?? "").slice(0, 16).replace("T", " ");
	/** 错误文案：Error 对象取 message（String(e) 会带 "Error: " 前缀，显示在报错框里是噪声） */
	const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
	/** Markdown → 净化后的 HTML（正文与评论共用同一套渲染管线） */
	function renderMd(src: string): string {
		// 安3：SSR 没有 DOM 时 DOMPurify.sanitize 是恒等返回（原样放行）——
		// 本组件只在客户端渲染，但加一道保险：环境不支持时宁可渲染为空
		if (!DOMPurify.isSupported) return "";
		return DOMPurify.sanitize(marked.parse(src ?? "", { async: false, gfm: true, breaks: true }) as string, {
			// 评论/正文来自所有登录用户：禁掉脚本、样式、嵌入框与表单，保留任务清单勾选框
			FORBID_TAGS: ["style", "iframe", "form", "script"],
			FORBID_ATTR: ["style", "onerror", "onclick", "onload"],
			ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i
		});
	}
	/**
	 * 链接重写：
	 *   /attachments/…        → Gitea 域附件
	 *   相对路径 rules/xxx.md → /api/resolve-link（先查工单所在仓，再回退规则仓；
	 *                            都没有则落 /link-miss 说明页——多半是工程内本地文档）
	 */
	function absolutizeLinks(html: string): string {
		const base = giteaBase;
		return html.replace(/(href|src)="([^"]*)"/g, (m, attr: string, href: string) => {
			if (/^(https?:|mailto:|data:|#)/i.test(href)) return m;
			let abs: string;
			if (href.startsWith("/")) {
				abs = base + href;
			} else {
				// marked 会预先 encodeURI（中文已成 %E5…），先解码还原原文再统一编码一次
				let raw = href;
				try {
					raw = decodeURIComponent(href);
				} catch {
					/* 已是原文则保持 */
				}
				abs = `/api/resolve-link?repo=${encodeURIComponent(issueRepo)}&path=${encodeURIComponent(raw)}`;
			}
			const blank = attr === "href" ? ' target="_blank" rel="noreferrer"' : "";
			return `${attr}="${abs}"${blank}`;
		});
	}
	function renderRich(src: string): string {
		// 阅读增强放在最后：链接重写只认 href/src，复制按钮 / 懒加载属性不受影响
		return enhanceHtml(absolutizeLinks(renderMd(src)));
	}
	/** 资源区链接：仓库相对路径 → 门户内文档抽屉；其它 → 外链地址 */
	function isRepoRelPath(href: string): boolean {
		const h = (href ?? "").trim();
		return !!h && !h.startsWith("#") && !/^(https?:|mailto:|\/)/i.test(h);
	}
	function refHref(href: string): string {
		const h = (href ?? "").trim();
		if (!h || h.startsWith("#")) return "";
		if (/^(https?:|mailto:)/i.test(h)) return h;
		if (h.startsWith("/")) return giteaBase + h;
		return `/api/resolve-link?repo=${encodeURIComponent(issueRepo)}&path=${encodeURIComponent(h)}`;
	}
	function openRef(e: MouseEvent, url: string) {
		if (!isRepoRelPath(url)) return; // 外链 a 默认行为
		e.preventDefault();
		openDoc(issueRepo, url.trim());
	}
	/** 正文 / 评论点击：复制代码、图片放大优先；其余走仓库相对链接（经 resolve-link 重写）→ 门户内文档抽屉 */
	function onBodyClick(e: MouseEvent) {
		if (handleRichClick(e, e.currentTarget as HTMLElement)) return;
		const a = (e.target as HTMLElement)?.closest?.("a");
		if (!a) return;
		const href = a.getAttribute("href") ?? "";
		if (!href.startsWith("/api/resolve-link")) return;
		e.preventDefault();
		const q = new URLSearchParams(href.split("?")[1] ?? "");
		const r = q.get("repo");
		const p = q.get("path");
		if (r && p) openDoc(r, p);
	}
	const bodyHtml = $derived(issue ? renderRich(issue.body) : "");
	/** 评论 id → HTML；一次算好，避免模板每次更新重复渲染 */
	const commentHtml = $derived.by(() => {
		const m = new Map<number, string>();
		for (const c of comments) m.set(c.id, renderRich(c.body));
		return m;
	});
	const canAct = $derived(loggedIn && !!issue && (isAdmin || issue.assignees.length === 0 || issue.assignees.includes(login)));
	/** 账号 → 中文别名（没有别名则回退 Gitea 全名；再没有就显示账号本身） */
	const nameOf = $derived(makeNameLookup(members));

	// 评论草稿：按 单号+仓库 隔离，误关抽屉不丢字
	const draftKey = $derived(`portal_comment_draft:${repo || project}:${number}`);

	// ── 上一张 / 下一张：按页面给的当前视图顺序（列表筛选排序 / 看板列序 / 总览分区）连续看单 ──
	// 当前单不在队列里（通知直达的旧单、刷新后移出了筛选结果）时不显示翻页。
	// （评论编辑态声明在这里：下面的判断要用，实现在「评论编辑 / 删除」一节）
	let editCommentId = $state<number | null>(null);
	let editCommentText = $state("");
	let commentBusyId = $state<number | null>(null); // 正在保存 / 删除的那条评论
	// 当前单所在仓库（翻页定位用）：页面给了 repo 以它为准——切单的那一瞬间它就指向目标单；
	// 否则用详情返回的实际仓。不能先看 issueRepo：它要等新单加载完才更新，跨仓切单时翻页控件会先消失再出现。
	const curRepo = $derived(repo || issueRepo || "");
	const navList = $derived.by(() => {
		const list = siblings;
		const cur = curRepo + "#" + number;
		return list.some((s) => (s.repo ?? repo ?? "") + "#" + s.n === cur) ? list : [];
	});
	const navIdx = $derived.by(() => {
		const cur = curRepo + "#" + number;
		return navList.findIndex((s) => (s.repo ?? repo ?? "") + "#" + s.n === cur);
	});
	const prevItem = $derived(navIdx > 0 ? navList[navIdx - 1] : null);
	const nextItem = $derived(navIdx >= 0 && navIdx < navList.length - 1 ? navList[navIdx + 1] : null);
	/** 翻页期间不应切单的情形：编辑中 / 操作进行中 / 派生子任务中（切了会丢草稿） */
	const navLocked = $derived(editing || busy || sendBusy || showChild || editCommentId !== null);
	const navTitle = (s: NavItem | null) => (s ? `#${s.n}${s.repo && s.repo !== curRepo ? "（" + s.repo + "）" : ""}${s.title ? " " + s.title : ""}` : "");
	function goStep(item: NavItem | null) {
		if (!item || navLocked) return;
		closeSyPanel(); // 思源伴随面板跟着上一张走
		onSelect?.(item.n, item.repo);
	}

	// ── 跳转历史：从关联 / 子任务点到另一张单时入栈，顶栏「←」可逐级返回 ──
	// 上一张/下一张（J/K）是队列顺序走查，不算跳转、不入栈。
	let navHistory = $state<Array<{ n: number; repo?: string }>>([]);
	const canNavBack = $derived(navHistory.length > 0);
	function jumpTo(n: number, r?: string) {
		if (!issue || navLocked) return;
		const cur = { n: issue.number, repo: issueRepo || repo || undefined };
		const top = navHistory[navHistory.length - 1];
		if (!top || top.n !== cur.n || (top.repo ?? "") !== (cur.repo ?? "")) {
			navHistory = [...navHistory, cur].slice(-30); // 多级跳转栈上限 30 级
		}
		closeSyPanel();
		onSelect?.(n, r);
	}
	function goNavBack() {
		const prev = navHistory[navHistory.length - 1];
		if (!prev || navLocked) return;
		navHistory = navHistory.slice(0, -1); // 返回本身不再入栈
		closeSyPanel();
		onSelect?.(prev.n, prev.repo);
	}

	// draftKeyAtStart 必须在任何 await 之前取出：页面里的写法是 {#if openIssue !== null}<IssueDrawer number={openIssue.n}>，
	// 抽屉关掉后 openIssue 已是 null，await 之后再读依赖 number / repo 的派生值会抛 null.n
	//（实测事故：详情还没加载完就按 Esc 关闭）。
	//
	// 切单不重挂组件（点关联单 / 上一张下一张），所以这里要自己管四件事：
	//   · loadSeq：请求序号。连点几下「下一张」会有多个详情请求在途，迟到的旧响应不能盖掉新单
	//   · viewKey：当前展示的单（仓库 + 编号）。换了单才清上一张留下的报错 / Token 成本 / 评论编辑态；
	//     仓库以页面给的 repo 为准——跨仓同号（repoA#4 → repoB#4）编号没变，同样是换单
	//   · switching：换单期间旧内容压暗暂不可点，避免把上一张的内容当成新单看
	//   · 超时：详情请求 30s 没返回按失败处理，压暗状态不会一直挂着
	let loadSeq = 0;
	let viewKey = "";
	let switching = $state(false);
	let bodyEl: HTMLElement | undefined = $state();
	const LOAD_TIMEOUT_MS = 30_000;
	async function load(draftKeyAtStart = draftKey) {
		const numAtStart = number; // 同理：await 之前取
		const repoAtStart = issueRepo || repo || "";
		const seq = ++loadSeq;
		const key = (repo || issueRepo || "") + "#" + numAtStart;
		const switched = key !== viewKey;
		viewKey = key;
		error = "";
		editing = false;
		decPicked = "";
		decNote = "";
		decNotifyOverride = null;
		authStale = false;
		if (switched) {
			opError = "";
			cost = null;
			editCommentId = null;
			switching = true;
		}
		const ctl = new AbortController();
		const timer = setTimeout(() => ctl.abort(), LOAD_TIMEOUT_MS);
		try {
			const r = await fetch(api, { signal: ctl.signal });
			const d = await r.json();
			if (seq !== loadSeq) return; // 已切到别的单：丢弃迟到的旧响应
			if (!d.ok) throw new Error(d.error ?? "加载失败");
			issue = d.issue;
			authStale = !!d.authStale;
			if (typeof d.repo === "string" && d.repo) issueRepo = d.repo;
			comments = d.comments ?? [];
			commentText = sessionStorage.getItem(draftKeyAtStart) ?? "";
			void refreshCost((issueRepo || repoAtStart) + "#" + numAtStart);
		} catch (e) {
			if (seq !== loadSeq) return;
			error = ctl.signal.aborted ? "加载超时，请重试" : errMsg(e).slice(0, 100);
			// 换单失败：不留上一张的内容——否则页面上是旧单，「认领 / 完成」这些按钮却操作新单
			if (switched) {
				issue = null;
				comments = [];
			}
		} finally {
			clearTimeout(timer);
			if (seq === loadSeq) switching = false;
		}
	}
	$effect(() => {
		number;
		repo;
		// untrack：load 开头会同步读 issueRepo 等状态，不隔离的话首次加载后 issueRepo 由空变成
		// 实际仓库名会把这个 effect 再触发一次——每开一张单都白拉一遍详情（含一串 Gitea 请求）
		untrack(() => {
			// 换单回到顶部，不停在上一张的滚动位置（首次打开时正文还没渲染，不用管）
			if (bodyEl && viewKey !== (repo || issueRepo || "") + "#" + number) bodyEl.scrollTo({ top: 0 });
			void load();
		});
	});

	// 工单有更新（pulse 变化）时静默重拉详情与评论；编辑 / 操作进行中不打扰（load 会关掉编辑态）
	async function refresh() {
		if (editing || busy || sendBusy) return;
		const seq = loadSeq; // 重拉期间切了单（loadSeq 变了）则丢弃
		try {
			const r = await fetch(api);
			const d = await r.json();
			if (seq !== loadSeq || !d.ok) return;
			issue = d.issue;
			authStale = !!d.authStale;
			if (typeof d.repo === "string" && d.repo) issueRepo = d.repo;
			comments = d.comments ?? [];
			// 上一轮 load 还没返回（慢或卡住）时脉搏先把当前单拉回来了：以这次为准，旧请求作废
			if (switching) {
				loadSeq++;
				switching = false;
				void refreshCost((issueRepo || repo || "") + "#" + number);
			}
		} catch {
			/* 静默：下轮脉搏再试 */
		}
	}
	let pulseInit = false;
	let seenPulse = 0;

	// ── 成本区块（issue_rollup 只读快照：本机日报链路归集的 Token 与耗时）──
	// 模块级 60s 缓存：同一批抽屉开合只打一次 /api/issues/costs
	interface CostRow {
		repo: string;
		n: number;
		total: number;
		input: number;
		cache_read: number;
		output: number;
		reqs: number;
		turns: number;
		cache_hit: number | null;
		life_min: number;
		queue_min: number;
		exec_min: number;
		active_min: number;
		idle_pct: number;
		commits: number;
		comments: number;
		participants: number;
		reworks: number;
		rework_tokens?: number;
		rework_min?: number;
		sessions: number;
		computed_at: string;
	}
	let costCache: { at: number; rows: CostRow[]; budgets: Record<string, number> } | null = null;
	let cost = $state<CostRow | null>(null);
	/** Token 预算（界面以万显示，存储为 Token）与异常偏高标记（≥ 同类中位数 3 倍） */
	let budgetsMap = $state<Record<string, number>>({});
	let costHigh = $state(false);
	let budgetInput = $state("");
	let budgetBusy = $state(false);
	// 「大约多久」（预计投入分钟数，规划 §8.5）：任何登录成员可填，总览「等你处理」显示并按它排序
	let etaMin = $state("");
	let etaBusy = $state(false);
	let etaSaved = $state(false);
	const costKey = $derived((issueRepo || repo || "") + "#" + number);
	const budgetTok = $derived(budgetsMap[costKey] ?? null);
	const budgetOver = $derived(budgetTok != null && !!cost && cost.total > budgetTok);
	function fmtMin(m: number | null | undefined): string {
		if (!m || m <= 0) return "—";
		if (m < 60) return Math.round(m) + "m";
		return Math.floor(m / 60) + "h" + String(Math.round(m % 60)).padStart(2, "0") + "m";
	}
	async function refreshCost(key = (issueRepo || repo || "") + "#" + number) {
		try {
			if (!costCache || Date.now() - costCache.at > 60_000) {
				const r = await fetch("/api/issues/costs");
				const d = await r.json();
				costCache = {
					at: Date.now(),
					rows: (d.rows ?? []) as CostRow[],
					budgets: (d.budgets ?? {}) as Record<string, number>
				};
			}
			budgetsMap = costCache.budgets;
			budgetInput = budgetsMap[key] != null ? String(Math.round(((budgetsMap[key] as number) / 1e4) * 100) / 100) : "";
			cost = costCache.rows.find((c) => c.repo + "#" + c.n === key) ?? null;
			// 异常检测：Token 总 ≥ 有消耗工单中位数的 3 倍 → 标红（找瓶颈用，不是 KPI）
			const ts = costCache.rows.filter((c) => c.total > 0).map((c) => c.total).sort((a, b) => a - b);
			const mid = ts.length ? (ts.length % 2 ? ts[(ts.length - 1) / 2] : (ts[ts.length / 2 - 1] + ts[ts.length / 2]) / 2) : 0;
			costHigh = mid > 0 && !!cost && cost.total >= mid * 3;
		} catch {
			cost = null; // 快照未同步 / 不可达：静默隐藏成本区块
		}
		// 「大约多久」（独立小表，读不到静默留空）
		try {
			const [r2, n2] = key.split("#");
			const er = await fetch(`/api/issues/${n2}/eta?${r2 ? "repo=" + encodeURIComponent(r2) : apiQuery}`);
			const ed = await er.json();
			etaMin = ed?.ok && ed.minutes ? String(ed.minutes) : "";
		} catch {
			etaMin = "";
		}
	}
	const canSetBudget = $derived(loggedIn && isAdmin && !authStale);
	async function saveEta(clear = false) {
		const repoAtStart = issueRepo || repo;
		etaBusy = true;
		etaSaved = false;
		opError = "";
		try {
			const r = await fetch(`/api/issues/${number}/eta?${repoAtStart ? "repo=" + encodeURIComponent(repoAtStart) : apiQuery}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ minutes: clear || !etaMin ? 0 : Math.round(Number(etaMin)) })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			etaMin = d.minutes ? String(d.minutes) : "";
			etaSaved = true;
			setTimeout(() => (etaSaved = false), 2000);
			await refreshAll();
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			etaBusy = false;
		}
	}
	async function saveBudget(clear = false) {
		const keyAtStart = costKey; // await 之前取（见 load 的说明）
		const repoAtStart = issueRepo || repo;
		budgetBusy = true;
		opError = "";
		try {
			const r = await fetch(`/api/issues/${number}/budget?${repoAtStart ? "repo=" + encodeURIComponent(repoAtStart) : apiQuery}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ budget: clear || !budgetInput ? null : Math.round(Number(budgetInput) * 1e4) })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			if (costCache) {
				const next = { ...costCache.budgets };
				if (d.budget) next[keyAtStart] = d.budget as number;
				else delete next[keyAtStart];
				costCache = { ...costCache, budgets: next };
				budgetsMap = next;
			}
			budgetInput = d.budget ? String(Math.round(((d.budget as number) / 1e4) * 100) / 100) : "";
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			budgetBusy = false;
		}
	}
	$effect(() => {
		if (!pulseInit) {
			pulseInit = true;
			seenPulse = pulse; // 首拍只立基线（挂载时 load() 刚拉过）
			return;
		}
		if (pulse !== seenPulse) {
			seenPulse = pulse;
			void refresh();
		}
	});

	function saveDraft() {
		try {
			sessionStorage.setItem(draftKey, commentText);
		} catch {
			/* 隐私模式忽略 */
		}
	}
	function clearDraft(key = draftKey) {
		try {
			sessionStorage.removeItem(key);
		} catch {
			/* 忽略 */
		}
	}

	async function op(payload: Record<string, unknown>, okMsg?: string) {
		const key = draftKey; // await 之前取（见 load 的说明）
		opError = "";
		busy = true;
		try {
			const r = await fetch(api, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload)
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "操作失败");
			await load(key);
			onActionDone?.();
			if (okMsg) {
				commentText = "";
			}
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			busy = false;
		}
	}

	function startEdit() {
		if (!issue) return;
		editTitle = issue.title;
		editBody = issue.body;
		editLabels = [...issue.labels].filter((l) => !l.startsWith("status:"));
		editAssignees = [...issue.assignees];
		editDue = issue.due ? issue.due.slice(0, 10) : "";
		editing = true;
	}

	async function saveEdit() {
		const payload: Record<string, unknown> = {};
		if (editTitle.trim() !== issue?.title) payload.title = editTitle;
		if (editBody !== issue?.body) payload.body = editBody;
		// 标签：去掉废弃 status:*，提交用户选的
		const next = [...editLabels].sort();
		const curClean = [...(issue?.labels ?? [])].filter((l) => !l.startsWith("status:")).sort();
		if (JSON.stringify(next) !== JSON.stringify(curClean)) payload.labels = next;
		if (JSON.stringify(editAssignees) !== JSON.stringify(issue?.assignees ?? [])) payload.assignees = editAssignees;
		const nextDue = editDue ? new Date(editDue + "T23:59:59+08:00").toISOString() : null;
		if ((nextDue ?? null) !== (issue?.due ?? null)) payload.due = nextDue;
		if (Object.keys(payload).length === 0) {
			editing = false;
			return;
		}
		await op(payload);
		editing = false;
	}

	function insertMention(mLogin: string) {
		const tag = `@${mLogin} `;
		commentText = commentText && !commentText.endsWith(" ") && !commentText.endsWith("\n") ? `${commentText} ${tag}` : `${commentText}${tag}`;
	}

	async function sendComment(e?: SubmitEvent | KeyboardEvent) {
		e?.preventDefault();
		if (!commentText.trim()) return;
		const key = draftKey; // await 之前取（见 load 的说明）
		opError = "";
		sendBusy = true;
		try {
			const r = await fetch(api, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ body: commentText })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "评论失败");
			commentText = "";
			clearDraft(key);
			// 编辑到一半去发评论：刷新后保持编辑态（editTitle/editBody 不被 load 清空，输入不丢）
			const wasEditing = editing;
			await load(key);
			if (wasEditing) editing = true;
			onActionDone?.();
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			sendBusy = false;
		}
	}

	function commentKeydown(e: KeyboardEvent) {
		// Ctrl/⌘ + Enter 快捷发送
		if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void sendComment();
		}
	}

	// ── 评论编辑 / 删除：只能动自己的（管理员可动任何人的）；走 /api/issues/[n]/comments/[id] ──
	// 会话 token 失效（authStale）时服务端会回退制作人令牌只读打开，写操作前需重新登录，所以不亮按钮。
	// （editCommentId / editCommentText / commentBusyId 的声明在上方翻页一节）
	const canEditComment = (c: Comment) => loggedIn && !authStale && (isAdmin || c.login === login);
	/** 评论接口定位仓库：详情返回的实际仓 → 页面给的 repo → 项目 */
	const commentApi = (id: number) =>
		`/api/issues/${number}/comments/${id}?${issueRepo || repo ? "repo=" + encodeURIComponent(issueRepo || repo || "") : apiQuery}`;
	function startCommentEdit(c: Comment) {
		editCommentId = c.id;
		editCommentText = c.body;
	}
	async function saveCommentEdit() {
		const id = editCommentId;
		if (id === null || !editCommentText.trim()) return;
		const key = draftKey; // await 之前取（见 load 的说明）
		opError = "";
		commentBusyId = id;
		try {
			const r = await fetch(commentApi(id), {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ body: editCommentText })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			editCommentId = null;
			await load(key);
			onActionDone?.();
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			commentBusyId = null;
		}
	}
	async function removeComment(c: Comment) {
		if (!confirm("删除这条评论？删除后无法恢复。")) return;
		const key = draftKey; // await 之前取（见 load 的说明）
		opError = "";
		commentBusyId = c.id;
		try {
			const r = await fetch(commentApi(c.id), { method: "DELETE" });
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "删除失败");
			await load(key);
			onActionDone?.();
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			commentBusyId = null;
		}
	}

	// 子任务派生完成：关弹窗 + 刷新抽屉（关联/子任务区）
	function childCreated() {
		showChild = false;
		void load();
		onActionDone?.();
	}

	const bucket = $derived(issue ? bucketOf(issue.labels, issue.state) : "");
	// ── 待拍板一键选择：解析正文「选项与推荐」，点选后自动回帖到 Gitea ──
	// agent 读评论首行「【拍板】选 X」即知结果，制作人不用再单独打字说明。
	const decisionOpts = $derived(issue ? parseDecision(issue.body) : []);
	const decQuestion = $derived(issue ? parseDecisionQuestion(issue.body) : "");
	let decPicked = $state(""); // 选中的选项 label；"__custom__" = 另写想法
	let decNote = $state("");
	let decBusy = $state(false);
	let decClose = $state(true); // 拍板后同时关闭本单（决策已落在评论里）
	let decNotify = $state(true); // 拍板后 @ 通知策划跟进
	let decNotifyOverride = $state<string | null>(null); // 用户改过的 @ 对象；null = 用默认
	// 默认 @ 建单人（建拍板单的策划）；建单人不是策划号时回退设置里的策划账号。
	// 策划账号来自设置表 role_assign_map（角色 → 自动指派账号），由布局层下发
	const plannerAgent = $derived((page.data.roleAssignMap as Record<string, string> | undefined)?.["策划"] ?? "");
	const decNotifyTo = $derived(
		decNotifyOverride ?? (issue?.author && plannerAgent && issue.author === plannerAgent ? issue.author : plannerAgent)
	);
	const decAfter = $derived(issue ? parseDecisionAfter(issue.body) : "");
	const showDecision = $derived(!!issue && !editing && loggedIn && bucket === "待拍板");
	async function confirmDecision() {
		if (!issue || decBusy) return;
		const custom = decPicked === "__custom__";
		if (custom && !decNote.trim()) {
			opError = "另选方案要先写想法";
			return;
		}
		if (!custom && !decPicked) return;
		const key = draftKey;
		decBusy = true;
		opError = "";
		try {
			// @ 策划跟进：多个账号空格分隔，逐个补 @（webhook 会提取 mentions → 铃铛 + 微信播报）
			const atLine = (() => {
				if (!decNotify || !decNotifyTo.trim()) return "";
				const names = decNotifyTo
					.trim()
					.split(/\s+/)
					.map((s) => s.replace(/^@/, ""))
					.filter(Boolean);
				return names.length ? names.map((s) => "@" + s).join(" ") + " " : "";
			})();
			const follow = decAfter ? "拍板之后：" + decAfter : "";
			const notifyLine = custom
				? atLine + "制作人另选了方向，请评估并按此拆单跟进" + (follow ? "。" + follow : "")
				: atLine + "请按拍板结果跟进" + (follow ? "。" + follow : "");
			const body = custom
				? "【拍板】另选方案：" + decNote.trim() + (notifyLine ? "\n" + notifyLine : "") + "\n\n（经门户详情页一键拍板，自动回复）"
				: "【拍板】选 " + decPicked + (decNote.trim() ? "\n补充：" + decNote.trim() : "") + (notifyLine ? "\n" + notifyLine : "") + "\n\n（经门户详情页一键拍板，自动回复）";
			const r = await fetch(api, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ body })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "拍板失败");
			if (decClose) await op({ bucket: "已完成" });
			decPicked = "";
			decNote = "";
			decNotifyOverride = null;
			await load(key);
			onActionDone?.();
		} catch (e) {
			opError = errMsg(e).slice(0, 120);
		} finally {
			decBusy = false;
		}
	}
	// ── 固定置顶（本机偏好，设置→工作流「可固定」按列放开）──
	// 完成列一律不可固定；其余列缺省允许。挂起/升级等没有自己列的状态按看板折入列判断
	//（挂起→进行中、升级→待拍板、其它→待认领），与卡片实际显示的列保持一致。
	const ORPHAN_HOST: Record<string, string> = { 挂起: "进行中", 升级: "待拍板" };
	const canPin = $derived.by(() => {
		if (!issue) return false;
		const cols = pref.v.columns ?? DEFAULT_COLUMNS;
		const target = cols.some((c) => c.name === bucket) ? bucket : (ORPHAN_HOST[bucket] ?? "待认领");
		const c = cols.find((c) => c.name === target);
		return c ? isColPinnable(c) : false;
	});
	const isPinned = $derived(
		!!issue && (pref.v.pinned ?? []).includes((issueRepo || repo || "") + "#" + number)
	);
	const BUCKETS = ALL_BUCKETS;

	/** 关闭自己：连带收起左侧思源面板（点空白 / ✕ / Esc 同口径）。
	 *  层级模型：列表 → 工单（左）→ 思源资源（左，覆盖工单）→ 点空白逐层返回。 */
	function closeSelf() {
		closeSyPanel();
		onClose();
	}

	function onKeydown(e: KeyboardEvent) {
		if (lightbox.v || palette.open) return; // 灯箱 / 命令面板开着：Esc 只关最上层
		if (e.key === "Escape") {
			if (editing || showChild) return;
			// 评论编辑中：Esc 先退出编辑，不关抽屉
			if (editCommentId !== null) {
				editCommentId = null;
				return;
			}
			// Esc 优先只关一层：思源面板开着 → 只关面板露出工单；否则关工单
			if (syPanel.v) closeSyPanel();
			else closeSelf();
			return;
		}
		// J / K：下一张 / 上一张（输入框内不触发；与列表页的 / 搜索、n 新建同一套按键约定）
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
		if (navLocked) return;
		if (e.key === "j" || e.key === "J") {
			if (!nextItem) return;
			e.preventDefault();
			goStep(nextItem);
		} else if (e.key === "k" || e.key === "K") {
			if (!prevItem) return;
			e.preventDefault();
			goStep(prevItem);
		}
	}
</script>

<svelte:window onkeydown={onKeydown} onpointermove={onResizeMove} onpointerup={endResize} onresize={onWinResize} />

<button
	type="button"
	class="fixed inset-0 z-40 cursor-default bg-black/50"
	aria-label="关闭详情"
	onclick={closeSelf}
	transition:fade={{ duration: dur(160) }}
></button>

<!-- 从网页左缘滑出；宽度默认网页一半，右缘手柄拖拽调宽（同思源面板，持久化、双击恢复默认） -->
<aside
	aria-label="工单详情"
	style={!device.mobile && panelW ? `width:${panelW}px` : ""}
	class="fixed inset-y-0 left-0 z-50 flex w-full flex-col border-r border-line bg-panel shadow-2xl md:max-w-none"
	transition:fly={{ x: -48, duration: dur(200) }}
>
	<!-- 拖拽调宽手柄（覆盖右缘，热区加宽） -->
	<div
		role="separator"
		aria-orientation="vertical"
		aria-label="拖动调整面板宽度"
		class="absolute inset-y-0 right-0 z-10 hidden w-2 cursor-col-resize bg-transparent transition-colors hover:bg-acc/40 md:block {resizing
			? 'bg-acc/60'
			: ''}"
		title="拖动调整宽度（双击恢复默认）"
		onpointerdown={startResize}
		ondblclick={resetWidth}
	></div>
	{#if error}
		<div class="m-4 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300">
			{error}
			{#if error.includes("重新登录")}
				<div class="mt-2">
					<button
						type="button"
						class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-xs text-acc hover:bg-acc/25"
						onclick={relogin}
					>重新登录</button>
				</div>
			{/if}
		</div>
		<div class="flex justify-center">
			<button type="button" class="rounded-md border border-line2 px-3 py-1 text-xs text-txt2 hover:text-txt" onclick={() => void load()}>重试</button>
		</div>
	{/if}

	{#if issue && authStale}
		<div class="mx-4 mt-3 rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-300">
			登录凭据已失效（可能在其它设备登录过）：本单以只读方式打开，评论 / 编辑前请先
			<button type="button" class="font-medium text-acc underline underline-offset-2" onclick={relogin}>重新登录</button>。
		</div>
	{/if}

	{#if opError}
		<div class="mx-4 mt-3 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-xs text-red-300">
			{opError}
			{#if opError.includes("重新登录")}
				<button type="button" class="ml-2 rounded-md border border-acc/40 bg-acc/15 px-2 py-0.5 text-[11px] text-acc" onclick={relogin}>重新登录</button>
			{/if}
		</div>
	{/if}

	{#if issue}
		<!-- 顶栏（手机端按钮只留图标并允许换行） -->
			<div class="flex flex-wrap items-center gap-2 border-b border-line/60 px-3 py-2.5 sm:px-4 sm:py-3">
			{#if navHistory.length > 0}
				<button
					type="button"
					class="grid size-6 place-items-center rounded border border-line2 bg-panel2 text-[13px] leading-none text-mut2 transition-colors hover:border-acc/40 hover:text-txt disabled:opacity-40"
					disabled={navLocked}
					onclick={goNavBack}
					aria-label="返回上一张"
					title={"返回上一张：" + navTitle(navHistory[navHistory.length - 1])}
				>←</button>
			{/if}
			<span class="font-mono text-xs text-mut2">#{issue.number}</span>
			{#if issueRepo && repo}
				<span class="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-mut">{issueRepo}</span>
			{/if}
			{#if navList.length > 1}
				<!-- 上一张 / 下一张：按当前视图顺序连续看单；换单期间保持可点（连点连翻） -->
				<span class="flex items-center">
					<button
						type="button"
						class="grid size-6 place-items-center rounded-l border border-line2 bg-panel2 text-[13px] leading-none text-mut2 transition-colors hover:border-acc/40 hover:text-txt disabled:opacity-40"
						disabled={!prevItem || navLocked}
						onclick={() => goStep(prevItem)}
						aria-label="上一张"
						title={prevItem ? "上一张（K）：" + navTitle(prevItem) : "已是第一张"}
					>‹</button>
					<span class="border-y border-line2 bg-panel2 px-1.5 font-mono text-[11px] leading-6 text-mut2" title="当前队列第 {navIdx + 1} 张，共 {navList.length} 张 · J 下一张 / K 上一张">{navIdx + 1}/{navList.length}</span>
					<button
						type="button"
						class="grid size-6 place-items-center rounded-r border border-line2 bg-panel2 text-[13px] leading-none text-mut2 transition-colors hover:border-acc/40 hover:text-txt disabled:opacity-40"
						disabled={!nextItem || navLocked}
						onclick={() => goStep(nextItem)}
						aria-label="下一张"
						title={nextItem ? "下一张（J）：" + navTitle(nextItem) : "已是最后一张"}
					>›</button>
				</span>
			{/if}
			<span class="text-[11px] text-mut2" title="@{issue.author}">{nameOf(issue.author)} 创建</span>
			<!-- 换单期间按钮暂不可点：此时 api 已指向新单，照着旧内容点「认领」会操作到新单上 -->
			<div class="ml-auto flex flex-wrap items-center gap-1.5 transition-opacity sm:gap-2 {switching ? 'pointer-events-none opacity-50' : ''}">
				{#if loggedIn}
					{#if editing}
						<button
							type="button"
							disabled={busy}
							class="rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 disabled:opacity-50"
							onclick={() => (editing = false)}
						>取消</button>
						<button
							type="button"
							disabled={busy || !editTitle.trim()}
							class="rounded-md border border-acc/40 bg-acc/15 px-2.5 py-1 text-[12px] text-acc disabled:opacity-50"
							onclick={saveEdit}
						>{busy ? "保存中…" : "保存"}</button>
					{:else}
						{#if canAct && bucket !== "进行中" && issue.state === "open"}
							<button
								type="button"
								disabled={busy}
								title="认领（指派给我 + 进行中）"
								class="rounded-md border border-acc/30 bg-acc/10 px-2.5 py-1 text-[12px] text-acc transition-colors hover:bg-acc/20 disabled:opacity-50"
								onclick={() => op({ claim: true })}
								aria-label="认领（指派给我并切到进行中）"
							><span class="sm:hidden">👤</span><span class="hidden sm:inline">👤 认领</span></button>
						{/if}
						{#if canAct}
							<button
								type="button"
								disabled={busy}
								class="rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt disabled:opacity-50"
								onclick={startEdit}
								aria-label="编辑标题与正文"
							><span class="sm:hidden">✎</span><span class="hidden sm:inline">✎ 编辑</span></button>
						{/if}
						<button
							type="button"
							class="rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
							onclick={() => (showChild = true)}
								title="派生一张子任务 / 复验单（自动带上游单引用与标签）"
								aria-label="派生子任务"
							><span class="sm:hidden">＋</span><span class="hidden sm:inline">＋ 子任务</span></button>
						{#if canAct && issue.state === "open"}
							<button
								type="button"
								disabled={busy}
								class="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[12px] text-emerald-300 transition-colors hover:bg-emerald-400/20 disabled:opacity-50"
									onclick={() => op({ bucket: "已完成" })}
									aria-label="完成并关闭"
								><span class="sm:hidden">✅</span><span class="hidden sm:inline">✅ 完成并关闭</span></button>
						{:else if canAct}
							<button
								type="button"
								disabled={busy}
								class="rounded-md border border-acc/30 bg-acc/10 px-2.5 py-1 text-[12px] text-acc transition-colors hover:bg-acc/20 disabled:opacity-50"
									onclick={() => op({ bucket: "待认领" })}
									aria-label="重新打开"
								><span class="sm:hidden">🔄</span><span class="hidden sm:inline">🔄 重新打开</span></button>
						{/if}
					{/if}
				{:else}
					<span class="text-[11px] text-mut2">游客只读</span>
				{/if}
				{#if !editing && !switching && canPin}
					{@const pinKey = (issueRepo || repo || "") + "#" + issue.number}
					{@const isPinnedNow = (pref.v.pinned ?? []).includes(pinKey)}
					<button
						type="button"
						class="rounded-md border px-2.5 py-1 text-[12px] transition-colors {isPinnedNow
							? 'border-acc/60 bg-acc/15 text-acc'
							: 'border-line2 bg-panel2 text-txt2 hover:border-acc/40 hover:text-txt'}"
						title={isPinnedNow ? "取消固定（从看板列顶 / 列表置顶区移除）" : "固定置顶：看板列顶 + 列表置顶区（本机偏好）"}
						onclick={() => togglePinned(pinKey)}
					>📌 <span class="hidden sm:inline">{isPinnedNow ? "已固定" : "固定"}</span></button>
				{/if}
				<a
					href="{giteaBase}/{issueRepo}/issues/{issue.number}"
					target="_blank"
					rel="noreferrer"
					class="grid size-7 place-items-center rounded-md border border-line2 bg-panel2 text-mut2 hover:text-acc"
					title="在 Gitea 中打开（{issueRepo}）"
				>↗</a>
				<button
					type="button"
					class="grid size-7 place-items-center rounded-md border border-line2 bg-panel2 text-mut hover:text-txt"
					onclick={closeSelf}
					aria-label="关闭"
				>✕</button>
			</div>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto px-5 pb-5 transition-opacity duration-150 {switching ? 'pointer-events-none opacity-60' : ''}" bind:this={bodyEl}>
			<!-- 状态行 -->
			<div class="flex flex-wrap items-center gap-2 py-3 text-[12px]">
				{#if loggedIn && canAct && !editing}
					<!-- 状态下拉（换桶） -->
					<select
						class="rounded-md border border-line bg-panel2 px-2 py-1 text-[12px] text-txt2 outline-none"
						value={bucket}
						disabled={busy}
						onchange={(e) => op({ bucket: (e.currentTarget as HTMLSelectElement).value })}
					>
						{#each BUCKETS as b (b)}
							<option value={b}>{b}</option>
						{/each}
					</select>
				{:else}
					<span class="fd-badge {BUCKET_STYLE[bucket] ?? BUCKET_STYLE['其他']}"><StateIcon bucket={bucket} />{bucket}</span>
					<span class="rounded border px-1.5 py-0.5 {issue.state === 'open' ? 'border-acc/30 bg-acc/10 text-acc' : 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300'}">
						{issue.state === "open" ? "开启" : "已关闭"}
					</span>
				{/if}

				{#if editing}
					<span class="ml-auto flex items-center gap-1 text-[11px] text-mut2">
						截止
						<input
							type="date"
							bind:value={editDue}
							class="rounded-md border border-line bg-panel2 px-2 py-0.5 text-[11px] text-txt2 outline-none"
						/>
					</span>
				{:else if issue.due}
					<span class="ml-auto flex items-center gap-1 text-[11px] {new Date(issue.due) < new Date() && issue.state === 'open' ? 'text-red-300' : 'text-mut2'}">
						截止 {fmtTime(issue.due)}
						{#if new Date(issue.due) < new Date() && issue.state === "open"}<span class="rounded bg-red-400/20 px-1">已超期</span>{/if}
					</span>
				{/if}
			</div>

			<!-- 标签 / 指派 -->
			{#if editing}
				<div class="mb-4 space-y-3 rounded-lg border border-line/60 bg-panel2/40 p-3">
					<div>
						<div class="mb-1 text-[11px] text-mut2">标签</div>
						<LabelPicker labels={labelOpts} selected={editLabels} onToggle={(n) => (editLabels = editLabels.includes(n) ? editLabels.filter((x) => x !== n) : [...editLabels, n])} />
					</div>
					<div>
						<div class="mb-1 flex items-center justify-between">
							<span class="text-[11px] text-mut2">指派</span>
							<button type="button" class="text-[10px] text-acc/80 hover:text-acc" onclick={() => (showAssignEditor = !showAssignEditor)}>
								{showAssignEditor ? "收起" : "选择成员"}
							</button>
						</div>
							<div class="flex flex-wrap items-center gap-1.5">
								{#each editAssignees as a (a)}
									<span class="flex items-center gap-1 rounded-full bg-acc/10 px-2 py-0.5 text-[11px] text-acc/90" title="@{a}">
										@{nameOf(a)}
										<button type="button" class="text-acc/60 hover:text-red-300" onclick={() => (editAssignees = editAssignees.filter((x) => x !== a))}>×</button>
									</span>
								{/each}
								{#if showAssignEditor}
									{#each members.filter((m) => !editAssignees.includes(m.login)) as m (m.login)}
										<button
											type="button"
											class="rounded-full border border-line2 px-2 py-0.5 text-[11px] text-txt2 hover:border-acc/40 hover:text-txt"
											title="@{m.login}"
											onclick={() => (editAssignees = [...editAssignees, m.login])}
										>+ @{nameOf(m.login)}</button>
									{/each}
								{/if}
							</div>
					</div>
				</div>
				{:else}
					<div class="mb-3 flex flex-wrap items-center gap-1.5">
						{#each issue.labelColors as l, li (li)}
							<span class="rounded border border-line2 px-1.5 py-0.5 text-[11px] text-mut" style="background:#{l.color}22">{l.name}</span>
						{/each}
						{#each issue.assignees as a, ai (ai)}
							<span class="rounded-full px-1.5 py-0.5 text-[11px] {roleStyle(nameOf(a), a) || 'bg-acc/10 text-acc/90'}" title="@{a}">@{nameOf(a)}</span>
						{/each}
					</div>
				{/if}

			<!-- 标题 + 正文 -->
			{#if editing}
				<input
					type="text"
					bind:value={editTitle}
					class="mb-2 w-full rounded-md border border-line bg-panel2 px-3 py-2 text-[15px] font-semibold text-txt outline-none focus:border-acc/40"
					maxlength="200"
				/>
				<textarea
					bind:value={editBody}
					rows="12"
					class="w-full rounded-md border border-line bg-panel2 px-3 py-2 font-mono text-[12px] leading-relaxed text-txt2 outline-none focus:border-acc/40"
					placeholder="支持 Markdown。三段式：## 目标 / ## 验收 / ## 依据。引用其它工单写 #编号 即可建立关联。"
				></textarea>
				<div class="mt-1 text-right text-[10px] text-mut2">{editBody.length} / 8000 · 引用其它单写 #编号</div>
			{:else}
				<h2 class="issue-title mb-1 text-[17px] font-bold leading-snug text-txt">{@html renderTitle(issue.title)}</h2>
				<div class="mb-3 border-b border-line/60 pb-3 text-[11px] text-mut2">
					创建 {fmtTime(issue.created)} · 更新 {fmtTime(issue.updated)}
				</div>
				<div class="md-body text-[13px] leading-relaxed text-txt2" role="presentation" onclick={onBodyClick}>{@html bodyHtml}</div>

				<!-- 待拍板一键选择：解析正文「选项与推荐」排在正文后面；点选 / 另写想法，确认后自动以评论回帖 Gitea -->
				{#if showDecision}
					<!-- 美术清单 §1.3：决策区是全站视觉权重最高的块（8% 底 + 50% 描边 + 琥珀光晕 + 顶部渐变线） -->
					<div class="relative mt-4 overflow-hidden rounded-xl border border-warn/50 bg-warn/[0.08] p-4 shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-warn)_10%,transparent)]">
						<div class="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-transparent via-warn to-transparent"></div>
						<div class="mb-3 flex items-center gap-2">
							<span class="fd-badge fd-badge-l3 bg-warn/90 text-[#1a1206] border-warn"><StateIcon bucket="待拍板" />等你拍板</span>
							{#if decQuestion}<span class="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-txt line-clamp-2">{decQuestion}</span>{/if}
						</div>
						{#each decisionOpts as o (o.label)}
							<button
								type="button"
								class="mb-2 block w-full rounded-[10px] border border-l-[3px] px-3.5 py-3 text-left transition-colors {decPicked === o.label
									? 'border-warn border-l-warn bg-warn/[0.12]'
									: 'border-line2 border-l-transparent bg-panel2/60 hover:border-warn/40 hover:bg-warn/[0.05]'}"
								onclick={() => (decPicked = decPicked === o.label ? "" : o.label)}
							>
								<span class="flex flex-wrap items-center gap-2">
									<span class="text-[14px] font-semibold text-txt">{o.label}</span>
									{#if decPicked === o.label}<span class="ml-auto grid size-4.5 place-items-center rounded-full bg-warn text-[10px] font-bold text-[#1a1206]">✓</span>{/if}
									{#if o.recommended}<span class="fd-badge fd-badge-l1 border-done/40 bg-done/20 text-done">建单方推荐</span>{/if}
								</span>
								{#if o.detail}<span class="mt-1 block text-[12px] leading-relaxed text-txt2">{o.detail}</span>{/if}
							</button>
						{/each}
						<button
							type="button"
							class="mb-2 block w-full rounded-[10px] border border-l-[3px] px-3.5 py-3 text-left transition-colors {decPicked === '__custom__'
								? 'border-warn border-l-warn bg-warn/[0.12]'
								: 'border-dashed border-line2 border-l-transparent bg-panel2/40 hover:border-warn/40'}"
							onclick={() => (decPicked = decPicked === "__custom__" ? "" : "__custom__")}
						>
							<span class="text-[14px] font-semibold text-txt">✍ 都不选，写自己的想法</span>
							<span class="mt-0.5 block text-[12px] text-txt2">另选一个方向（会以「另选方案」回帖，agent 按这个执行）</span>
						</button>
						{#if decPicked}
							<div class="mt-2 border-t border-warn/25 pt-3">
								<textarea
									bind:value={decNote}
									rows="2"
									class="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-[12px] leading-relaxed text-txt2 outline-none focus:border-acc/40"
									placeholder={decPicked === "__custom__" ? "你的想法（必填，agent 会按这个执行）" : "补充说明（可空；为什么选它 / 附加条件）"}
								></textarea>
								<label class="mt-1.5 flex items-center gap-1.5 text-[11px] text-mut2">
									<input type="checkbox" bind:checked={decClose} class="accent-[var(--color-acc)]" />
									拍板后关闭本单（决策已记录在评论里）
								</label>
								<div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-mut2">
									<label class="flex items-center gap-1.5">
										<input type="checkbox" bind:checked={decNotify} class="accent-[var(--color-acc)]" />
										拍板后 @ 通知跟进：
									</label>
									{#if decNotify}
										<input
											bind:value={decNotifyOverride}
											placeholder={decNotifyTo}
											class="w-44 rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-txt2 outline-none focus:border-acc/40"
											title="默认 @ 建单的策划（评论里 @ 谁，谁的铃铛就亮、微信也播报）；可改别的账号，空格分隔多个"
										/>
										<span class="text-[10px] text-mut2">评论会 @ TA，策划即知结果与要处理的事</span>
									{/if}
								</div>
								<div class="mt-3 flex flex-wrap items-center gap-2">
									<!-- 全站唯一的实心主按钮（美术清单 §4）：确认拍板 -->
									<button
										type="button"
										disabled={decBusy || (decPicked === "__custom__" && !decNote.trim())}
										class="btn-primary btn-amber"
										onclick={() => void confirmDecision()}
									>{decBusy ? "提交中…" : "确认拍板"}</button>
									<button
										type="button"
										disabled={decBusy}
										class="text-[13px] text-mut hover:text-txt"
										onclick={() => { decPicked = ""; decNote = ""; }}
									>取消</button>
									<span class="text-[11px] text-mut2">将以评论「【拍板】…」写回 Gitea，agent 读单即知结果</span>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			{/if}

			<!-- 关联 / 子任务（来自正文 #引用，真实数据） -->
			{#if !editing}
				<div class="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
					<div class="rounded-lg border border-line bg-panel2/50 p-3">
						<div class="mb-1.5 flex items-center gap-2 text-[12px] font-semibold text-txt2">
							关联
							<span class="ml-auto font-normal text-mut2">{issue.related.length}</span>
						</div>
						{#if issue.related.length === 0}
							<div class="text-[11px] text-mut2">无关联任务 · 编辑正文写 #编号 即可</div>
						{:else}
							{#each issue.related as r, ri (ri)}
								<button
									type="button"
									class="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-[12px] text-txt2 hover:bg-white/5 hover:text-txt"
									onclick={() => jumpTo(r.n, issueRepo)}
								>
									<span class="font-mono text-[11px] text-mut2">#{r.n}</span>
									<span class="truncate">{@html renderTitle(r.title)}</span>
									<span class="ml-auto shrink-0 text-[10px] {r.state === 'open' ? 'text-acc' : 'text-emerald-300'}">{r.bucket}</span>
								</button>
							{/each}
						{/if}
					</div>
					<div class="rounded-lg border border-line bg-panel2/50 p-3">
						<div class="mb-1.5 flex items-center gap-2 text-[12px] font-semibold text-txt2">
							子任务 / 复验单
							<span class="ml-auto font-normal text-mut2">{issue.children.length}</span>
						</div>
						{#if issue.children.length === 0}
							<div class="text-[11px] text-mut2">暂无 · 点右上「＋ 子任务」派生，或其它单正文引用本单</div>
						{:else}
							{#each issue.children as r, ci (ci)}
								<button
									type="button"
									class="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-[12px] text-txt2 hover:bg-white/5 hover:text-txt"
									onclick={() => jumpTo(r.n, issueRepo)}
								>
									<span class="font-mono text-[11px] text-mut2">#{r.n}</span>
									<span class="truncate">{@html renderTitle(r.title)}</span>
									<span class="ml-auto shrink-0 text-[10px] {r.state === 'open' ? 'text-acc' : 'text-emerald-300'}">{r.bucket}</span>
								</button>
							{/each}
						{/if}
					</div>
				</div>
				{#if issue.refs.length}
					<div class="mt-3 rounded-lg border border-line bg-panel2/50 p-3">
						<div class="mb-1.5 text-[12px] font-semibold text-txt2">资源</div>
						{#each issue.refs.filter((r) => isRepoRelPath(r.url) || refHref(r.url)) as ref, ri (ri)}
							{@const inApp = isRepoRelPath(ref.url)}
							<a
								href={inApp ? "javascript:void(0)" : refHref(ref.url)}
								target={inApp ? undefined : "_blank"}
								rel="noreferrer"
								class="mb-1 flex items-center gap-1.5 rounded bg-white/5 px-2 py-1 text-[11px] text-mut transition-colors hover:bg-acc/10 hover:text-acc"
								title="{inApp ? '门户内阅读' : '打开'}：{ref.url}"
								onclick={(e) => openRef(e, ref.url)}
							>
								<span class="shrink-0">{inApp ? "📖" : "📄"}</span>
								<span class="min-w-0 flex-1 truncate underline decoration-line2 underline-offset-2">{ref.text}</span>
								<span class="shrink-0 text-acc/60">{inApp ? "📖" : "↗"}</span>
							</a>
						{/each}
						{#if issue.refs.some((r) => isRepoRelPath(r.url))}
							<div class="mt-1 text-[10px] text-mut2">📖 = 门户内直接阅读（不必跳 Gitea 登录）</div>
						{/if}
					</div>
				{/if}

				<!-- 预计投入（「大约多久」，规划 §8.5）：任何登录成员可填；总览「等你处理」的行会显示并按它排序 -->
				{#if loggedIn}
					<div class="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-panel2/50 px-3 py-2 text-[11px]">
						<span class="text-mut2">预计投入：</span>
						<input
							type="number"
							min="0"
							step="15"
							bind:value={etaMin}
							disabled={etaBusy}
							placeholder="未填"
							class="w-20 rounded border border-line bg-panel px-1.5 py-0.5 text-right font-mono text-[11px] text-txt outline-none focus:border-acc/40 disabled:opacity-50"
							title="分钟数。填了会显示在项目总览「等你处理」的行上（按截止日与它排序）；清空后保存 = 清除"
						/>
						<span class="text-mut2">分钟</span>
						<button
							type="button"
							disabled={etaBusy}
							class="rounded border border-acc/40 bg-acc/10 px-2 py-0.5 text-acc disabled:opacity-50"
							onclick={() => void saveEta(false)}
						>{etaBusy ? "保存中…" : "保存"}</button>
						{#if etaSaved}<span class="text-emerald-300">已保存</span>{/if}
					</div>
				{:else if etaMin}
					<div class="mt-3 rounded-lg border border-line bg-panel2/50 px-3 py-2 text-[11px] text-mut2">
						预计投入：<span class="font-mono text-txt2">{etaMin}</span> 分钟
					</div>
				{/if}

				<!-- 成本 · Token 与耗时（issue_rollup 快照；无数据时不显示） -->
				{#if cost && (cost.total > 0 || cost.exec_min > 0)}
					<div class="mt-3 rounded-lg border border-line bg-panel2/50 p-3">
						<div class="mb-1.5 flex items-center gap-2 text-[12px] font-semibold text-txt2">
							成本 · Token 与耗时
							<span
								class="ml-auto font-normal text-mut2"
								title="本机 AI 会话按单归集（会话参与多单时消耗按单均分，时间指标按各单执行窗单独计算）；随日报链路约每日刷新"
							>{cost.computed_at || "—"} 计算</span>
						</div>
						{#if budgetTok != null || budgetOver || canSetBudget}
							<div class="mb-2 flex flex-wrap items-center gap-1.5 border-b border-line/40 pb-2 text-[11px]">
								<span class="text-mut2">Token 预算：</span>
								{#if canSetBudget}
									<input
										type="number"
										min="0"
										step="0.01"
										bind:value={budgetInput}
										disabled={budgetBusy}
										placeholder="未设"
										class="w-24 rounded border border-line bg-panel px-1.5 py-0.5 text-right font-mono text-[11px] text-txt outline-none focus:border-acc/40 disabled:opacity-50"
										title="单位：万 Token。超预算会自动在 Gitea 评论 @制作人（每小时对账一次）；清空后保存 = 取消预算"
									/>
									<span class="text-mut2">万</span>
									<button
										type="button"
										disabled={budgetBusy}
										class="rounded border border-acc/40 bg-acc/10 px-2 py-0.5 text-acc disabled:opacity-50"
										onclick={() => void saveBudget(false)}
									>{budgetBusy ? "保存中…" : "保存"}</button>
									{#if budgetTok != null}
										<button
											type="button"
											disabled={budgetBusy}
											class="text-mut2 hover:text-red-300 disabled:opacity-50"
											onclick={() => void saveBudget(true)}
											title="取消预算（同时清除已发的超预算警报记录）"
										>取消</button>
									{/if}
								{:else if budgetTok != null}
									<span class="font-mono text-txt2">{fmtTok(budgetTok)}</span>
								{/if}
								{#if budgetOver}
									<span class="rounded bg-red-400/20 px-1.5 py-0.5 text-red-300" title="近 30 天归集 Token 已超预算；超预算时每小时对账会自动在 Gitea 评论 @制作人">已超预算</span>
								{/if}
							</div>
						{/if}
						<div class="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-3">
							<div><span class="text-mut2">Token 总</span> <span class="font-mono {costHigh ? "font-semibold text-red-300" : "text-txt"}">{fmtTok(cost.total)}</span>
								{#if costHigh}<span class="ml-0.5 rounded bg-red-400/20 px-1 text-[10px] text-red-300" title="Token 总量 ≥ 同类工单中位数的 3 倍">异常偏高</span>{/if}
							</div>
							<div><span class="text-mut2">输入 / 缓存读</span> <span class="font-mono text-txt">{fmtTok(cost.input)} / {fmtTok(cost.cache_read)}</span></div>
							<div><span class="text-mut2">输出</span> <span class="font-mono text-txt">{fmtTok(cost.output)}</span></div>
							<div><span class="text-mut2">缓存命中</span> <span class="font-mono text-txt">{cost.cache_hit != null ? Math.round(cost.cache_hit * 100) + "%" : "—"}</span></div>
							<div><span class="text-mut2">请求 / 轮</span> <span class="font-mono text-txt">{cost.reqs} / {cost.turns}</span></div>
							<div><span class="text-mut2">生命周期</span> <span class="font-mono text-txt">{fmtMin(cost.life_min)}</span></div>
							<div><span class="text-mut2">排队</span> <span class="font-mono text-txt">{fmtMin(cost.queue_min)}</span></div>
							<div><span class="text-mut2">执行墙钟</span> <span class="font-mono text-txt">{fmtMin(cost.exec_min)}</span></div>
							<div><span class="text-mut2">模型活跃</span> <span class="font-mono text-txt">{fmtMin(cost.active_min)}</span></div>
							<div><span class="text-mut2">空转比</span> <span class="font-mono text-txt">{cost.exec_min > 0 ? Math.round(cost.idle_pct * 100) + "%" : "—"}</span></div>
							<div><span class="text-mut2">提交 / 评论</span> <span class="font-mono text-txt">{cost.commits} / {cost.comments}</span></div>
							<div>
								<span class="text-mut2">角色 / 打回</span> <span class="font-mono text-txt">{cost.participants} / {cost.reworks}</span>
								{#if cost.reworks > 0}
									<div class="text-mut2">返工 <span class="font-mono text-amber-300/90" title="最后一次打回之后重做的 Token（均摊口径）与模型活跃时长">{fmtTok(cost.rework_tokens ?? 0)}（{fmtMin(cost.rework_min)}）</span></div>
								{/if}
							</div>
						</div>
					</div>
				{/if}
			{/if}

			<!-- 活动 / 评论 -->
			<div class="mt-6">
				<div class="mb-2 text-[13px] font-semibold text-txt2">活动 · {comments.length}</div>
				{#each comments as c (c.id)}
					<div class="group mb-2 rounded-lg border border-line bg-panel2 p-3">
						<div class="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-mut2">
							<span class="font-medium text-txt2">@{c.login}</span>
							{#if nameOf(c.login) !== c.login}
								<span class="rounded bg-acc/10 px-1.5 py-0.5 text-[11px] text-acc/90">{nameOf(c.login)}</span>
							{/if}
							<span>{fmtTime(c.created)}</span>
							{#if c.updated && c.updated !== c.created}
								<span title="最后编辑于 {fmtTime(c.updated)}">· 已编辑</span>
							{/if}
							{#if canEditComment(c)}
								<!-- 改 / 删：PC 悬停评论时出现；触屏端常显 -->
								<span class="ml-auto flex items-center gap-2 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
									<button
										type="button"
										class="hover:text-txt disabled:opacity-40"
										disabled={commentBusyId !== null || editCommentId !== null}
										onclick={() => startCommentEdit(c)}
										title="编辑评论"
										aria-label="编辑评论"
									>✎</button>
									<button
										type="button"
										class="hover:text-red-300 disabled:opacity-40"
										disabled={commentBusyId !== null || editCommentId !== null}
										onclick={() => void removeComment(c)}
										title="删除评论"
										aria-label="删除评论"
									>🗑</button>
								</span>
							{/if}
						</div>
						{#if editCommentId === c.id}
							<textarea
								bind:value={editCommentText}
								rows="5"
								maxlength="4000"
								class="w-full rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] leading-relaxed text-txt outline-none focus:border-acc/40"
								onkeydown={(e) => {
									if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
										e.preventDefault();
										void saveCommentEdit();
									}
								}}
							></textarea>
							<div class="mt-1.5 flex items-center justify-between">
								<span class="text-[10px] text-mut2">Ctrl+Enter 保存 · Esc 取消</span>
								<div class="flex gap-1.5">
									<button
										type="button"
										class="rounded-md border border-line2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:text-txt disabled:opacity-50"
										disabled={commentBusyId !== null}
										onclick={() => (editCommentId = null)}
									>取消</button>
									<button
										type="button"
										class="rounded-md border border-acc/40 bg-acc/15 px-2.5 py-1 text-[12px] text-acc transition-colors hover:bg-acc/25 disabled:opacity-50"
										disabled={commentBusyId !== null || !editCommentText.trim()}
										onclick={saveCommentEdit}
									>{commentBusyId === c.id ? "保存中…" : "保存"}</button>
								</div>
							</div>
						{:else}
							<div class="md-body text-[13px] text-txt2" role="presentation" onclick={onBodyClick}>
								{@html commentHtml.get(c.id) ?? ""}
							</div>
						{/if}
					</div>
				{:else}
					<div class="text-[12px] text-mut2">暂无评论</div>
				{/each}

				{#if loggedIn}
					<form class="mt-3" onsubmit={sendComment}>
						<textarea
							class="min-h-20 w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[13px] text-txt outline-none focus:border-acc/40"
							placeholder="发表评论…  写 @账号 可提及对方　Ctrl+Enter 发送"
							bind:value={commentText}
							oninput={saveDraft}
							onkeydown={commentKeydown}
							maxlength="4000"
						></textarea>
						{#if members.length}
							<div class="mt-1.5 flex flex-wrap items-center gap-1">
								<span class="text-[10px] text-mut2">快捷 @：</span>
								{#each members as m (m.login)}
									<button
										type="button"
										class="rounded border border-line2 bg-panel2 px-1.5 py-0.5 text-[10px] text-txt2 hover:border-acc/40 hover:text-acc"
										title="提及 @{m.login}"
										onclick={() => insertMention(m.login)}
									>@{nameOf(m.login)}</button>
								{/each}
							</div>
						{/if}
						<div class="mt-2 flex items-center justify-between">
							<span class="text-[10px] text-mut2">@账号 会通知对方；草稿自动暂存，误关不丢</span>
							<button
								type="submit"
								disabled={sendBusy || !commentText.trim()}
								class="rounded-lg bg-acc/85 px-4 py-1.5 text-[13px] font-medium text-bg transition-colors hover:bg-acc disabled:opacity-50"
							>
								{sendBusy ? "发送中…" : "评论"}
							</button>
						</div>
					</form>
				{:else}
					<div class="mt-3 text-[12px] text-mut2">
						<a href="/login" class="text-acc/80 hover:text-acc">登录</a>后可评论、认领、编辑与操作工单
					</div>
				{/if}
			</div>
		</div>
	{:else if !error}
		<div class="flex flex-1 items-center justify-center text-sm text-mut">加载中…</div>
	{/if}
</aside>

{#if showChild && issue}
	<NewIssueModal
		repo={issueRepo || repo}
		project={repo ? undefined : project}
		projectLabel=""
		labels={labelOpts}
		members={members}
		initial={{
			title: ("子任务：" + issue.title).slice(0, 120),
			body: `## 依据\n\n- 上游单：#${issue.number}（${issue.title}）\n`,
			labels: issue.labels.filter((l) => !l.startsWith("status:") && !ALL_BUCKETS.includes(l) && l !== "已完成")
		}}
		onClose={() => (showChild = false)}
		onCreated={() => childCreated()}
	/>
{/if}
