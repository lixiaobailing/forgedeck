// ── 前端统一 API 客户端（复审 A2 的轻量落地）────────────────────
// 统一：超时 / 错误文案归一 / ok=false 抛错。逐步把页面里散落的 fetch 迁过来。
// 用法：const d = await api<{ list: X[] }>("/api/summary?project=all");
//       await api("/api/issues", { method: "POST", body: JSON.stringify(payload) });
export async function api<T = Record<string, unknown>>(
	path: string,
	init: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), init.timeoutMs ?? 15_000);
	try {
		const r = await fetch(path, { ...init, signal: ctl.signal });
		const d = (await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }))) as {
			ok?: boolean;
			error?: string;
		};
		if (!r.ok || d.ok === false) {
			throw new Error(String(d?.error ?? "HTTP " + r.status));
		}
		return d as T;
	} finally {
		clearTimeout(timer);
	}
}
