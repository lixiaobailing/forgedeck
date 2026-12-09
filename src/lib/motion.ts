// ── 动效偏好：系统开启「减少动态效果」或用户在设置里关掉动效时，过渡时长归零 ──
// （抽屉 / 面板 / 命令面板 / 灯箱 / 引导共用）
import { prefersReducedMotion } from "svelte/motion";

import { pref } from "#lib/stores/prefs.svelte.ts";

export const reducedMotion = prefersReducedMotion;

/** 过渡时长（ms）：减少动效或用户关闭动效时为 0 */
export function dur(ms: number): number {
	return reducedMotion.current || pref.v.motion === "off" ? 0 : ms;
}
