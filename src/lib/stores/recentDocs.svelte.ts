// ── 思源「最近打开」：本机浏览器最近在面板里读过的 10 篇（localStorage，按账号隔离）──
// 归档页左栏展示，方便回到刚才在读的文档；不写服务端，换设备不跟随。
export interface RecentDoc {
	id: string;
	name: string;
	where: string;
	at: number;
}

const MAX = 10;

function keyOf(login: string | null): string {
	return "portal_recent_docs:" + (login || "guest");
}

function load(login: string | null): RecentDoc[] {
	if (typeof localStorage === "undefined") return [];
	try {
		const raw = JSON.parse(localStorage.getItem(keyOf(login)) ?? "[]") as RecentDoc[];
		return Array.isArray(raw) ? raw.filter((d) => d && typeof d.id === "string" && typeof d.name === "string") : [];
	} catch {
		return [];
	}
}

function save(login: string | null, list: RecentDoc[]): void {
	try {
		localStorage.setItem(keyOf(login), JSON.stringify(list.slice(0, MAX)));
	} catch {
		/* 隐私模式等场景忽略 */
	}
}

export const recentDocs = $state<{ login: string | null; list: RecentDoc[] }>({ login: null, list: [] });

/** 登录态变化时调用（根布局）：切到该账号的最近列表 */
export function initRecentDocs(login: string | null): void {
	if (recentDocs.login === login) return;
	recentDocs.login = login;
	recentDocs.list = load(login);
}

/** 读过一篇：置顶（已存在则上移），超过 10 篇丢弃最旧的 */
export function pushRecentDoc(d: Omit<RecentDoc, "at">): void {
	const rest = recentDocs.list.filter((x) => x.id !== d.id);
	recentDocs.list = [{ ...d, at: Date.now() }, ...rest].slice(0, MAX);
	save(recentDocs.login, recentDocs.list);
}

export function clearRecentDocs(): void {
	recentDocs.list = [];
	save(recentDocs.login, []);
}
