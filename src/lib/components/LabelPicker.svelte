<script lang="ts">
	// ── 标签多选（抽屉编辑 / 建单表单共用）────────────────────────
	// 只列仓库里真实存在的标签；按类别分组；选中高亮。
	interface L {
		id: number;
		name: string;
		color: string;
	}
	let { labels, selected, onToggle, size = "sm" }: {
		labels: L[];
		selected: string[];
		onToggle: (name: string) => void;
		size?: "sm" | "xs";
	} = $props();

	const CATS: Array<{ title: string; test: (n: string) => boolean }> = [
		{ title: "状态", test: (n) => ["⏳待认领", "🔄进行中", "⏸挂起", "✅完成", "待拍板", "升级"].includes(n) },
		{ title: "角色", test: (n) => ["程序", "测试", "策划", "美术", "用户"].includes(n) },
		{ title: "项目", test: (n) => /^[a-z][a-z0-9_-]{1,20}$/.test(n) },
		{ title: "优先级", test: (n) => /^P[0-2]$/.test(n) }
	];
	const groups = $derived.by(() => {
		const used = new Set<string>();
		const out: Array<{ title: string; items: L[] }> = [];
		for (const c of CATS) {
			const items = labels.filter((l) => !used.has(l.name) && !l.name.startsWith("status:") && c.test(l.name));
			if (items.length) {
				items.forEach((i) => used.add(i.name));
				out.push({ title: c.title, items });
			}
		}
		const rest = labels.filter((l) => !used.has(l.name) && !l.name.startsWith("status:"));
		if (rest.length) out.push({ title: "其它", items: rest });
		return out;
	});
	const pad = $derived(size === "xs" ? "px-1 py-0.5 text-[10px]" : "px-1.5 py-0.5 text-[11px]");
</script>

<div class="flex flex-wrap gap-x-3 gap-y-1.5">
	{#each groups as g (g.title)}
		<span class="flex flex-wrap items-center gap-1">
			<span class="mr-0.5 text-[10px] text-mut2">{g.title}</span>
			{#each g.items as l (l.id)}
				{@const on = selected.includes(l.name)}
				<button
					type="button"
						class="rounded border transition-colors {pad} {on
							? 'border-transparent font-medium text-bg'
							: 'border-line2 bg-panel2 text-txt2 hover:border-acc/40'}"
						style={on ? `background:#${l.color}` : ""}
					onclick={() => onToggle(l.name)}
					aria-pressed={on}
				>
					{l.name}
				</button>
			{/each}
		</span>
	{/each}
</div>
