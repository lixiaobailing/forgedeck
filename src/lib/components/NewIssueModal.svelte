<script lang="ts">
	// ── 新建工单弹窗（三段式模板：标题 / 描述 / 标签与指派）──
	// repo 传入时按仓库直建（跨仓子任务派生）；initial 用于子任务预填标题/正文/标签。
	// projects 传入时（总览/聚合视图）显示项目下拉：建单落所选项目自己的仓库，
	// 标签表按该仓库实时拉取（不再依赖归档仓 pm 的标签表）。
	import { refreshAll } from "$app/navigation";
	import { page } from "$app/state";
	import LabelPicker from "#lib/components/LabelPicker.svelte";
	import { makeNameLookup } from "#lib/members.ts";
	import { device } from "#lib/stores/device.svelte.ts";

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
	interface ProjectOpt {
		id: string;
		name: string;
		repo: string;
	}
	let {
		repo,
		project = "all",
		projectLabel = "",
		labels = [],
		members = [],
		projects,
		initial,
		onClose,
		onCreated
	}: {
		repo?: string; // 跨仓直建（POST body.repo）
		project?: string;
		projectLabel?: string;
		labels?: LabelOpt[];
		members?: Member[];
		projects?: ProjectOpt[]; // 传入则显示项目下拉（总览/聚合视图建单）
		initial?: { title?: string; body?: string; labels?: string[] };
		onClose: () => void;
		onCreated?: (n: number, repo?: string) => void;
	} = $props();

	const TEMPLATE = `## 目标

（做什么、为什么）

## 验收

- （可判定的完成标准，1~3 条）

## 依据

- （文档链接 / 上游单号 / 待办号）
`;

	// 项目选择：all 视图默认选第一个具体项目（建单要有落仓）；具体项目页锁定
	// svelte-ignore state_referenced_locally
	let selProject = $state(
		project === "all" && projects?.length ? (projects.find((p) => p.id !== "all")?.id ?? "all") : project
	);
	const selRepo = $derived(
		repo ?? (projects?.find((p) => p.id === selProject)?.repo ?? "")
	);
	const showPicker = $derived(!!projects && projects.length > 1 && !repo);

	// svelte-ignore state_referenced_locally
	let title = $state(initial?.title ?? "");
	// svelte-ignore state_referenced_locally
	let body = $state(initial?.body ?? TEMPLATE);
	let due = $state("");
	// svelte-ignore state_referenced_locally
	let selLabels = $state<string[]>(
		[...new Set(["⏳待认领", ...(initial?.labels ?? [])])].filter(Boolean)
	);
	let selAssignees = $state<string[]>([]);
	let showAssign = $state(false);
	let busy = $state(false);
	let error = $state("");
	const nameOf = $derived(makeNameLookup(members));

	// 标签表：picker 模式按所选仓库实时拉取；其余用调用方传入的集合
	let repoLabels = $state<LabelOpt[] | null>(null);
	const labelOpts = $derived(repoLabels ?? labels);
	$effect(() => {
		if (!showPicker || !selRepo) return;
		repoLabels = null;
		const ctl = new AbortController();
		fetch(`/api/meta?repo=${encodeURIComponent(selRepo)}`, { signal: ctl.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((d) => {
				if (d?.ok && Array.isArray(d.labels) && d.labels.length) {
					repoLabels = d.labels;
					// 切仓后清掉在新仓标签表里不存在的已选项（防止提交 400）
					const names = new Set<string>(d.labels.map((l: LabelOpt) => l.name));
					selLabels = selLabels.filter((n) => names.has(n));
				}
			})
			.catch(() => {});
		return () => ctl.abort();
	});

	// 项目标签默认勾上（同仓多项目场景；独立仓库项目 label 为空无此效果）
	$effect(() => {
		if (projectLabel && !selLabels.includes(projectLabel)) {
			selLabels = [...selLabels, projectLabel];
		}
	});

	// 角色快捷：勾了角色标签 → 默认指派给对应账号（映射存设置表 role_assign_map，
	// 由布局层下发到 page.data；未配置时勾角色标签不自动指派，负责人手动选）
	const ROLE_TO_AGENT = $derived((page.data.roleAssignMap as Record<string, string> | undefined) ?? {});
	function toggleLabel(n: string) {
		const next = selLabels.includes(n) ? selLabels.filter((x) => x !== n) : [...selLabels, n];
		// 状态标签互斥：勾新的去旧的
		const STATES = ["⏳待认领", "🔄进行中", "⏸挂起", "✅完成", "待拍板", "升级"];
		const stateSel = next.filter((x) => STATES.includes(x));
		const clean = stateSel.length > 1 ? next.filter((x) => !STATES.includes(x) || x === n) : next;
		selLabels = clean;
		// 角色标签 → 自动指派
		const role = clean.find((x) => ROLE_TO_AGENT[x]);
		if (role && members.some((m) => m.login === ROLE_TO_AGENT[role])) {
			selAssignees = [ROLE_TO_AGENT[role]];
		}
	}

	// 截止日按浏览器本地时区的「当天 23:59:59」解释（此前写死 +08:00，其它时区会错一天）
	function dueIso(d: string): string | undefined {
		const m = d.split("-").map(Number);
		if (m.length !== 3 || m.some((n) => !Number.isFinite(n))) return undefined;
		return new Date(m[0], m[1] - 1, m[2], 23, 59, 59).toISOString();
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		busy = true;
		error = "";
		try {
			const url = repo ? "/api/issues" : `/api/issues?project=${encodeURIComponent(selProject)}`;
			const r = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: title.trim(),
					body,
					labels: selLabels,
					assignees: selAssignees,
					due: due ? dueIso(due) : undefined,
					...(repo ? { repo } : {})
				})
			});
			const d = await r.json().catch(() => ({ ok: false }));
			if (!d.ok) throw new Error(d.error ?? "建单失败");
			await refreshAll();
			onCreated?.(d.number, d.repo);
			onClose();
		} catch (err) {
			error = String(err).slice(0, 120);
		} finally {
			busy = false;
		}
	}

	// 防丢：已填了标题或改过正文时，Esc / 点遮罩 / 取消 先确认一次（此前直接丢弃）
	function isDirty(): boolean {
		return title.trim() !== "" || body !== (initial?.body ?? TEMPLATE);
	}
	function guardClose() {
		if (busy || !isDirty() || confirm("已填写的内容还未提交，确定丢弃？")) onClose();
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") guardClose();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<button type="button" class="fixed inset-0 z-[55] cursor-default bg-black/50" aria-label="关闭" onclick={guardClose}></button>

<!-- 手机端：底部全屏抽屉式（软键盘顶起时仍有足够空间）；PC：顶部居中弹窗 -->
<div class="{device.mobile
	? 'fixed inset-x-0 bottom-0 top-10 z-[56] rounded-t-2xl'
	: 'fixed inset-x-0 top-14 z-[56] mx-auto w-full max-w-2xl rounded-xl'} border border-line bg-panel shadow-2xl">
	<form onsubmit={submit} aria-label="新建工单" class="{device.mobile ? 'h-full' : 'max-h-[80vh]'} overflow-y-auto p-4 sm:p-5">
		<div class="mb-3 flex flex-wrap items-baseline gap-2">
			<h2 class="text-[15px] font-semibold text-txt">新建工单</h2>
			{#if showPicker}
				<select
					bind:value={selProject}
					class="max-w-full rounded-md border border-line bg-panel2 px-2 py-1 text-[12px] text-txt2 outline-none"
					title="工单落到所选项目的仓库"
				>
					{#each (projects ?? []).filter((p) => p.id !== "all") as p (p.id)}
						<option value={p.id}>{p.name}</option>
					{/each}
				</select>
				{#if selRepo}<span class="max-w-full truncate font-mono text-[10px] text-mut2">{selRepo}</span>{/if}
			{:else if repo}
				<span class="max-w-full truncate text-[11px] text-mut2">· {repo}</span>
			{/if}
			<span class="hidden text-[11px] text-mut2 sm:inline">标题 ≤25 字、动宾结构 · 正文三段式</span>
			<button type="button" class="ml-auto grid size-7 place-items-center rounded-md border border-line2 bg-panel2 text-mut hover:text-txt sm:border-0 sm:bg-transparent sm:p-0" onclick={guardClose} aria-label="关闭">✕</button>
		</div>

		<input
			type="text"
			bind:value={title}
			maxlength="200"
			placeholder="标题：做什么（不超过 25 字）"
			class="mb-2 w-full rounded-md border border-line bg-panel2 px-3 py-2 text-[14px] text-txt outline-none focus:border-acc/40 max-sm:text-[16px]"
		/>
		<div class="mb-1 text-right text-[10px] {title.length > 25 ? 'text-amber-300' : 'text-mut2'}">
			{title.length} 字{title.length > 25 ? " · 超过 25 字，建议缩短" : ""}
		</div>

		<textarea
			bind:value={body}
			rows="10"
			class="w-full rounded-md border border-line bg-panel2 px-3 py-2 font-mono text-[12px] leading-relaxed text-txt2 outline-none focus:border-acc/40"
		></textarea>

		<div class="mt-3 rounded-lg border border-line/60 bg-panel2/40 p-3">
			<div class="mb-1 flex items-center gap-2">
				<span class="text-[11px] text-mut2">标签</span>
				{#if showPicker && repoLabels === null}
					<span class="text-[10px] text-mut2">读取 {selRepo} 标签表…</span>
				{/if}
			</div>
			<LabelPicker labels={labelOpts} selected={selLabels} onToggle={toggleLabel} />
		</div>

			<div class="mt-2 rounded-lg border border-line/60 bg-panel2/40 p-3">
				<div class="mb-1 flex items-center justify-between">
					<span class="text-[11px] text-mut2">指派</span>
					<button type="button" class="text-[10px] text-acc/80 hover:text-acc" onclick={() => (showAssign = !showAssign)}>
						{showAssign ? "收起" : "选择成员"}
					</button>
				</div>
				<div class="flex flex-wrap items-center gap-1.5">
					{#each selAssignees as a (a)}
						<span class="flex items-center gap-1 rounded-full bg-acc/10 px-2 py-0.5 text-[11px] text-acc/90" title="@{a}">
							@{nameOf(a)}
							<button type="button" class="text-acc/60 hover:text-red-300" onclick={() => (selAssignees = selAssignees.filter((x) => x !== a))}>×</button>
						</span>
					{/each}
					{#if showAssign}
						{#each members.filter((m) => !selAssignees.includes(m.login)) as m (m.login)}
							<button
								type="button"
								class="rounded-full border border-line2 px-2 py-0.5 text-[11px] text-txt2 hover:border-acc/40 hover:text-txt"
								title="@{m.login}"
								onclick={() => (selAssignees = [...selAssignees, m.login])}
							>+ @{nameOf(m.login)}</button>
						{/each}
					{/if}
				</div>
				<div class="mt-2 flex flex-wrap items-center gap-2 border-t border-line/40 pt-2">
					<span class="text-[11px] text-mut2">截止日期（可选）</span>
					<input
						type="date"
						bind:value={due}
						class="rounded-md border border-line bg-panel2 px-2 py-0.5 text-[11px] text-txt2 outline-none"
					/>
					{#if due}
						<button type="button" class="text-[11px] text-mut2 hover:text-txt" onclick={() => (due = "")}>清除</button>
					{/if}
				</div>
			</div>

		{#if error}
			<div class="mt-3 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-xs text-red-300">{error}</div>
		{/if}

		<div class="mt-4 flex justify-end gap-2">
			<button type="button" class="rounded-md border border-line2 px-4 py-1.5 text-[13px] text-txt2 hover:text-txt" onclick={guardClose}>取消</button>
			<button
				type="submit"
				disabled={busy || !title.trim()}
				class="btn-primary"
			>
				{busy ? "创建中…" : "创建工单"}
			</button>
		</div>
	</form>
</div>
