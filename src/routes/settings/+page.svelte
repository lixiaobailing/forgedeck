<script lang="ts">
	import type { PageProps } from "./$types";
	import { goto, refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import { flip } from "svelte/animate";
	import { display, pref, setPref, FONT_SCALES, ACCENTS, validAccent, validTheme, workflow, setColumns, resetColumns, isColPinnable, type BoardColumn } from "#lib/stores/prefs.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { BUCKET_TO_LABEL } from "#lib/buckets.ts";
	import { copyText } from "#lib/richText.ts";

	let { data }: PageProps = $props();

	const tabs = ["账户", "偏好设置", "项目", "项目集成", "工作流", "可见性", "开发者", "成员", "站点"] as const;
	/** 左侧分类导航：三组 */
	const TAB_GROUPS: Array<{ title: string; items: Array<(typeof tabs)[number]> }> = [
		{ title: "账户与偏好", items: ["账户", "偏好设置", "成员", "开发者"] },
		{ title: "项目与工作流", items: ["项目", "项目集成", "工作流", "可见性"] },
		{ title: "站点", items: ["站点"] }
	];
	type Tab = (typeof tabs)[number];
	const tab = $derived(((): Tab => {
		const t = page.url.searchParams.get("tab");
		return (tabs as readonly string[]).includes(t ?? "") ? (t as Tab) : "账户";
	})());

	interface ProjectItem {
		id: string;
		name: string;
		repo: string;
		label: string;
		sort: number;
		archived: boolean;
	}
	const BUILTIN_PROJECT_IDS = new Set(["all"]);

	let meta = $state<{
		projects: ProjectItem[];
		members: Array<{ login: string; fullName?: string; avatarUrl: string; alias: string; displayName: string }>;
		gitea: { ok: boolean };
		reportData: { ok: boolean };
	} | null>(null);
	let newName = $state("");
	let itgOpen = $state("");

	// ── 成员别名（中文显示名，存门户 portal.db）──
	let aliasEdit = $state("");
	let aliasDraft = $state("");
	let aliasBusy = $state(false);
	let aliasError = $state("");
	let aliasMsg = $state("");

	async function saveAlias(login: string) {
		aliasBusy = true;
		aliasError = "";
		aliasMsg = "";
		try {
			const r = await fetch("/api/members", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ login, alias: aliasDraft })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			if (meta && Array.isArray(d.members)) meta = { ...meta, members: d.members };
			aliasMsg = aliasDraft.trim() ? `已把 @${login} 的别名设为「${aliasDraft.trim()}」` : `已清除 @${login} 的别名`;
			aliasEdit = "";
			aliasDraft = "";
			// 抽屉/卡片里的成员名也用别名，刷新页面数据让其生效
			await refreshAll();
		} catch (err) {
			aliasError = String(err).slice(0, 120);
		} finally {
			aliasBusy = false;
		}
	}

	// ── 项目管理（多仓库 / 多项目 CRUD）──
	let projForm = $state<{
		isNew: boolean;
		id: string;
		name: string;
		repo: string;
		label: string;
		archived: boolean;
	} | null>(null);
	let projBusy = $state(false);
	let projError = $state("");
	let projMsg = $state("");

	async function loadMeta() {
		try {
			const r = await fetch("/api/meta");
			const d = await r.json();
			if (d.ok) meta = d;
		} catch {
			meta = null;
		}
	}

	function openNewProject() {
		projError = "";
		projMsg = "";
		projForm = { isNew: true, id: "", name: "", repo: "", label: "", archived: false };
	}

	function openEditProject(p: ProjectItem) {
		projError = "";
		projMsg = "";
		projForm = { isNew: false, id: p.id, name: p.name, repo: p.repo, label: p.label, archived: p.archived };
	}

	async function saveProjectForm(e: SubmitEvent) {
		e.preventDefault();
		if (!projForm) return;
		projBusy = true;
		projError = "";
		projMsg = "";
		try {
			const r = await fetch("/api/meta", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(projForm)
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			projForm = null;
			projMsg = "项目已保存，侧边栏已同步更新";
			await loadMeta();
			await refreshAll();
		} catch (err) {
			projError = String(err).slice(0, 120);
		} finally {
			projBusy = false;
		}
	}

	async function toggleArchiveProject(p: ProjectItem) {
		projBusy = true;
		projError = "";
		projMsg = "";
		try {
			const r = await fetch("/api/meta", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...p, archived: !p.archived })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "操作失败");
			projMsg = p.archived ? `已恢复项目「${p.name}」` : `已归档项目「${p.name}」`;
			await loadMeta();
			await refreshAll();
		} catch (err) {
			projError = String(err).slice(0, 120);
		} finally {
			projBusy = false;
		}
	}

	async function deleteProjectItem(p: ProjectItem) {
		if (!confirm(`确定删除项目「${p.name}」（${p.repo}）？只删除门户映射，不会删 Gitea 仓库。`)) return;
		projBusy = true;
		projError = "";
		projMsg = "";
		try {
			const r = await fetch(`/api/meta?id=${encodeURIComponent(p.id)}`, { method: "DELETE" });
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "删除失败");
			projMsg = `已删除项目「${p.name}」`;
			await loadMeta();
			await refreshAll();
		} catch (err) {
			projError = String(err).slice(0, 120);
		} finally {
			projBusy = false;
		}
	}

	// ── 一键补建工作流标签（开2 快赢）：外部仓库没有中文状态标签时看板是空的 ──
	async function ensureLabels(p: ProjectItem) {
		if (!confirm(`为「${p.repo}」补建缺失的工作流标签（状态 / 角色 / 优先级）？\n已存在的同名标签不会改动。`)) return;
		projBusy = true;
		projError = "";
		projMsg = "";
		try {
			const r = await fetch("/api/labels/ensure", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ repo: p.repo })
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
			projMsg = d.created?.length
				? `已补建 ${d.created.length} 个标签：${d.created.join("、")}`
				: "标签齐全，无需补建";
		} catch (err) {
			projError = String(err).slice(0, 140);
		} finally {
			projBusy = false;
		}
	}

	// ── 自动化规则（工作流 tab）──
	interface AutoRule {
		event: string;
		label: string;
		bucket: string;
	}
	let autoRules = $state<AutoRule[]>([]);
	let autoLoaded = $state(false);
	let autoSaving = $state(false);
	let autoSaved = $state(false);

	$effect(() => {
		if (tab !== "工作流" || autoLoaded) return;
		autoLoaded = true;
		fetch("/api/automation")
			.then((r) => r.json())
			.then((d) => {
				if (d.ok) autoRules = d.rules;
			})
			.catch(() => {});
	});

	async function saveAutomation() {
		autoSaving = true;
		autoSaved = false;
		try {
			const r = await fetch("/api/automation", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ rules: autoRules })
			});
			const d = await r.json();
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			autoSaved = true;
			setTimeout(() => (autoSaved = false), 3000);
		} catch (e) {
			alert("保存失败：" + String(e).slice(0, 80));
		} finally {
			autoSaving = false;
		}
	}

	// ── 可见性 ──
	let publicAccess = $state(true);
	let visLoaded = $state(false);
	let visSaving = $state(false);

	$effect(() => {
		if (tab !== "可见性" || visLoaded) return;
		visLoaded = true;
		fetch("/api/settings")
			.then((r) => r.json())
			.then((d) => (publicAccess = !!d.publicAccess))
			.catch(() => {});
	});

	async function togglePublic() {
		visSaving = true;
		try {
			const r = await fetch("/api/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ publicAccess: !publicAccess })
			});
			const d = await r.json();
			if (!d.ok) throw new Error(d.error ?? "保存失败");
			publicAccess = !!d.publicAccess;
		} catch (e) {
			alert("保存失败：" + String(e).slice(0, 80));
		} finally {
			visSaving = false;
		}
	}

	// ── 工作流列排序：flip 交换动画 + 六点手柄长按拖动 ───────────────
	// 拖动中在本地 draft 上重排（flip 跟随动画），松手才 setColumns 持久化，
	// 避免拖动过程对服务端连发 PUT。
	let wfDragging = $state(false);
	let wfDragIdx = $state(-1);
	let wfDraft = $state<BoardColumn[] | null>(null);
	const wfRows = $derived(wfDraft ?? workflow.columns);
	let wfStartY = 0;
	let wfPressTimer: ReturnType<typeof setTimeout> | undefined;
	let wfMidPoints: number[] = [];

	function wfHandleDown(e: PointerEvent, idx: number) {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		wfStartY = e.clientY;
		clearTimeout(wfPressTimer);
		// 长按 180ms 进入拖动；期间移动超 8px 视为误触取消
		wfPressTimer = setTimeout(() => {
			wfDragging = true;
			wfDragIdx = idx;
			wfDraft = [...workflow.columns];
			wfMidPoints = [...document.querySelectorAll<HTMLElement>("[data-wfrow]")].map((r) => {
				const b = r.getBoundingClientRect();
				return b.top + b.height / 2;
			});
		}, 180);
	}

	function wfMove(e: PointerEvent) {
		if (!wfDragging) {
			if (wfPressTimer && Math.abs(e.clientY - wfStartY) > 8) clearTimeout(wfPressTimer);
			return;
		}
		let target = wfMidPoints.findIndex((mid) => e.clientY < mid);
		if (target === -1) target = wfMidPoints.length - 1;
		if (target !== wfDragIdx && wfDraft) {
			const next = [...wfDraft];
			const [moved] = next.splice(wfDragIdx, 1);
			next.splice(target, 0, moved);
			wfDraft = next;
			wfDragIdx = target;
		}
	}

	function wfUp() {
		clearTimeout(wfPressTimer);
		if (wfDragging && wfDraft) setColumns(wfDraft);
		wfDraft = null;
		wfDragging = false;
		wfDragIdx = -1;
	}

	// ── 开发者（API 密钥指纹）──
	// 复审 P0-2：接口只回「前 6 后 4」指纹，不再返回明文——完整值在部署 .env 里
	interface DevKey {
		masked: string;
	}
	let devKey = $state<DevKey | null>(null);
	let linkCopied = $state(false); // 「门户链接 → 复制」按钮的反馈

	$effect(() => {
		if (tab !== "开发者" || devKey) return;
		fetch("/api/dev-key")
			.then((r) => r.json())
			.then((d) => (devKey = d.ok ? d : null))
			.catch(() => {});
	});

	$effect(() => {
		if (tab === "项目" || tab === "成员" || tab === "站点") {
			void loadMeta();
		}
	});

	// ── 站点诊断（仅管理员）：错误日志 / webhook 流水 / 日报同步状态 / 日报预览 ──
	interface DiagFileStat {
		path: string;
		exists: boolean;
		mtime: string | null;
		size: number | null;
	}
	interface Diag {
		dataFiles: { sqlite: DiagFileStat; qwen: DiagFileStat };
		events: Array<{ id: number; ts: string; event: string; action: string; issueNumber: number; title: string; actor: string; repo: string; snippet: string }>;
		errorTail: string;
		projects?: Array<{
			repo: string;
			name: string;
			webhook: string;
			lastEventAt: string | null;
			latestIssueUpdate: string | null;
			lagMin: number | null;
			warn: boolean;
		}>;
	}
	let diag = $state<Diag | null>(null);
	let diagLoading = $state(false);
	let digestText = $state("");
	let digestLoading = $state(false);
	// 「月-日 时:分」（本地时间）：事件时间戳是 UTC ISO，直接截字符串会差 8 小时
	const fmtLocalTs = (iso: string) => {
		const d = new Date(iso);
		const p = (n: number) => String(n).padStart(2, "0");
		return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
	};
	const fmtLag = (min: number) =>
		min >= 1440 ? `${Math.round(min / 1440)} 天` : min >= 60 ? `${Math.round(min / 60)} 小时` : `${min} 分钟`;

	async function loadDiag() {
		if (diag || diagLoading || !data.user?.isAdmin) return;
		diagLoading = true;
		try {
			const r = await fetch("/api/admin/diagnostics");
			const d = await r.json();
			if (d.ok) diag = d;
		} catch {
			/* 面板加载失败静默 */
		} finally {
			diagLoading = false;
		}
	}
	async function previewDigest() {
		digestLoading = true;
		digestText = "";
		try {
			const r = await fetch("/api/digest");
			const d = await r.json();
			digestText = d.ok ? d.text : "生成失败：" + (d.error ?? "未知错误");
		} catch (e) {
			digestText = String(e).slice(0, 200);
		} finally {
			digestLoading = false;
		}
	}
	function fmtFileSync(mtime: string | null): string {
		if (!mtime) return "无文件";
		const age = Date.now() - new Date(mtime).getTime();
		const h = Math.floor(age / 3600_000);
		if (h < 2) return "刚刚同步";
		if (h < 30) return h + " 小时前";
		return Math.floor(h / 24) + " 天前（同步任务可能停了）";
	}

	$effect(() => {
		if (tab === "站点") void loadDiag();
	});

	async function logout() {
		// 整页跳转（不 refreshAll + goto）：登出后私有模式的所有数据请求都会被 302，
		// 整页刷新让布局与会话状态干净重来；网络失败也照常跳（ Cookie 若还在，页面仍是登录态，可再点）
		try {
			await fetch("/auth/logout", { method: "POST" });
		} catch {
			/* 照常跳转 */
		}
		location.href = "/login";
	}

	// ── docs → 思源镜像同步（仅管理员）──
	interface SyncResult {
		ok: boolean;
		created: number;
		updated: number;
		removed: number;
		skipped: number;
		total: number;
		durationMs: number;
		error?: string;
		failed: Array<{ path: string; error: string }>;
	}
	let docsSyncing = $state(false);
	let docsSyncResult = $state<SyncResult | null>(null);
	async function runDocsSync() {
		if (docsSyncing) return;
		docsSyncing = true;
		docsSyncResult = null;
		try {
			const r = await fetch("/api/admin/docs-sync", { method: "POST" });
			const d = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
			docsSyncResult = d as SyncResult;
		} catch (e) {
			docsSyncResult = { ok: false, created: 0, updated: 0, removed: 0, skipped: 0, total: 0, durationMs: 0, failed: [], error: String(e).slice(0, 140) };
		} finally {
			docsSyncing = false;
		}
	}

	// ── 备份恢复（仅管理员）：上传 .portalbak 覆盖恢复 ──
	let restoring = $state(false);
	let restoreMsg = $state("");
	let restoreError = $state("");
	async function doRestore(file: File) {
		if (!confirm(`确定用「${file.name}」覆盖当前全部门户数据？\n覆盖不可撤销（会自动留 .pre-restore 副本），恢复后所有登录需重新登录。`)) return;
		restoring = true;
		restoreMsg = "";
		restoreError = "";
		try {
			const r = await fetch("/api/admin/restore", { method: "POST", body: file });
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
			restoreMsg = d.note ?? "已恢复，刷新页面生效。";
		} catch (e) {
			restoreError = String(e).slice(0, 160);
		} finally {
			restoring = false;
		}
	}

	const prefs: Array<{ key: "showNumber" | "showAssignee" | "showLabels" | "showAgo"; title: string; desc: string }> = [
		{ key: "showNumber", title: "任务编号", desc: "显示工单 ID 和编号" },
		{ key: "showAssignee", title: "负责人", desc: "显示工单的负责人" },
		{ key: "showLabels", title: "标签", desc: "显示工单的标签和标记" },
		{ key: "showAgo", title: "相对时间", desc: "显示“3 天前”样式的时间" }
	];
</script>

<svelte:head>
	<title>ForgeDeck · 设置</title>
</svelte:head>

<svelte:window onpointermove={wfMove} onpointerup={wfUp} onpointercancel={wfUp} />

<div class="mb-4 text-[13px]">
	<a href="/" class="text-mut hover:text-txt">‹ 返回工作区</a>
</div>

<h1 class="mb-4 text-lg font-semibold">设置</h1>

<!-- 左侧分类导航：PC 三组竖排；手机横向滚动 tab 条（组名作分隔） -->
<div class="{device.mobile ? 'space-y-3' : 'flex items-start gap-6'}">
	<aside class="{device.mobile
		? '-mx-3 sticky top-12 z-20 overflow-x-auto border-b border-line/60 bg-bg/90 px-3 py-2 backdrop-blur md:overflow-visible'
		: 'sticky top-16 w-44 shrink-0 space-y-5'}">
		<div class="{device.mobile ? 'flex items-center gap-1 whitespace-nowrap' : 'space-y-5'}">
			{#each TAB_GROUPS as g, gi (g.title)}
				<div class="{device.mobile ? 'flex items-center gap-1' : ''}">
					{#if device.mobile}
						{#if gi > 0}<span class="mx-1 h-4 w-px shrink-0 bg-line"></span>{/if}
						<span class="mr-1 shrink-0 text-[10px] text-mut2">{g.title}</span>
					{:else}
						<div class="mb-1 px-2 text-[11px] font-medium text-mut2">{g.title}</div>
					{/if}
					{#each g.items as t (t)}
						<button
							type="button"
							class="{device.mobile
								? 'shrink-0 rounded-full px-3 py-1 text-[12px] transition-colors'
								: 'flex w-full items-center rounded-md px-2.5 py-1.5 text-[13px] transition-colors'} {tab === t
								? 'bg-acc/12 font-medium text-acc'
								: 'text-txt2 hover:bg-white/5 hover:text-txt'}"
							onclick={() => goto(t === "账户" ? "/settings" : `/settings?tab=${t}`)}
						>
							{t}
						</button>
					{/each}
				</div>
			{/each}
		</div>
	</aside>

	<div class="min-w-0 flex-1 max-w-3xl">
	{#if tab === "账户"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			{#if data.user}
				<div class="flex items-center gap-4">
					<img src={data.user.avatarUrl} alt="" class="size-14 rounded-full bg-panel2" />
					<div>
						<div class="text-[15px] font-semibold text-txt">{data.user.login}</div>
						<div class="text-[13px] text-mut">{data.user.email}</div>
						{#if data.user.isAdmin}
							<span class="mt-1 inline-block rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[11px] text-amber-300">Gitea 管理员</span>
						{/if}
					</div>
				</div>
				<div class="mt-5 flex gap-2">
					<a
						href="{data.urls.gitea}/user/settings"
						target="_blank"
						rel="noreferrer"
						class="rounded-lg border border-line2 bg-panel2 px-4 py-1.5 text-[13px] text-txt2 hover:border-acc/40 hover:text-txt"
					>在 Gitea 中编辑资料</a>
					<button
						type="button"
						class="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-1.5 text-[13px] text-red-300 hover:bg-red-400/20"
						onclick={logout}
					>退出登录</button>
				</div>
				<p class="mt-4 text-[12px] text-mut2">
					门户以你的 Gitea 身份操作工单（评论/改状态/认领），操作直接同步到 Gitea。
				</p>
			{:else}
				<div class="text-[13px] text-txt2">
					当前以<strong class="text-txt">游客</strong>身份浏览（只读）。
					<a href="/login" class="text-acc hover:underline">登录 Gitea 账户</a>后可评论、认领、关闭工单。
				</div>
			{/if}
		</div>
	{:else if tab === "偏好设置"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">偏好设置</h2>
			<p class="mb-4 text-[12px] text-mut">
				自定义你的门户体验。{data.user ? "已登录：自动云端同步至门户数据库，换设备不丢。" : "游客模式：暂存本机浏览器，登录后自动同步云端。"}
			</p>
				<div class="mb-5">
					<div class="text-[13px] font-medium text-txt2">外观</div>
					<div class="mt-2 space-y-2">
						<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
							<div class="flex flex-wrap items-center justify-between gap-3">
								<div>
									<div class="text-[13px] text-txt">数据主题</div>
									<div class="text-[11px] text-mut2">浅色为首轮覆盖：个别微透明叠层可能偏淡，遇到不顺眼的地方告诉制作人逐个修</div>
								</div>
								<div class="flex items-center gap-1" role="group" aria-label="选择数据主题">
									<button
										type="button"
										aria-pressed={pref.v.theme !== "light"}
										class="rounded px-2.5 py-1 text-[12px] {pref.v.theme !== 'light' ? 'bg-acc/15 text-acc' : 'border border-line2 text-txt2 hover:text-txt'}"
										onclick={() => setPref("theme", validTheme("dark"))}
									>深色</button>
									<button
										type="button"
										aria-pressed={pref.v.theme === "light"}
										class="rounded px-2.5 py-1 text-[12px] {pref.v.theme === 'light' ? 'bg-acc/15 text-acc' : 'border border-line2 text-txt2 hover:text-txt'}"
										onclick={() => setPref("theme", validTheme("light"))}
									>浅色</button>
								</div>
							</div>
						</div>
						<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
							<div class="flex flex-wrap items-center justify-between gap-3">
								<div>
									<div class="text-[13px] text-txt">主题色</div>
								<div class="text-[11px] text-mut2">深色界面下的强调色（按钮 / 链接 / 高亮），立即生效</div>
							</div>
							<div class="flex items-center gap-1.5" role="group" aria-label="选择主题色">
								{#each ACCENTS as a (a.value)}
									{@const on = validAccent(pref.v.accent) === a.value}
									<button
										type="button"
										title={a.label}
										aria-label={a.label}
										aria-pressed={on}
										class="grid size-7 place-items-center rounded-full border-2 transition-transform hover:scale-110 {on ? 'border-txt' : 'border-transparent'}"
										style="background:{a.value}"
										onclick={() => setPref("accent", a.value)}
									>
										{#if on}<span class="text-[11px] font-bold leading-none text-bg">✓</span>{/if}
									</button>
								{/each}
							</div>
						</div>
					</div>
					<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
						<div class="flex flex-wrap items-center justify-between gap-3">
							<div>
								<div class="text-[13px] text-txt">界面动效</div>
								<div class="text-[11px] text-mut2">过渡、落点流光与登录页背景动效；关闭后全站静止（系统「减少动态效果」时始终静止）</div>
							</div>
							<div class="flex items-center gap-1" role="group" aria-label="选择界面动效">
								<button
									type="button"
									aria-pressed={pref.v.motion !== "off"}
									class="rounded px-2.5 py-1 text-[12px] {pref.v.motion !== 'off' ? 'bg-acc/15 text-acc' : 'border border-line2 text-txt2 hover:text-txt'}"
									onclick={() => setPref("motion", "auto")}
								>开启</button>
								<button
									type="button"
									aria-pressed={pref.v.motion === "off"}
									class="rounded px-2.5 py-1 text-[12px] {pref.v.motion === 'off' ? 'bg-acc/15 text-acc' : 'border border-line2 text-txt2 hover:text-txt'}"
									onclick={() => setPref("motion", "off")}
								>关闭</button>
							</div>
						</div>
					</div>
					<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
						<div class="flex items-center justify-between">
							<div>
								<div class="text-[13px] text-txt">默认视图</div>
								<div class="text-[11px] text-mut2">点击侧边栏项目时进入的工单视图</div>
							</div>
							<div class="flex items-center gap-1">
								{#each [{ v: "issues", l: "工单列表" }, { v: "board", l: "看板视图" }] as opt (opt.v)}
									<button
										type="button"
										class="rounded-md border px-2.5 py-1 text-[12px] transition-colors {display.defaultView === opt.v
											? 'border-acc/40 bg-acc/15 text-acc'
											: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
										onclick={() => setPref("defaultView", opt.v as "issues" | "board")}
									>
										{opt.l}
									</button>
								{/each}
							</div>
						</div>
					</div>
					<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
						<div class="flex items-center justify-between">
							<div>
								<div class="text-[13px] text-txt">界面字号</div>
								<div class="text-[11px] text-mut2">全局缩放（含小组件面板），立即生效</div>
							</div>
							<div class="flex items-center gap-1">
								{#each FONT_SCALES as f (f.value)}
									<button
										type="button"
										class="rounded-md border px-2.5 py-1 text-[12px] transition-colors {display.fontScale === f.value
											? 'border-acc/40 bg-acc/15 text-acc'
											: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
										onclick={() => setPref("fontScale", f.value)}
									>
										{f.label}
									</button>
								{/each}
							</div>
						</div>
					</div>
				</div>
			</div>
			<div>
				<div class="flex items-center justify-between">
					<div class="text-[13px] font-medium text-txt2">显示选项</div>
					<button
						type="button"
						class="text-[11px] text-mut2 hover:text-txt"
						onclick={() => {
							for (const p of prefs) setPref(p.key, true);
							setPref("sidebarOpen", true);
						}}
					>↺ 重置</button>
				</div>
				<div class="mt-2 space-y-2">
					{#each prefs as p (p.key)}
						<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel2 px-4 py-3">
							<div>
								<div class="text-[13px] text-txt">{p.title}</div>
								<div class="text-[11px] text-mut2">{p.desc}</div>
							</div>
							<button
								type="button"
								role="switch"
								aria-label="{p.title}开关"
								aria-checked={display[p.key]}
								class="relative h-5 w-9 rounded-full transition-colors {display[p.key]
									? 'bg-acc'
									: 'bg-mut2/50'}"
								onclick={() => setPref(p.key, !display[p.key])}
							>
								<span
									class="absolute top-0.5 size-4 rounded-full bg-white transition-all {display[p.key]
										? 'left-4'
										: 'left-0.5'}"
								></span>
							</button>
						</div>
					{/each}
				</div>
			</div>
		</div>
	{:else if tab === "工作流"}
		{@const knownBuckets = Object.keys(BUCKET_TO_LABEL)}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">工作流</h2>
			<p class="mb-4 text-[12px] text-mut">
				配置看板的列。列名对应工单状态（待认领 / 进行中 / 待拍板 / 挂起 / 升级 / 已完成），
				拖动工单到列即同步到 Gitea；勾选「完成列」的列，拖入的工单会被关闭。
				打开「可固定」的列，可以把该列的工单固定在列顶部（看板列顶 / 列表置顶区，📌 标记）；
				完成列不支持固定。
				{data.user ? "已随账户存至服务端。" : "游客模式保存在本机浏览器。"}
			</p>
			<div class="space-y-2">
				{#each wfRows as col, idx (col.name)}
					<div
						data-wfrow
						animate:flip={{ duration: 250 }}
						class="flex flex-wrap items-center gap-2 rounded-lg border bg-panel2 px-3 py-2 sm:flex-nowrap {wfDragging && wfDragIdx === idx
							? 'relative z-10 border-acc/50 shadow-lg ring-1 ring-acc/40'
							: 'border-line'}"
					>
						<span
							role="button"
							tabindex="-1"
							aria-label="拖动调整「{col.name}」顺序"
							class="grid size-7 shrink-0 cursor-grab touch-none place-items-center rounded text-mut2 transition-colors hover:bg-white/5 hover:text-txt active:cursor-grabbing"
							title="按住拖动调整顺序"
							onpointerdown={(e) => wfHandleDown(e, idx)}
						>⋮⋮</span>
						<input
							class="min-w-[6rem] flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-[13px] text-txt outline-none focus:border-line2"
							value={col.name}
							onchange={(e) => {
								const cols = [...workflow.columns];
								const next = (e.currentTarget as HTMLInputElement).value.trim();
								// 空名或与其它列重名会导致看板 each key 重复而崩溃：回退原名
								const dup = cols.some((c, i) => i !== idx && c.name === next);
								if (!next || dup) {
									e.currentTarget.value = col.name;
									return;
								}
								cols[idx] = { ...cols[idx], name: next };
								setColumns(cols);
							}}
						/>
						<label class="flex items-center gap-1 text-[11px] text-mut">
							完成列
							<button
								type="button"
								role="switch"
								aria-label="{col.name}完成列开关"
								aria-checked={col.done}
								class="relative h-4 w-8 rounded-full transition-colors {col.done ? 'bg-emerald-400' : 'bg-mut2/50'}"
								onclick={() => {
									const cols = [...workflow.columns];
									cols[idx] = { ...cols[idx], done: !cols[idx].done };
									setColumns(cols);
								}}
							>
								<span
									class="absolute top-0.5 size-3 rounded-full bg-white transition-all {col.done
										? 'left-4'
										: 'left-0.5'}"
								></span>
							</button>
						</label>
						{#if col.done}
							<span class="text-[10px] text-mut2/70" title="完成列不支持把工单固定在顶部">不可固定</span>
						{:else}
							<label class="flex items-center gap-1 text-[11px] text-mut">
								可固定
								<button
									type="button"
									role="switch"
									aria-label="{col.name}可固定开关"
									aria-checked={isColPinnable(col)}
									class="relative h-4 w-8 rounded-full transition-colors {isColPinnable(col) ? 'bg-acc' : 'bg-mut2/50'}"
									onclick={() => {
										const cols = [...workflow.columns];
										cols[idx] = { ...cols[idx], pinnable: !isColPinnable(cols[idx]) };
										setColumns(cols);
									}}
								>
									<span
										class="absolute top-0.5 size-3 rounded-full bg-white transition-all {isColPinnable(col)
											? 'left-4'
											: 'left-0.5'}"
									></span>
								</button>
							</label>
						{/if}
						<button
							type="button"
							class="rounded px-1 text-mut2 transition-colors hover:bg-white/5 hover:text-txt"
							title="上移（交换动画）"
							onclick={() => {
								if (idx === 0) return;
								const cols = [...workflow.columns];
								[cols[idx - 1], cols[idx]] = [cols[idx], cols[idx - 1]];
								setColumns(cols);
							}}
						>↑</button>
						<button
							type="button"
							class="rounded px-1 text-mut2 transition-colors hover:bg-white/5 hover:text-txt"
							title="下移（交换动画）"
							onclick={() => {
								if (idx === wfRows.length - 1) return;
								const cols = [...workflow.columns];
								[cols[idx], cols[idx + 1]] = [cols[idx + 1], cols[idx]];
								setColumns(cols);
							}}
						>↓</button>
						<button
							type="button"
							class="rounded px-1 text-red-300/70 hover:text-red-300"
							title="删除列"
							onclick={() => setColumns(workflow.columns.filter((_, i) => i !== idx))}
						>🗑</button>
					</div>
				{/each}
				<div class="flex items-center gap-2 pt-1">
					<select
						bind:value={newName}
						class="min-w-0 flex-1 rounded-md border border-line bg-panel2 px-2 py-1.5 text-[13px] text-txt2 outline-none"
					>
						<option value="">选择要添加的状态列…</option>
						{#each knownBuckets as b (b)}
							{#if !workflow.columns.some((c) => c.name === b)}
								<option value={b}>{b}</option>
							{/if}
						{/each}
					</select>
					<button
						type="button"
						disabled={!newName}
						class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1.5 text-[13px] text-acc disabled:opacity-40"
						onclick={() => {
							if (!newName) return;
							setColumns([...workflow.columns, { name: newName, done: newName === "已完成" }]);
							newName = "";
						}}
					>+ 添加</button>
					<button
						type="button"
						class="rounded-md border border-line2 bg-panel2 px-3 py-1.5 text-[12px] text-mut hover:text-txt"
						onclick={() => resetColumns()}
						>↺ 重置默认</button>
				</div>
			</div>

			<!-- 自动化规则：Gitea 事件 → 看板列 -->
			<div class="mt-5">
				<div class="mb-1 flex items-center gap-3">
					<div class="text-[13px] font-medium text-txt2">自动化规则</div>
					<button
						type="button"
						disabled={autoSaving}
						class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-[12px] text-acc disabled:opacity-50"
						onclick={saveAutomation}
					>
						{autoSaved ? "✓ 已保存" : autoSaving ? "保存中…" : "保存规则"}
					</button>
				</div>
				<p class="mb-2 text-[11px] text-mut2">
					当 Gitea Webhook 事件发生时，自动给关联工单打上目标列的状态标签（事件流同时记录在日志）。留空表示仅记录不移动。
				</p>
				<div class="space-y-2">
					{#each autoRules as r (r.event)}
						<div class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-panel2 px-4 py-2.5">
							<span class="min-w-0 flex-1 text-[13px] text-txt sm:flex-none sm:basis-40">{r.label}</span>
							<span class="font-mono text-[10px] text-mut2">{r.event}</span>
							<select
								class="ml-auto rounded-md border border-line bg-panel2 px-2 py-1 text-xs text-txt2 outline-none"
								value={r.bucket}
								onchange={(e) => {
									const v = (e.currentTarget as HTMLSelectElement).value;
									autoRules = autoRules.map((x) => (x.event === r.event ? { ...x, bucket: v } : x));
								}}
							>
								<option value="">仅记录</option>
								{#each Object.keys(BUCKET_TO_LABEL) as b (b)}
									<option value={b}>{b}</option>
								{/each}
							</select>
						</div>
					{/each}
				</div>
			</div>
		</div>
	{:else if tab === "可见性"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">可见性</h2>
			<p class="mb-4 text-[12px] text-mut">控制谁可以查看和访问你的门户。</p>
			<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
				<div class="flex items-center justify-between">
					<div>
						<div class="text-[13px] text-txt">公开访问</div>
						<div class="text-[11px] text-mut2">允许未登录的访客以只读方式查看（工单/日报/看板）</div>
					</div>
					<button
						type="button"
						role="switch"
						aria-label="公开访问开关"
						aria-checked={publicAccess}
						disabled={visSaving || !data.user}
						class="relative h-5 w-9 rounded-full transition-colors {publicAccess
							? 'bg-emerald-400'
							: 'bg-mut2/50'} disabled:opacity-50"
						onclick={togglePublic}
					>
						<span
							class="absolute top-0.5 size-4 rounded-full bg-white transition-all {publicAccess
								? 'left-4'
								: 'left-0.5'}"
						></span>
					</button>
				</div>
				<div class="mt-3 border-t border-line/60 pt-3 text-[11px] text-mut2">
					{#if !data.user}
						<a href="/login" class="text-acc hover:underline">登录 Gitea 账户</a>后可修改此开关。
					{:else if publicAccess}
						当前：访客可只读浏览，登录后可评论与操作工单。
					{:else}
						当前：仅登录用户可访问，未登录一律跳转登录页（IM 机器人与 Gitea webhook 凭机器凭据不受影响）。
					{/if}
				</div>
			</div>
				<div class="mt-3 rounded-lg border border-line bg-panel2 px-4 py-3">
					<div class="mb-1 text-[12px] text-mut">门户链接（分享给需要查看的人）</div>
					<div class="flex flex-wrap items-center gap-2">
						<code class="min-w-0 flex-1 basis-40 truncate rounded bg-panel px-2 py-1 font-mono text-[12px] text-txt2"
							>{page.url.origin}/</code
						>
						<button
							type="button"
							class="rounded-md border border-line2 px-3 py-1 text-[12px] text-txt2 hover:text-txt"
							onclick={async () => {
								// 同上：走带兜底的 copyText，并给出反馈
								if (await copyText(page.url.origin + "/")) linkCopied = true;
								setTimeout(() => (linkCopied = false), 2000);
							}}
						>{linkCopied ? "已复制" : "复制"}</button>
					</div>
				</div>
		</div>
	{:else if tab === "开发者"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">开发者设置</h2>
			<p class="mb-4 text-[12px] text-mut">管理用于编程方式访问门户的 API 密钥。</p>
			<div class="rounded-lg border border-line bg-panel2/60 p-4">
				<div class="mb-2 flex items-center gap-2 text-[13px] font-medium text-txt">🔑 API 密钥（PORTAL_API_TOKEN）</div>
				<p class="mb-3 text-[11px] leading-relaxed text-mut2">
					用途：① IM 机器人插件（astrbot_plugin_portal 等）的 Bearer 鉴权；② Gitea webhook 的
					HMAC 验签 secret；③ 外部程序调用 /api/issues 建单。完整密钥只存在于部署目录
					.env（容器环境变量），此处仅显示指纹；轮换时改 .env 后同步更新插件配置与 Gitea
					webhook secret。
				</p>
					{#if devKey}
						<div class="flex items-center gap-2">
							<code class="min-w-0 flex-1 truncate rounded bg-panel px-3 py-2 font-mono text-[12px] text-txt2"
								>{devKey.masked}</code
							>
						</div>
				{:else}
					<div class="text-[12px] text-mut2">加载中…（需登录后查看）</div>
				{/if}
			</div>
		</div>
	{:else if tab === "项目集成"}
		{@const integrations = [
			{
				icon: "🔗",
				name: "Gitea 集成",
				desc: "与自部署的 Gitea 实例同步工单（多仓库 Issues、Webhook）。",
				status: "已启用",
				detail:
					"支持多仓库按项目配置 · 登录者身份直达操作（建单/编辑/评论/换状态/拖列）· 事件流水含 issue_label 与 @提及 追踪，经 /api/events（HMAC 验签）落库。"
			},
			{
				icon: "🔗",
				name: "通用 Webhook",
				desc: "接收外部事件（JSON），并对外提供事件流水查询。",
				status: "已启用",
				detail:
					"入站：POST /api/events（X-Gitea-Signature 验签）· 出站：GET /api/events?since=<id>&mention=<账号>（供机器人播报与 Agent 启动检索 @提及）。"
			},
			{
				icon: "🤖",
				name: "机器人集成（API）",
				desc: "通过 Bearer API 查询水位/工单/日报摘要、建单与事件播报（附赠 AstrBot 插件）。",
				status: page.data.features?.bot ? "已启用" : "未配置",
				detail: "机器入口：GET /api/summary、/api/digest、/api/events；建单 POST /api/issues（Bearer）。命令示例见 astrbot_plugin_portal/。"
			},
			{
				icon: "🗂",
				name: "思源笔记",
				desc: "在门户内浏览与阅读自托管思源笔记：目录树、全文检索、块引用跳转。",
				status: page.data.features?.siyuan ? "已启用" : "未配置",
				detail: "配置 SIYUAN_HOST + SIYUAN_TOKEN 后启用：左侧「思源笔记」页 · 目录树 · 全文搜索 · 门户内阅读抽屉。正文只读；编辑请点「去思源 ↗」。"
			},
			{
				icon: "🐙",
				name: "GitHub 集成",
				desc: "与 GitHub Issues 同步任务并启用双向同步。",
				status: "未接入",
				detail: "当前工单单源为自部署 Gitea，暂无接入 GitHub 的需求路径；需要时可通过事件流水网关桥接。"
			},
			{
				icon: "🦊",
				name: "GitLab 集成",
				desc: "与 GitLab.com 或自管理实例同步任务与合并请求。",
				status: "未接入",
				detail: "同上，按需经事件网关桥接。"
			},
			{
				icon: "💬",
				name: "Discord 集成",
				desc: "通过 Webhook 将工单任务更新发送到 Discord 频道。",
				status: "未接入",
				detail: "可基于 /api/events 的出站流水写一个转发器推送 Discord Webhook。"
			},
			{
				icon: "⚡",
				name: "Slack 集成",
				desc: "通过 Incoming Webhook 将工单任务更新发送到 Slack 频道。",
				status: "未接入",
				detail: "同上，按需扩展。"
			},
			{
				icon: "▤",
				name: "Mattermost 集成",
				desc: "借助 Incoming Webhook 把工单任务状态推送到 Mattermost 频道。",
				status: "未接入",
				detail: "同上，按需扩展。"
			},
			{
				icon: "✈️",
				name: "Telegram 集成",
				desc: "通过 Bot 将工单任务更新发送到 Telegram 聊天或话题。",
				status: "未接入",
				detail: "IM 播报已由机器人 API 承载，如需 TG 通道可另配 Bot 转发。"
			}
		]}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">项目集成</h2>
			<p class="mb-4 text-[12px] text-mut">将项目与外部工具和服务连接，简化工作流。</p>
			<div class="space-y-2">
				{#each integrations as itg (itg.name)}
					{@const open = itgOpen === itg.name}
					<div class="rounded-lg border border-line bg-panel2/60">
						<button
							type="button"
							class="flex w-full items-center gap-3 px-4 py-3 text-left"
							onclick={() => (itgOpen = open ? "" : itg.name)}
						>
							<span class="text-base">{itg.icon}</span>
							<div class="min-w-0">
								<div class="flex items-center gap-2 text-[13px] font-medium text-txt">
									{itg.name}
									<span class="rounded border px-1.5 py-0.5 text-[10px] {itg.status === '未接入'
										? 'border-line2 bg-panel2 text-mut'
										: 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300'}">
										{itg.status}
									</span>
								</div>
								<div class="truncate text-[11px] text-mut2">{itg.desc}</div>
							</div>
							<span class="ml-auto shrink-0 text-mut2">{open ? "▾" : "▸"}</span>
						</button>
						{#if open}
							<div class="border-t border-line/60 px-4 py-3 text-[12px] leading-relaxed text-mut">
								{itg.detail}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{:else if tab === "项目"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<div class="mb-1 flex items-center gap-3">
				<h2 class="text-[15px] font-semibold text-txt">项目与多仓库管理</h2>
				{#if data.user}
					<button
						type="button"
						class="ml-auto rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-[12px] text-acc transition-colors hover:bg-acc/25"
						onclick={openNewProject}
					>+ 添加项目</button>
				{/if}
			</div>
			<p class="mb-4 text-[12px] text-mut">
				每个项目绑定一个 Gitea 仓库（owner/repo），可选填筛选标签（同仓多项目时填标签名；独立仓库留空即读取整仓）。
			</p>

			{#if projError}
				<div class="mb-3 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300">{projError}</div>
			{/if}
			{#if projMsg}
				<div class="mb-3 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300">{projMsg}</div>
			{/if}

	{#snippet projectFormCard()}
		<form onsubmit={saveProjectForm} class="space-y-3 rounded-xl border border-acc/30 bg-panel2/80 p-4">
			<div class="flex items-center justify-between">
				<span class="text-[13px] font-medium text-txt">{projForm?.isNew ? "新建项目" : `编辑项目 · ${projForm?.id}`}</span>
				<button type="button" class="text-xs text-mut2 hover:text-txt" onclick={() => (projForm = null)}>取消</button>
			</div>
			<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<label class="block">
					<span class="mb-1 block text-[11px] text-mut2">项目标识（URL ?project= 用）</span>
					<input
						type="text"
						bind:value={projForm!.id}
						disabled={!projForm!.isNew}
						placeholder="如 my-project（小写字母/数字/-/_）"
						class="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 font-mono text-[12px] text-txt outline-none focus:border-acc/40 disabled:opacity-50"
					/>
				</label>
				<label class="block">
					<span class="mb-1 block text-[11px] text-mut2">显示名称</span>
					<input
						type="text"
						bind:value={projForm!.name}
						placeholder="如 我的项目"
						class="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-[12px] text-txt outline-none focus:border-acc/40"
					/>
				</label>
				<label class="block">
					<span class="mb-1 block text-[11px] text-mut2">Gitea 仓库（保存时校验可访问）</span>
					<input
						type="text"
						bind:value={projForm!.repo}
						disabled={projForm!.id === "all"}
						placeholder="owner/repo"
						class="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 font-mono text-[12px] text-txt outline-none focus:border-acc/40 disabled:opacity-50"
					/>
				</label>
				<label class="block">
					<span class="mb-1 block text-[11px] text-mut2">筛选标签（同仓多项目填；整仓留空）</span>
					<input
						type="text"
						bind:value={projForm!.label}
						disabled={projForm!.id === "all"}
						placeholder="留空 = 读取整个仓库"
						class="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-[12px] text-txt outline-none focus:border-acc/40 disabled:opacity-50"
					/>
				</label>
			</div>
			<div class="flex justify-end gap-2">
				<button type="button" class="rounded-md border border-line2 px-3 py-1 text-[12px] text-txt2 hover:text-txt" onclick={() => (projForm = null)}>取消</button>
				<button
					type="submit"
					disabled={projBusy || !projForm!.id.trim() || !projForm!.name.trim() || !projForm!.repo.trim()}
					class="rounded-md bg-acc/85 px-4 py-1 text-[12px] font-medium text-bg hover:bg-acc disabled:opacity-50"
				>{projBusy ? "校验并保存…" : "保存"}</button>
			</div>
		</form>
	{/snippet}

			{#if projForm && projForm.isNew}
				<!-- 新建：表单显示在列表顶部 -->
				<div class="mb-3">
					{@render projectFormCard()}
				</div>
			{/if}

			{#if meta}
				<div class="space-y-2">
					{#each meta.projects as p (p.id)}
						{#if projForm && !projForm.isNew && projForm.id === p.id}
							<!-- 编辑：就地展开在被编辑行的位置（其余行正常上下排列） -->
							{@render projectFormCard()}
						{:else}
						<div class="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel2 px-4 py-3 {p.archived ? 'opacity-60' : ''}">
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-2">
									<a
										href={p.id === "all" ? "/issues" : `/issues?project=${encodeURIComponent(p.id)}`}
										class="text-[13px] font-medium text-txt hover:text-acc"
									>{p.name}</a>
									<span class="font-mono text-[11px] text-mut2">#{p.id}</span>
									{#if BUILTIN_PROJECT_IDS.has(p.id)}
										<span class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2">内置</span>
									{/if}
									{#if p.archived}
										<span class="rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10px] text-amber-300">已归档</span>
									{/if}
								</div>
								<div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-mut2">
									<span class="font-mono">{p.repo}</span>
									<span>·</span>
									<span>{p.label ? `标签筛选：${p.label}` : "整仓工单"}</span>
								</div>
							</div>
							{#if data.user}
								<div class="flex items-center gap-1.5 text-[12px]">
									<button
										type="button"
										disabled={projBusy}
										class="rounded-md border border-line2 bg-panel px-2.5 py-1 text-txt2 hover:border-acc/40 hover:text-txt disabled:opacity-50"
										title="补建看板依赖的状态 / 角色 / 优先级标签（已存在的同名标签不动）"
										onclick={() => ensureLabels(p)}
									>补标签</button>
									<button
										type="button"
										disabled={projBusy}
										class="rounded-md border border-line2 bg-panel px-2.5 py-1 text-txt2 hover:border-acc/40 hover:text-txt disabled:opacity-50"
										onclick={() => openEditProject(p)}
									>编辑</button>
									{#if p.id !== "all"}
										<button
											type="button"
											disabled={projBusy}
											class="rounded-md border border-line2 bg-panel px-2.5 py-1 text-txt2 hover:text-txt disabled:opacity-50"
											onclick={() => toggleArchiveProject(p)}
										>{p.archived ? "恢复" : "归档"}</button>
									{/if}
									{#if !BUILTIN_PROJECT_IDS.has(p.id)}
										<button
											type="button"
											disabled={projBusy}
											class="rounded-md border border-red-400/30 bg-red-400/10 px-2.5 py-1 text-red-300 hover:bg-red-400/20 disabled:opacity-50"
											onclick={() => deleteProjectItem(p)}
										>删除</button>
									{/if}
									</div>
								{/if}
							</div>
						{/if}
					{/each}
				</div>
			{:else}
				<div class="text-[12px] text-mut2">加载项目列表…</div>
			{/if}

			{#if !data.user}
				<p class="mt-4 text-[12px] text-mut2">
					<a href="/login" class="text-acc hover:underline">登录 Gitea 账户</a>后可添加独立仓库项目、编辑或归档现有项目。
				</p>
			{:else}
				<p class="mt-4 text-[11px] text-mut2">
					提示：独立新仓库接入时，建议同时在该仓库 Gitea 设置中配置 Webhook 指向 <code class="font-mono">{page.url.origin}/api/events</code>（事件勾选 issues / issue_comment / issue_label），以启用自动化规则与 @提及 通知。
				</p>
			{/if}
		</div>
	{:else if tab === "成员"}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<div class="mb-1 flex items-center gap-3">
				<h2 class="text-[15px] font-semibold text-txt">成员</h2>
				<span class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2">Gitea 单源</span>
			</div>
			<p class="mb-4 text-[12px] text-mut">
				Gitea 组织成员。账号名是拼音，可以给每位成员起一个中文别名——别名存在门户里，全站（评论、指派、快捷 @）都会显示。
			</p>
			{#if aliasMsg}
				<div class="mb-3 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300">{aliasMsg}</div>
			{/if}
			{#if aliasError}
				<div class="mb-3 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300">{aliasError}</div>
			{/if}
			{#if meta}
				<div class="space-y-2">
					{#each meta.members as c (c.login)}
						{@const editingAlias = aliasEdit === c.login}
						<div class="flex items-center gap-3 rounded-lg border border-line bg-panel2 px-4 py-2.5">
							<img src={c.avatarUrl} alt="" class="size-9 shrink-0 rounded-full bg-panel" />
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
									{#if c.alias}
										<span class="text-[15px] font-semibold text-txt">{c.alias}</span>
										<span class="font-mono text-[12px] text-mut2">{c.login}</span>
									{:else}
										<span class="font-mono text-[13px] text-txt">{c.login}</span>
										<span class="rounded border border-dashed border-amber-400/40 px-1.5 py-0.5 text-[10px] text-amber-300/80">未设别名</span>
									{/if}
								</div>
								<div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-mut">
									{#if c.fullName}<span>Gitea 全名：{c.fullName}</span>{/if}
									{#if c.alias && c.fullName}<span>·</span>{/if}
									{#if c.alias}<span class="text-mut2">别名已覆盖全站显示</span>{/if}
								</div>
							</div>
							{#if data.user?.isAdmin}
								{#if editingAlias}
									<input
										type="text"
										bind:value={aliasDraft}
										maxlength="30"
										placeholder="如：测试"
										class="w-32 rounded-md border border-acc/50 bg-panel px-2 py-1 text-[13px] text-txt outline-none"
										onkeydown={(e) => {
											if (e.key === "Enter") saveAlias(c.login);
											if (e.key === "Escape") aliasEdit = "";
										}}
									/>
									<button
										type="button"
										disabled={aliasBusy}
										class="rounded-md bg-acc/85 px-2.5 py-1 text-[12px] text-bg hover:bg-acc disabled:opacity-50"
										onclick={() => saveAlias(c.login)}
									>{aliasBusy ? "…" : "保存"}</button>
									<button type="button" class="text-[11px] text-mut2 hover:text-txt" onclick={() => (aliasEdit = "")}>取消</button>
								{:else}
									<button
										type="button"
										class="rounded-md border border-line2 px-2.5 py-1 text-[12px] text-txt2 hover:border-acc/40 hover:text-txt"
										onclick={() => {
											aliasDraft = c.alias ?? "";
											aliasEdit = c.login;
											aliasError = "";
											aliasMsg = "";
										}}
									>{c.alias ? "改别名" : "+ 起别名"}</button>
								{#if c.alias}
									<button
										type="button"
										class="text-[11px] text-mut2 hover:text-red-300"
										title="清除别名，回退显示 Gitea 全名"
										onclick={() => {
											aliasDraft = "";
											aliasEdit = c.login;
											saveAlias(c.login);
										}}
									>清除</button>
								{/if}
								{/if}
							{/if}
						</div>
					{:else}
						<div class="text-[12px] text-mut2">暂无成员或加载失败</div>
					{/each}
				</div>
			{:else}
				<div class="text-[12px] text-mut2">加载中…</div>
			{/if}
			<p class="mt-4 text-[12px] text-mut2">
				邀请：在 <a href="{data.urls.gitea}/org/{data.orgs?.[0]?.name ?? ""}/teams" target="_blank" rel="noreferrer" class="text-acc/80 hover:text-acc" title="需先登录 Gitea">Gitea 组织团队设置 ↗</a> 中添加成员（门户自动同步显示）。
			</p>
		</div>
	{:else}
		<div class="rounded-xl border border-line bg-panel p-4 sm:p-6">
			<h2 class="text-[15px] font-semibold text-txt">站点</h2>
			<p class="mb-4 text-[12px] text-mut">数据源与运行状态。</p>
			<div class="space-y-2 text-[13px]">
				<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel2 px-4 py-3">
					<span class="text-txt">Gitea 工单源</span>
					<span class={meta?.gitea?.ok ? "text-emerald-300" : "text-mut2"}>
						{meta ? (meta.gitea.ok ? "● 正常 · " + data.urls.gitea : "● 不可达") : "…"}
					</span>
				</div>
				<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel2 px-4 py-3">
					<span class="text-txt">日报数据（usage.sqlite）</span>
						<span class={meta?.reportData?.ok ? "text-emerald-300" : "text-mut2"}>
							{meta ? (meta.reportData.ok ? "● 正常 · 随日报刷新同步" : "● 未挂载") : "…"}
						</span>
				</div>
				<div class="rounded-lg border border-line bg-panel2 px-4 py-3">
					<div class="flex items-center justify-between">
						<span class="text-txt">思源归档</span>
						<a href="/archive" class="text-acc/80 hover:text-acc">{data.urls.siyuan} ↗</a>
					</div>
					<div class="mt-2 flex items-center justify-between border-t border-line/60 pt-2">
						<span class="text-[12px] text-mut">外链打开思源的方式</span>
						<div class="flex items-center gap-1">
							{#each [{ v: "web", l: "NAS 网页端" }, { v: "app", l: "本机客户端" }] as opt (opt.v)}
								<button
									type="button"
									class="rounded-md border px-2.5 py-1 text-[12px] transition-colors {display.siyuanMode === opt.v
										? 'border-acc/40 bg-acc/15 text-acc'
										: 'border-line2 bg-panel text-txt2 hover:text-txt'}"
									onclick={() => setPref("siyuanMode", opt.v as "app" | "web")}
								>
									{opt.l}
								</button>
							{/each}
						</div>
					</div>
					<div class="mt-2 text-[10px] text-mut2">
						思源笔记已在门户内直接阅读（见左侧「思源笔记」）；此选项只影响少量「在思源中打开」外链：
						NAS 网页端 = 浏览器打开 NAS 上的思源；本机客户端 = 经 siyuan:// 协议唤起已同步的客户端。
					</div>
				</div>
				<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel2 px-4 py-3">
					<span class="text-txt">机器人（AstrBot 插件）</span>
					<span class="text-mut">水位 / 工单 / 日报 / 建单 命令已上线</span>
				</div>
			</div>

			<!-- 运维自检（仅 Gitea 管理员） -->
			{#if data.user?.isAdmin}
					<!-- docs → 思源镜像同步（能力开关关闭时隐藏：SIYUAN_DOCS_MAP 未配置即无镜像目标） -->
					{#if page.data.features?.siyuan}
					<div class="mt-5 rounded-xl border border-line bg-panel2/40 p-4">
						<div class="mb-2 flex items-center gap-2">
							<span class="text-[13px] font-medium text-txt">docs → 思源镜像</span>
							<span class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2">仅管理员</span>
						</div>
						<p class="mb-3 text-[11px] leading-relaxed text-mut2">
							把项目仓 docs（SIYUAN_DOCS_MAP 环境变量配置的仓库全部 Markdown）单向镜像到
							思源 <b class="text-txt2">&lt;SIYUAN_DOCS_NOTEBOOK&gt;&lt;SIYUAN_DOCS_ROOT&gt;/&lt;目录名&gt;/</b>（默认 Game/Project/），每日 04:30 自动同步（只动变更文件，Gitea 删了思源也删）。
							思源侧为只读镜像，权威源始终在 Gitea。
						</p>
					<div class="flex flex-wrap items-center gap-2">
						<button
							type="button"
							disabled={docsSyncing}
							class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1.5 text-[12px] text-acc transition-colors hover:bg-acc/25 disabled:opacity-50"
							onclick={() => void runDocsSync()}
						>{docsSyncing ? "同步中…（首次约 2~5 分钟）" : "⟳ 立即同步"}</button>
						{#if docsSyncResult}
							<span class="text-[11px] {docsSyncResult.ok ? 'text-emerald-300' : 'text-amber-300'}">
								{docsSyncResult.error
									? "失败：" + docsSyncResult.error
									: `完成（${(docsSyncResult.durationMs / 1000).toFixed(1)}s）：新建 ${docsSyncResult.created} · 更新 ${docsSyncResult.updated} · 删除 ${docsSyncResult.removed} · 无变更 ${docsSyncResult.skipped}` +
										(docsSyncResult.failed.length ? ` · 失败 ${docsSyncResult.failed.length} 项` : "")}
							</span>
						{/if}
					</div>
						{#if docsSyncResult?.failed?.length}
						<div class="mt-2 max-h-40 overflow-y-auto rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-[11px] text-red-300">
							{#each docsSyncResult.failed as f (f.path)}
								<div class="truncate">{f.path} — {f.error}</div>
							{/each}
						</div>
					{/if}
					</div>
					{/if}

					<!-- 备份与恢复 -->
				<div class="mt-5 rounded-xl border border-line bg-panel2/40 p-4">
					<div class="mb-2 flex items-center gap-2">
						<span class="text-[13px] font-medium text-txt">备份与恢复</span>
						<span class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2">仅管理员</span>
					</div>
					<p class="mb-3 text-[11px] leading-relaxed text-mut2">
						备份内容：门户主库 portal.db（工单事件 / 项目 / 偏好 / 自动化 / 设置）+ usage.sqlite（Token 日报统计）+
						qwen_plan.json。<b class="text-txt2">不含任何凭据</b>（.env 里的 token 请随部署目录另行保管）。
						恢复会整库覆盖，覆盖前自动留 <code class="rounded bg-panel px-1 font-mono">.pre-restore-时间戳</code> 副本。
					</p>
					<div class="flex flex-wrap items-center gap-2">
						<a
							href="/api/admin/backup"
							class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1.5 text-[12px] text-acc transition-colors hover:bg-acc/25"
							title="下载当前全部数据的备份文件（.portalbak）"
						>⬇ 下载完整备份</a>
						<label class="cursor-pointer rounded-md border border-line2 bg-panel2 px-3 py-1.5 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt {restoring ? 'pointer-events-none opacity-50' : ''}">
							{restoring ? "恢复中…" : "⬆ 上传备份覆盖恢复"}
							<input
								type="file"
								accept=".portalbak,.gz,.db"
								class="hidden"
								onchange={(e) => {
									const f = (e.currentTarget as HTMLInputElement).files?.[0];
									if (f) void doRestore(f);
									e.currentTarget.value = "";
								}}
							/>
						</label>
					</div>
					{#if restoreMsg}
						<div class="mt-2 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-[12px] text-emerald-300">{restoreMsg}</div>
					{/if}
					{#if restoreError}
						<div class="mt-2 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-[12px] text-red-300">{restoreError}</div>
					{/if}
				</div>

				<div class="mt-5 rounded-xl border border-line bg-panel2/40 p-4">
					<div class="mb-3 flex items-center gap-2">
						<span class="text-[13px] font-medium text-txt">运维自检</span>
						<span class="rounded border border-line2 px-1.5 py-0.5 text-[10px] text-mut2">仅管理员可见</span>
						{#if diagLoading}<span class="text-[11px] text-mut2">加载中…</span>{/if}
					</div>
					{#if diag}
						<div class="space-y-2 text-[12px]">
							<div class="flex items-center justify-between rounded-lg border border-line bg-panel px-3 py-2">
								<span class="text-txt2">日报数据 usage.sqlite</span>
								<span class={diag.dataFiles.sqlite.exists && diag.dataFiles.sqlite.mtime && Date.now() - new Date(diag.dataFiles.sqlite.mtime).getTime() < 26 * 3600_000 ? "text-emerald-300" : "text-amber-300"}>
									{fmtFileSync(diag.dataFiles.sqlite.mtime)}
								</span>
							</div>
							<div class="flex items-center justify-between rounded-lg border border-line bg-panel px-3 py-2">
									<span class="text-txt2">千问快照 qwen_plan.json</span>
									<span class={diag.dataFiles.qwen.exists ? "text-emerald-300" : "text-mut2"}>
										{diag.dataFiles.qwen.exists ? fmtFileSync(diag.dataFiles.qwen.mtime) : "无文件"}
									</span>
								</div>
								{#if diag.projects?.length}
									<div class="rounded-lg border border-line bg-panel px-3 py-2">
										<div class="mb-1.5 text-txt2">Webhook 与事件流（按项目仓库）</div>
										{#if diag.projects.some((p) => p.warn)}
											<div class="mb-1.5 rounded bg-amber-400/10 px-2 py-1 text-[11px] leading-relaxed text-amber-300">
												有项目的工单在更新但事件没进来：动态、自动刷新、@提醒、微信播报对它不生效。
												到 Gitea 仓库「设置 → Web 钩子」补一个指向门户 /api/events 的 Gitea 钩子（密钥与门户一致）。
											</div>
										{/if}
										<div class="space-y-1">
											{#each diag.projects as p (p.repo)}
												<div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded bg-panel2/70 px-2 py-1 text-[11px]">
													<span class="min-w-0 flex-1 basis-24 truncate text-txt2">{p.name}</span>
													<span class={p.webhook === "ok" ? "text-emerald-300" : "text-amber-300"}>
														{p.webhook === "ok" ? "✓ Webhook" : p.webhook === "missing" ? "✗ 未配 Webhook" : "? Gitea 查询失败"}
													</span>
													<span class="font-mono text-mut2">
														{p.lastEventAt ? `最后事件 ${fmtLocalTs(p.lastEventAt)}` : "从未收到事件"}
													</span>
													{#if p.lagMin != null && p.lagMin > 30}
														<span class="text-amber-300">事件落后工单更新 {fmtLag(p.lagMin)}</span>
													{/if}
												</div>
											{/each}
										</div>
									</div>
								{/if}
							<div class="rounded-lg border border-line bg-panel px-3 py-2">
								<div class="mb-1.5 flex items-center gap-2">
									<span class="text-txt2">最近 webhook 事件</span>
									<button
										type="button"
										class="ml-auto rounded border border-line2 px-2 py-0.5 text-[11px] text-mut hover:border-acc/40 hover:text-txt disabled:opacity-50"
										disabled={digestLoading}
										onclick={previewDigest}
									>{digestLoading ? "生成中…" : "📰 预览今日日报"}</button>
								</div>
								{#if diag.events.length === 0}
									<div class="text-[11px] text-mut2">暂无事件（Gitea webhook 未触达或尚未配置）</div>
								{:else}
									<div class="max-h-40 space-y-1 overflow-y-auto">
										{#each diag.events as ev (ev.id)}
											<div class="flex items-center gap-2 rounded bg-panel2/70 px-2 py-1 text-[11px] text-mut">
												<span class="font-mono text-mut2">{ev.ts.slice(5, 16)}</span>
												<span class="text-txt2">@{ev.actor}</span>
												<span>{ev.event}.{ev.action || "—"}</span>
												{#if ev.issueNumber}<span class="font-mono text-mut2">#{ev.issueNumber}</span>{/if}
												{#if ev.snippet}<span class="min-w-0 truncate">「{ev.snippet}」</span>{/if}
											</div>
										{/each}
									</div>
								{/if}
								{#if digestText}
									<pre class="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-panel2/70 p-2.5 font-mono text-[11px] leading-relaxed text-txt2">{digestText}</pre>
								{/if}
							</div>
							<div class="rounded-lg border border-line bg-panel px-3 py-2">
								<div class="mb-1.5 text-txt2">错误日志（最近 50 行）</div>
								{#if diag.errorTail}
									<pre class="max-h-52 overflow-auto whitespace-pre-wrap rounded bg-panel2/70 p-2.5 font-mono text-[11px] leading-relaxed text-mut">{diag.errorTail}</pre>
								{:else}
									<div class="text-[11px] text-mut2">✓ 暂无错误记录</div>
								{/if}
							</div>
						</div>
					{:else if !diagLoading}
						<div class="text-[12px] text-mut2">诊断数据加载失败或接口不可用</div>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
	</div>
</div>
