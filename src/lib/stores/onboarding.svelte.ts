// ── 新手引导：进度与「是否看过」──────────────────────────────────
// 独立于偏好（PrefsShape）：只关心「看过没有」，不参与列 / 置顶那套合并逻辑。
// 登录用户写服务端 user_prefs.onboarding（换设备不重复弹）；游客写 localStorage。
import { browser } from "$app/env";

const LS_KEY = "portal_onboarding_v1";

interface OnboardingRecord {
	done: boolean;
	at?: string;
}

export const tour = $state({ open: false, i: 0 });

let initedLogin: string | null | undefined = undefined;
let login: string | null = null;
/** 已看过（本地或服务端任一记录） */
let seen = false;
/** 本次会话是否已经自动弹过（登录页先跑过一次 init 时不能因此跳过自动开始） */
let autoStarted = false;

function readLocal(): OnboardingRecord | null {
	if (!browser) return null;
	try {
		const raw = localStorage.getItem(LS_KEY);
		return raw ? JSON.parse(raw) as OnboardingRecord : null;
	} catch {
		return null;
	}
}

function writeLocal(rec: OnboardingRecord): void {
	if (!browser) return;
	try {
		localStorage.setItem(LS_KEY, JSON.stringify(rec));
	} catch {
		/* 隐私模式等场景忽略 */
	}
}

async function readServer(): Promise<OnboardingRecord | null> {
	try {
		const r = await fetch("/api/prefs");
		if (!r.ok) return null;
		const d = await r.json() as { prefs?: { onboarding?: OnboardingRecord } };
		return d.prefs?.onboarding ?? null;
	} catch {
		return null;
	}
}

function writeServer(rec: OnboardingRecord): void {
	if (!login) return;
	void fetch("/api/prefs", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ onboarding: rec })
	}).catch(() => {
		/* 失败不影响：本地已记「看过」 */
	});
}

/** 登录态变化时调用：本地与服务端都没有「看过」记录时自动开始（autoStart=false 时只同步记录） */
export async function initOnboarding(l: string | null, autoStart: boolean): Promise<void> {
	if (!browser) return;
	if (l !== initedLogin) {
		initedLogin = l;
		login = l;
		const local = readLocal();
		const server = l ? await readServer() : null;
		if (server?.done && !local?.done) writeLocal(server);
		seen = !!local?.done || !!server?.done;
	}
	if (!autoStart || autoStarted || seen) return;
	autoStarted = true;
	// 等首屏渲染完再弹，避免和页面数据加载抢注意力
	setTimeout(() => {
		tour.i = 0;
		tour.open = true;
	}, 900);
}

export function startTour(): void {
	tour.i = 0;
	tour.open = true;
}

/** 关闭引导；跳过与完成都记「已看过」，避免每次进页面都弹（顶栏 ? 可重看） */
export function closeTour(): void {
	if (!tour.open) return;
	tour.open = false;
	const rec: OnboardingRecord = { done: true, at: new Date().toISOString() };
	writeLocal(rec);
	writeServer(rec);
}
