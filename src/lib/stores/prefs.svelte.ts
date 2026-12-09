// ── 用户偏好（显示选项 / 工作流列 / 看板排序）────────────────────
// 登录用户：存服务端 portal.db（按 Gitea 登录名，换设备不丢）
// 游客：回退 localStorage（本机浏览器）
// 用法：页面通过 pref 对象读；写用 setPref()/setColumns()/setOrder()（自动选存储）
import { browser } from "$app/env";

export interface BoardColumn {
	name: string; // 桶名
	done: boolean; // 完成列（拖入即关闭工单）
	/** 该列允许把工单固定在顶部（缺省 = 非完成列允许，完成列不允许） */
	pinnable?: boolean;
}

interface PrefsShape {
	showNumber: boolean;
	showAssignee: boolean;
	showLabels: boolean;
	showAgo: boolean;
	sidebarOpen: boolean;
	fontScale: number;
	siyuanMode: "app" | "web";
	/** 默认视图：点击侧边栏项目时进入的工单视图 */
	defaultView: "issues" | "board";
	/** 主题色（强调色，hex）：按钮 / 链接 / 高亮 */
	accent: string;
	/** 数据主题：深色（默认）/ 浅色。浅色首轮——bg-white/α 微透明叠层在浅色下会偏淡 */
	theme: "dark" | "light";
	/** 界面动效：auto = 跟随系统（reduced-motion 时自动静止）；off = 全站静止 */
	motion: "auto" | "off";
	columns: BoardColumn[];
	/** 看板手动排序：key = "board:<projectId>"，value = { 列名: [repo#n…] }（复合键，跨仓不撞号） */
	boardOrder: Record<string, Record<string, string[]>>;
	/** 折叠的看板列名 */
	collapsedCols: string[];
	/** 总览页「套餐实时水位」展示的水位组 key（1~2 个；空 = 默认取前 1 组） */
	waterKeys: string[];
	/** 固定置顶的工单键（`repo#n`）：看板列顶与列表置顶区按它排序 */
	pinned: string[];
}

export const FONT_SCALES: Array<{ label: string; value: number }> = [
	{ label: "小", value: 1 },
	{ label: "标准（默认）", value: 1.25 },
	{ label: "大", value: 1.45 }
];

/** 主题色候选：都是亮色（深色界面下按钮上的深色文字才读得清） */
export const ACCENTS: Array<{ label: string; value: string }> = [
	{ label: "雾蓝（默认）", value: "#8ab4ff" },
	{ label: "藤紫", value: "#b7a5ff" },
	{ label: "青碧", value: "#7cd5e6" },
	{ label: "薄荷", value: "#8fdcb0" },
	{ label: "樱粉", value: "#f4a8c8" },
	{ label: "暖橙", value: "#f5b57a" }
];
export const DEFAULT_ACCENT = ACCENTS[0].value;

/** 只认候选表里的主题色（偏好来自客户端存储，写入 CSS 变量前必须校验） */
export function validAccent(v: unknown): string {
	return typeof v === "string" && ACCENTS.some((a) => a.value === v) ? v : DEFAULT_ACCENT;
}

/** 只认 dark / light（主题偏好来自客户端存储，写 dataset 前必须校验） */
export function validTheme(v: unknown): "dark" | "light" {
	return v === "light" ? "light" : "dark";
}

export const DEFAULT_COLUMNS: BoardColumn[] = [
	{ name: "待认领", done: false, pinnable: true },
	{ name: "进行中", done: false, pinnable: true },
	{ name: "待拍板", done: false, pinnable: true },
	{ name: "已完成", done: true }
];

export const DEFAULTS: PrefsShape = {
	showNumber: true,
	showAssignee: true,
	showLabels: true,
	showAgo: true,
	sidebarOpen: true,
	fontScale: 1.25,
	siyuanMode: "web",
	defaultView: "issues",
	accent: DEFAULT_ACCENT,
	theme: "dark",
	motion: "auto",
	columns: DEFAULT_COLUMNS,
	boardOrder: {},
	collapsedCols: [],
	waterKeys: [],
	pinned: []
};

const LS_KEY = "portal_prefs_v2";

function loadLocal(): PrefsShape {
	if (!browser) return DEFAULTS;
	try {
		const raw = localStorage.getItem(LS_KEY);
		if (raw) return { ...DEFAULTS, ...JSON.parse(raw) as Partial<PrefsShape> };
		// 一次性迁移旧的三个 key
		const legacy: Partial<PrefsShape> = {};
		const d = JSON.parse(localStorage.getItem("portal_display") ?? "{}") as Record<string, unknown>;
		Object.assign(legacy, d);
		const w = JSON.parse(localStorage.getItem("portal_workflow") ?? "null") as BoardColumn[] | null;
		if (Array.isArray(w) && w.length) legacy.columns = w;
		// 旧 portal_board_order 为纯编号数组（无 repo 前缀），复合键体系下无法对应 → 不迁移
		return { ...DEFAULTS, ...legacy };
	} catch {
		return DEFAULTS;
	}
}

function saveLocal(p: PrefsShape) {
	if (!browser) return;
	try {
		localStorage.setItem(LS_KEY, JSON.stringify(p));
	} catch {
		/* 隐私模式等场景忽略 */
	}
}

/** 原始偏好（含嵌套结构），只在显式请求时才快照。
 *  初始值必须与 SSR 一致（DEFAULTS），绝不在模块顶层同步读 localStorage：
 *  否则客户端水合时 pinned / boardOrder / collapsedCols 会与 SSR HTML 错位，
 *  Svelte 5 水合阶段对 {#each} 里的 {@html} 直接复用 SSR 节点，导致置顶单与相邻卡片标题串位。
 *  水合完成后由布局层 $effect 调 initPrefs() 立即应用本地缓存与服务端偏好。 */
export const pref = $state<{ v: PrefsShape }>({ v: { ...DEFAULTS } });

let currentLogin: string | null = null;
/** 已初始化过的登录态（undefined = 尚未跑过水合后初始化）；同账号 refreshAll 不重复拉服务端 */
let initedLogin: string | null | undefined = undefined;
let initSeq = 0;
let serverLoaded = false;
/** 首次服务端偏好尚未返回前，用户已在本页改过偏好：拉回旧数据时不再覆盖，改为直接推服务端 */
let localTouchedBeforeLoad = false;
let syncing = false;
let dirty = false;

/** 登录态变化时调用（水合后首次触发）：先同步套用本机缓存，登录态再拉服务端合并；登出回退本地 */
export async function initPrefs(login: string | null): Promise<void> {
	if (!browser) return;
	if (login === initedLogin) return;
	initedLogin = login;
	currentLogin = login;
	const seq = ++initSeq;
	// 首次进入（水合后）或登出：立刻应用本机缓存（此时 hydrating=false，Svelte 按 key 正确重排并更新 {@html}）
	if (!serverLoaded || !login) {
		pref.v = loadLocal();
	}
	if (!login) {
		serverLoaded = false;
		localTouchedBeforeLoad = false;
		return;
	}
	serverLoaded = false;
	localTouchedBeforeLoad = false;
	try {
		const r = await fetch("/api/prefs");
		if (seq !== initSeq) return;
		if (r.ok) {
			const d = await r.json() as { prefs?: Partial<PrefsShape> };
			if (seq !== initSeq) return;
			serverLoaded = true;
			// 若拉取在途期间用户已经点过固定/改过偏好，不拿旧服务端数据冲掉，直接把最新本地推上去
			if (localTouchedBeforeLoad) {
				localTouchedBeforeLoad = false;
				void push();
				return;
			}
			// 服务端还没有 pinned 键（升级后首次拉取）时回退本机值，避免固定列表被空数组清掉
			const localPinned = pref.v.pinned ?? [];
			if (d.prefs && Object.keys(d.prefs).length) {
				// 服务端为准；嵌套结构缺省回落默认
				pref.v = {
					...DEFAULTS,
					...d.prefs,
					accent: validAccent(d.prefs.accent),
					columns: Array.isArray(d.prefs.columns) && d.prefs.columns.length ? d.prefs.columns : DEFAULT_COLUMNS,
					boardOrder: d.prefs.boardOrder && typeof d.prefs.boardOrder === "object" ? d.prefs.boardOrder : {},
					collapsedCols: Array.isArray(d.prefs.collapsedCols) ? d.prefs.collapsedCols : [],
					waterKeys: Array.isArray(d.prefs.waterKeys) ? d.prefs.waterKeys : [],
					pinned: Array.isArray(d.prefs.pinned) ? d.prefs.pinned : localPinned
				};
				saveLocal(pref.v);
			}
		}
	} catch {
		/* 离线：继续用本地 */
	}
}

async function push(): Promise<void> {
	saveLocal(pref.v);
	if (!currentLogin) return;
	if (!serverLoaded) {
		localTouchedBeforeLoad = true;
		return;
	}
	if (syncing) {
		dirty = true;
		return;
	}
	syncing = true;
	try {
		do {
			dirty = false;
			await fetch("/api/prefs", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify($state.snapshot(pref.v))
			});
		} while (dirty);
	} catch {
		/* 失败下次再推；本地已有回退 */
	} finally {
		syncing = false;
	}
}

type ScalarKey = 
	"showNumber" |
	"showAssignee" |
	"showLabels" |
	"showAgo" |
	"sidebarOpen" |
	"fontScale" |
	"siyuanMode" |
	"defaultView" |
	"accent" |
	"theme" |
	"motion";

export function setPref<K extends ScalarKey>(key: K, value: PrefsShape[K]): void {
	pref.v[key] = value;
	void push();
}

export function setColumns(cols: BoardColumn[]): void {
	// 保留 pinnable（缺省不下发，读取侧按「非完成列默认允许」兜底）
	pref.v.columns = cols.map((c) => ({
		name: c.name,
		done: !!c.done,
		...c.pinnable !== undefined ? { pinnable: !!c.pinnable } : {}
	}));
	void push();
}

/** 列是否允许把工单固定在顶部：完成列一律不允许；其余缺省允许（未显式关过即允许） */
export function isColPinnable(col: BoardColumn): boolean {
	return !col.done && col.pinnable !== false;
}

/** 切换某张工单的「固定置顶」（`repo#n` 键） */
export function togglePinned(key: string): void {
	const cur = pref.v.pinned ?? [];
	pref.v.pinned = cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key];
	void push();
}

export function resetColumns(): void {
	setColumns(DEFAULT_COLUMNS);
}

export function setOrder(key: string, map: Record<string, string[]>): void {
	pref.v.boardOrder = { ...pref.v.boardOrder, [key]: map };
	void push();
}

export function toggleColCollapsed(name: string): void {
	const cur = pref.v.collapsedCols ?? [];
	pref.v.collapsedCols = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
	void push();
}

/** 总览页水位组选择（1~2 个，空数组 = 默认取前 1 组） */
export function setWaterKeys(keys: string[]): void {
	pref.v.waterKeys = keys.slice(0, 2);
	void push();
}

/** 兼容旧名 */
export const display = {
	get showNumber() { return pref.v.showNumber; },
	get showAssignee() { return pref.v.showAssignee; },
	get showLabels() { return pref.v.showLabels; },
	get showAgo() { return pref.v.showAgo; },
	get sidebarOpen() { return pref.v.sidebarOpen; },
	get fontScale() { return pref.v.fontScale; },
	get siyuanMode() { return pref.v.siyuanMode; },
	get defaultView() { return pref.v.defaultView; }
};
export const workflow = {
	get columns() { return pref.v.columns; }
};
