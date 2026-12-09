// ── 思源笔记客户端（归档检索，只读）────────────────────────────
// SIYUAN_HOST / SIYUAN_TOKEN 全部来自环境变量；未配置 SIYUAN_HOST 时
// SIYUAN_ENABLED = false：所有思源调用立即抛「未启用」，不发任何网络请求
//（页面/搜索按能力开关隐藏入口，见布局层 features.siyuan）。
export const SIYUAN_HOST = process.env.SIYUAN_HOST?.trim().replace(/\/+$/, "") || "";
export const SIYUAN_ENABLED = Boolean(SIYUAN_HOST);

/** 思源 /api/query/sql 不带 limit 时默认只回 64 条：所有文档查询显式给足上限
 *  （此前归档页每个笔记本最多只显示 64 篇就是这个原因） */
export const SQL_DOC_LIMIT = 5000;

export interface SiyuanDoc {
	id: string;
	name: string;
	hpath: string;
	updated: string;
}

export function siyuanToken(): string {
	return process.env.SIYUAN_TOKEN?.trim() ?? "";
}

async function siyuanPost<T>(apiPath: string, payload: Record<string, unknown>): Promise<T> {
	if (!SIYUAN_ENABLED) throw new Error("siyuan 未启用：未配置 SIYUAN_HOST");
	const r = await fetch(SIYUAN_HOST + apiPath, {
		method: "POST",
		 headers: {
			Authorization: "Token " + siyuanToken(),
			"Content-Type": "application/json"
		},
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(8000)
	});
	if (!r.ok) throw new Error("siyuan " + r.status + " " + apiPath);
	const d = (await r.json()) as { code: number; msg?: string; data: T };
	if (d.code !== 0) throw new Error("siyuan api " + apiPath + ": " + (d.msg ?? ""));
	return d.data;
}

// ── 写侧（docs → 思源镜像管道用；只做"建/删"两种最小操作）────────
/** 在笔记本内按 hpath 创建 Markdown 文档，返回新文档 id。hpath 已存在时思源会报错——调用方先查重。 */
export async function createSiyuanDoc(box: string, hpath: string, md: string): Promise<string> {
	const id = await siyuanPost<string>("/api/filetree/createDocWithMd", { notebook: box, path: hpath, markdown: md });
	if (typeof id !== "string" || !id) throw new Error("createDocWithMd 未返回 id");
	return id;
}

/** 删除文档（思源 removeDoc 需要存储路径 /data/<box>/<id>.sy） */
export async function removeSiyuanDoc(box: string, syId: string): Promise<void> {
	await siyuanPost("/api/filetree/removeDoc", { notebook: box, path: `/data/${box}/${syId}.sy` });
}

/** 按文档 hpath 查 doc id（不存在返回 null）——create 撞路径前的防御性查重 */
export async function findSiyuanDocIdByPath(box: string, hpath: string): Promise<string | null> {
	const esc = hpath.replace(/'/g, "''");
	const rows = await siyuanPost<Array<{ id: string }>>("/api/query/sql", {
		stmt: `select id from blocks where type='d' and box='${box}' and hpath='${esc}' limit 1`
	});
	return rows?.[0]?.id ?? null;
}

/** 思源块 / 笔记本 id：14 位时间戳-7 位随机串。不合法直接拒绝，不进任何查询。 */
const ID_RE = /^\d{14}-[a-z0-9]{7}$/;
export function isSiyuanId(v: unknown): v is string {
	return typeof v === "string" && ID_RE.test(v);
}

export interface Notebook {
	id: string;
	name: string;
	closed?: boolean;
}

let nbCache: { at: number; data: Notebook[] } | null = null;
const NB_TTL = 5 * 60_000;

export async function listNotebooks(): Promise<Notebook[]> {
	if (nbCache && Date.now() - nbCache.at < NB_TTL) return nbCache.data;
	const d = await siyuanPost<{ notebooks: Notebook[] }>("/api/notebook/lsNotebooks", {});
	const list = (d.notebooks ?? []).filter((n) => !n.closed);
	nbCache = { at: Date.now(), data: list };
	return list;
}

/** 列出某笔记本全部文档（SQL 查文档块，含 hpath 与 updated）。
 *  思源 SQL 不带 limit 时默认只回 64 条——必须显式给 limit（此前归档页
 *  每个笔记本最多只显示 64 篇就是这个原因）。 */
export async function listDocs(notebookId: string): Promise<SiyuanDoc[]> {
	if (!isSiyuanId(notebookId)) return [];
	const d = await siyuanPost<Array<{ id: string; hpath: string; updated: string }>>(
		"/api/query/sql",
		{
			stmt:
				"select id, hpath, updated from blocks where box='" +
				notebookId +
				"' and type='d' order by updated desc limit " +
				SQL_DOC_LIMIT
		}
	);
	return (d ?? []).map((r) => ({
		id: r.id,
		hpath: r.hpath,
		updated: r.updated,
		name: r.hpath.split("/").filter(Boolean).pop() ?? r.id
	}));
}

/** 归档视图：目标笔记本按月分组的文档（月 = hpath 首段目录；无目录的放"未分组"） */
export async function loadArchive(notebookName: string): Promise<{
	ok: boolean;
	error?: string;
	months: Array<{ month: string; docs: SiyuanDoc[] }>;
	total: number;
}> {
	try {
		const nbs = await listNotebooks();
		const nb = nbs.find((n) => n.name === notebookName);
		if (!nb) {
			return { ok: false, error: `找不到笔记本「${notebookName}」`, months: [], total: 0 };
		}
		const docs = await listDocs(nb.id);
		const byMonth = new Map<string, SiyuanDoc[]>();
		for (const f of docs) {
			const seg = f.hpath.split("/").filter(Boolean);
			const month = seg.length > 1 ? seg[0] : "未分组";
			const arr = byMonth.get(month) ?? [];
			arr.push(f);
			byMonth.set(month, arr);
		}
		const months = [...byMonth.entries()]
			.map(([month, ds]) => ({ month, docs: ds }))
			.sort((a, b) => (a.month < b.month ? 1 : -1));
		return { ok: true, months, total: docs.length };
	} catch (e) {
		return { ok: false, error: String(e).slice(0, 120), months: [], total: 0 };
	}
}

/** 跨笔记本按文档名（hpath 片段）搜索——link-miss 页面给「Gitea 没有但思源有」的文件指路。
 *  思源 SQL API 不支持参数绑定，这里对输入做单引号转义 + LIKE 通配符处理 + 长度限制，
 *  防注入也防用 % / _ 枚举全部文档名。 */
export async function searchDocsByName(name: string, limit = 8): Promise<SiyuanDoc[]> {
	const clean = name.trim().slice(0, 60);
	if (!clean) return [];
	// 转义顺序：先转义转义符 ~ 本身，再转 % 和 _。写反了会把刚加上的 ~ 再加倍，
	// 文档名里的下划线（04_41 这类）就永远搜不中
	const like = clean.replace(/'/g, "''").replace(/~/g, "~~").replace(/%/g, "~%").replace(/_/g, "~_");
	try {
		const d = await siyuanPost<Array<{ id: string; hpath: string; updated: string; box: string }>>(
			"/api/query/sql",
			{
				stmt:
					"select id, hpath, updated, box from blocks where type='d' and hpath like '%" +
					like +
					"%' escape '~' order by updated desc limit " +
					Math.min(Math.max(limit, 1), 20)
			}
		);
		const nbs = await listNotebooks();
		const nbName = new Map(nbs.map((n) => [n.id, n.name]));
		return (d ?? []).map((r) => {
			const docName = r.hpath.split("/").filter(Boolean).pop() ?? r.id;
			const prefix = nbName.get(r.box);
			return {
				id: r.id,
				hpath: r.hpath,
				updated: r.updated,
				name: prefix ? `[${prefix}] ${docName}` : docName
			};
		});
	} catch {
		return [];
	}
}

// ── 文档树：把扁平 hpath 聚合成目录层级（归档页树形浏览）───────────
export interface SyNode {
	kind: "doc" | "dir";
	name: string;
	/** 文档块 id（目录本身若是同名文档也会带 id） */
	id?: string;
	updated?: string;
	children: SyNode[];
}

/** hpath 列表 → 树。目录在前按名排序，文档按 updated 倒序。 */
export function buildTree(docs: SiyuanDoc[]): SyNode[] {
	const root: SyNode = { kind: "dir", name: "", children: [] };
	const findDir = (n: SyNode, name: string) => n.children.find((c) => c.kind === "dir" && c.name === name);
	for (const d of docs) {
		const segs = d.hpath.split("/").filter(Boolean);
		if (!segs.length) continue;
		let cur = root;
		for (let i = 0; i < segs.length - 1; i++) {
			let next = findDir(cur, segs[i]);
			if (!next) {
				next = { kind: "dir", name: segs[i], children: [] };
				cur.children.push(next);
			}
			cur = next;
		}
		const leaf = segs[segs.length - 1];
		// 思源允许文档与子目录同名：此时文档就"是"这个目录节点
		const sameDir = findDir(cur, leaf);
		if (sameDir) {
			sameDir.id = d.id;
			sameDir.updated = d.updated;
			continue;
		}
		cur.children.push({ kind: "doc", name: leaf, id: d.id, updated: d.updated, children: [] });
	}
	const sortRec = (n: SyNode) => {
		n.children.sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
			if (a.kind === "dir") return a.name.localeCompare(b.name, "zh-CN");
			return (b.updated ?? "").localeCompare(a.updated ?? "");
		});
		n.children.forEach(sortRec);
	};
	sortRec(root);
	return root.children;
}

// ── 单篇文档：正文 + 大纲 + 元信息（门户内阅读）────────────────────
export interface SyHeading {
	id: string; // 块 id（块引用 / 锚点用；无法解析时为空）
	level: number;
	text: string;
}

export interface SyDoc {
	ok: boolean;
	id: string;
	name: string;
	hpath: string;
	box: string;
	boxName: string;
	updated: string;
	chars: number;
	/** Markdown 原文（服务端已预处理成门户内可读/可点的形式） */
	content: string;
	headings: SyHeading[];
	error?: string;
}

const DOC_TTL = 2 * 60_000;
const docCache = new Map<string, { at: number; doc: SyDoc }>();

/**
 * 思源导出 Markdown → 门户内可读：
 *   · ((id "文字")) 块引用        → [文字](sy-ref:id)（客户端解析为块引用跳转）
 *   · siyuan://blocks/id          → sy-ref:id
 *   · {{select …}} 嵌入块          → 保留提示文字，不执行任何查询
 *   · assets/… 图片/附件          → /api/siyuan/asset?path=…（经门户代理：浏览器不能直连带 token 的思源）
 *   · {: … } kramdown 行内属性     → 去掉
 *   · 文档内相对链接 *.md          → sy-doc:<解析后的 id>（客户端在阅读抽屉里切换文档）
 */
export function normalizeSiyuanMarkdown(src: string): string {
	let s = src ?? "";
	// 思源 exportMdContent 会自动包一层 front matter（title/date/lastmod）——剥掉再渲染
	s = s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s+/, "");
	// 嵌入块：绝不执行，只留可读提示
	s = s.replace(/\{\{[\s\S]*?\}\}/g, (m) => {
		const id = m.match(ID_RE);
		return id ? `\n> **[嵌入块]** \`${id[0]}\`\n` : "\n> **[嵌入块]**\n";
	});
	// 块引用（带或别不带别名）
	s = s.replace(/\(\((\d{14}-[a-z0-9]{7})(?:\s+"([^"]*)")?\)\)/g, (_m, id: string, text: string | undefined) => {
		return `[${text || "块引用"}](sy-ref:${id})`;
	});
	// siyuan:// 协议
	s = s.replace(/siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})/g, "sy-ref:$1");
	// 图片 / 附件：走门户代理
	s = s.replace(/\]\((assets\/[^)\s]+)\)/g, (_m, path: string) => `](/api/siyuan/asset?path=${encodeURIComponent(path)})`);
	// 行内属性
	s = s.replace(/\s*\{:[^}\n]*\}/g, "");
	return s;
}

/** 单篇文档：exportMdContent 取正文，SQL 取大纲（type='h' 按文档内顺序） */
export async function loadDoc(id: string): Promise<SyDoc> {
	const bad = (why: string): SyDoc => ({
		ok: false,
		id,
		name: "",
		hpath: "",
		box: "",
		boxName: "",
		updated: "",
		chars: 0,
		content: "",
		headings: [],
		error: why
	});
	if (!isSiyuanId(id)) return bad("bad id");
	const hit = docCache.get(id);
	if (hit && Date.now() - hit.at < DOC_TTL) return hit.doc;
	try {
		const [md, headRows, meta] = await Promise.all([
			siyuanPost<{ hPath: string; content: string }>("/api/export/exportMdContent", { id }),
			// 块 id → 标题文本 的映射（思源 SQL 没有文档内顺序列：块 id 是创建时间，后补的标题 id 更大，
			// 按 id 排会乱序。顺序改为从导出的 Markdown 解析，这里只取 id↔文本对应关系）
			siyuanPost<Array<{ id: string; subtype: string; content: string }>>("/api/query/sql", {
				stmt: `select id, subtype, content from blocks where root_id='${id}' and type='h'`
			}),
			// 所属笔记本只能从 blocks 表取（getBlockAttrs 不返回 box）
			siyuanPost<Array<{ box: string; content: string; updated: string }>>("/api/query/sql", {
				stmt: `select box, content, updated from blocks where id='${id}' and type='d'`
			})
		]);
		const row = meta?.[0];
		let boxName = "";
		try {
			const nbs = await listNotebooks();
			boxName = nbs.find((n) => n.id === row?.box)?.name ?? "";
		} catch {
			/* 笔记本名仅用于展示 */
		}
		const name = row?.content || md.hPath.split("/").filter(Boolean).pop() || id;
		const rawContent: string = md.content ?? "";
		const content = normalizeSiyuanMarkdown(rawContent);
		// 大纲：按 Markdown 中出现的顺序解析 ATX 标题；块 id 通过「同文本」匹配回填
		const idByText = new Map<string, string>();
		for (const h of headRows ?? []) if (h.content && !idByText.has(h.content)) idByText.set(h.content, h.id);
		const headings: SyHeading[] = [];
		let inFence = false;
		for (const line of rawContent.split("\n")) {
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				continue;
			}
			if (inFence) continue;
			const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
			if (!m) continue;
			const text = m[2].replace(/\s*\{:[^}]*\}\s*$/, "").trim();
			headings.push({ id: idByText.get(text) ?? "", level: m[1].length, text });
		}
		const doc: SyDoc = {
			ok: true,
			id,
			name,
			hpath: md.hPath,
			box: row?.box ?? "",
			boxName,
			updated: row?.updated ?? "",
			chars: content.length,
			content,
			headings
		};
		docCache.set(id, { at: Date.now(), doc });
		return doc;
	} catch (e) {
		return bad(String(e).slice(0, 120));
	}
}

// ── 全文检索（思源自带索引；自由文本不进 SQL）──────────────────────
export interface SySearchHit {
	id: string; // 命中块 id
	rootId: string;
	docName: string;
	hpath: string; // 文档所在目录（不含文档名）
	box: string;
	boxName: string;
	type: string; // NodeDocument / NodeHeading / NodeParagraph …
	content: string; // 带 <mark> 高亮的片段（已去标签，仅留文本）
	updated: string;
}

const SEARCH_TTL = 60_000;
const searchCache = new Map<string, { at: number; hits: SySearchHit[] }>();

/** 全文检索：返回按文档去重后的命中（每篇文档取最靠前的一条命中块） */
export async function searchFullText(query: string, limit = 20): Promise<SySearchHit[]> {
	const q = query.trim().slice(0, 40);
	if (q.length < 1) return [];
	const key = q.toLowerCase() + "|" + limit;
	const hit = searchCache.get(key);
	if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.hits;
	try {
		const raw = await siyuanPost<{ blocks: Array<Record<string, unknown>> }>("/api/search/fullTextSearchBlock", {
			query: q,
			method: 0,
			types: {
				document: true,
				heading: true,
				paragraph: true,
				list: true,
				listItem: true,
				codeBlock: true,
				table: true,
				htmlBlock: false,
				mathBlock: false
			},
			page: 1,
			pageSize: Math.min(Math.max(limit, 1), 40)
		});
		const nbs = await listNotebooks();
		const nbName = new Map(nbs.map((n) => [n.id, n.name]));
		// 命中的可能是段落/标题：文档名要用 rootId 再查一次（只对去重后的文档查，数量有限）
		const rootIds = [...new Set((raw.blocks ?? []).map((b) => String(b.rootID ?? "")))].filter(isSiyuanId).slice(0, limit);
		const titleMap = new Map<string, string>();
		if (rootIds.length) {
			const titles = await siyuanPost<Array<{ id: string; content: string }>>("/api/query/sql", {
				// rootIds 已经过 isSiyuanId 白名单校验，拼接入库是安全的
				stmt: `select id, content from blocks where type='d' and id in (${rootIds.map((r) => `'${r}'`).join(",")})`
			}).catch(() => [] as Array<{ id: string; content: string }>);
			for (const t of titles) titleMap.set(t.id, t.content);
		}
		/** 思源返回的 content 是 HTML：去掉 <mark> 转为 «» 高亮，解实体，压空白，再截断 */
		const clean = (s: string): string =>
			s
				.replace(/<mark>/g, "«")
				.replace(/<\/mark>/g, "»")
				.replace(/<[^>]+>/g, "")
				.replace(/&lt;/g, "<")
				.replace(/&gt;/g, ">")
				.replace(/&quot;/g, '"')
				.replace(/&#34;/g, '"')
				.replace(/&amp;/g, "&")
				.replace(/\s+/g, " ")
				.trim();
		const seen = new Set<string>();
		const hits: SySearchHit[] = [];
		for (const b of raw.blocks ?? []) {
			const rootId = String(b.rootID ?? "");
			if (!isSiyuanId(rootId) || seen.has(rootId)) continue;
			seen.add(rootId);
			const box = String(b.box ?? "");
			const path = String(b.hPath ?? "");
			const snippet = clean(String(b.content ?? ""));
			hits.push({
				id: String(b.id ?? ""),
				rootId,
				docName: titleMap.get(rootId) || path.split("/").filter(Boolean).pop() || rootId,
				hpath: path,
				box,
				boxName: nbName.get(box) ?? "",
				type: String(b.type ?? ""),
				content: snippet.length > 140 ? snippet.slice(0, 140) + "…" : snippet,
				updated: String(b.updated ?? "")
			});
		}
		searchCache.set(key, { at: Date.now(), hits });
		return hits;
	} catch {
		return [];
	}
}

// ── 块引用解析：块 id → 所属文档（阅读抽屉里点块引用跳到对应文档）──
const REF_TTL = 10 * 60_000;
const refCache = new Map<string, { at: number; root: string | null }>();

export async function rootOfBlock(blockId: string): Promise<string | null> {
	if (!isSiyuanId(blockId)) return null;
	const hit = refCache.get(blockId);
	if (hit && Date.now() - hit.at < REF_TTL) return hit.root;
	let root: string | null = null;
	try {
		const rows = await siyuanPost<Array<{ root_id: string; type: string }>>("/api/query/sql", {
			stmt: `select root_id, type from blocks where id='${blockId}'`
		});
		const r = rows?.[0];
		root = r ? (r.type === "d" ? blockId : r.root_id) : null;
		if (isSiyuanId(root)) refCache.set(blockId, { at: Date.now(), root });
	} catch {
		/* 解析失败按找不到处理 */
	}
	return root;
}

/** 读取思源 assets 下的资源（图片等），供门户代理；路径白名单限定在 assets/ 下且不得穿越。
 *  任何失败（未启用 / 网络异常 / 超时 / 非 200 / 超限）一律返回 null → 端点回 404，绝不抛 500。 */
export async function readAsset(path: string): Promise<{ data: ArrayBuffer; mime: string } | null> {
	if (!SIYUAN_ENABLED) return null;
	if (!/^assets\/[^\0\r\n\\]+$/.test(path) || path.includes("..") || path.length > 400) return null;
	try {
		const r = await fetch(SIYUAN_HOST + "/" + path.split("/").map(encodeURIComponent).join("/"), {
			headers: { Authorization: "Token " + siyuanToken() },
			signal: AbortSignal.timeout(10000)
		});
		if (!r.ok) return null;
		const data = await r.arrayBuffer();
		if (data.byteLength > 15 * 1024 * 1024) return null;
		return { data, mime: r.headers.get("content-type") || "application/octet-stream" };
	} catch {
		return null;
	}
}
