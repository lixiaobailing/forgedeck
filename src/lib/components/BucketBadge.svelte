<script lang="ts">
	// ── 状态徽标（美术清单 §1.1）：基础规格（.fd-badge）+ 三级语义 + 形状图标 ──
	// 全站唯一徽标出口：总览 / 列表 / 看板 / 抽屉 / 事件页共用。
	import { BUCKET_STYLE, bucketTier } from "#lib/buckets.ts";
	import StateIcon from "#lib/components/StateIcon.svelte";

	let { bucket, label = bucket }: { bucket: string; label?: string } = $props();
	const tier = $derived(bucketTier(bucket));
	const tierCls = $derived(tier === "L3" ? "fd-badge-l3 shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-warn)_10%,transparent)]" : tier === "L2" ? "fd-badge-l2" : "fd-badge-l1");
</script>

<span class="fd-badge {tierCls} {BUCKET_STYLE[bucket] ?? BUCKET_STYLE['其他']}">
	<StateIcon bucket={bucket} />
	<span>{label}</span>
</span>
