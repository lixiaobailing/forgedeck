// ── docs → 思源单向镜像（每日 04:30 + 管理员手动触发）────────────
// 把 SIYUAN_DOCS_MAP 配置的项目仓 docs（全 Markdown）镜像到思源笔记本的根路径下：
//   Gitea 相对路径 foo/bar/xxx.md  ↔  思源 hpath <ROOT>/<目录名>/foo/bar/xxx
// 幂等：本地清单（data/docs-sync-manifest.json）记录 路径→内容指纹→思源 id，
//       只对变更文件删旧建新；Gitea 删了思源也删（镜像语义）。
// 防御：任一源仓 tree 拉取失败 → 整体中止（绝不把"拉不到"当成"全删了"）。
// 内容：剥 front matter；正文头部加镜像标注（权威源在 Gitea）；图片引用（当前为零）
//       替换为占位文字。md 相对链接保留原文（思源内不可点，标注里有原文链接）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { listNotebooks, createSiyuanDoc, removeSiyuanDoc, findSiyuanDocIdByPath } from "#lib/server/siyuan.ts";
import { GITEA_BASE, giteaRepo, roleToken } from "#lib/server/gitea.ts";
import { appendError } from "#lib/server/logger.ts";

/** docs 同步的项目映射：repo → 思源目录名。
 *  来源：环境变量 SIYUAN_DOCS_MAP（JSON，如 {"owner/repo":"DirName",...}）；
 *  未配置时不镜像任何仓库。目录名要与既有思源目录一致，否则会删旧建新。 */
function docsProjectMap(): Array<{ repo: string; name: string }> {
	const raw = process.env.SIYUAN_DOCS_MAP?.trim();
	if (!raw) return [];
	try {
		const obj = JSON.parse(raw) as Record<string, string>;
		return Object.entries(obj)
			.filter(([repo, name]) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && !!name.trim())
			.map(([repo, name]) => ({ repo, name: name.trim() }));
	} catch {
		return [];
	}
}

const NOTEBOOK_NAME = process.env.SIYUAN_DOCS_NOTEBOOK?.trim() || "Game";
const ROOT_PATH = process.env.SIYUAN_DOCS_ROOT?.trim() || "/Project";
const MANIFEST_PATH = path.join(path.dirname("data/portal.db"), "docs-sync-manifest.json");
const RETAIN_MS_DELAY = 30; // 每次思源写操作后的节流（毫秒），保护思源索引

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf-8").digest("hex");

/** removeDoc 报 block not found = 思源里这篇本来就不在（被手动删过 / 清单 id 过期）：
 *  视为「已删成」，继续建新 / 清清单，否则这 4 类文件每轮同步都失败、永远自愈不了 */
function isAlreadyGone(e: unknown): boolean {
	return /not found/i.test(String(e));
}

interface ManifestEntry {
	sha1: string;
	syId: string;
	/** 思源存储路径所需字段：所属笔记本 id */
	box: string;
	/** 源树 blob sha（速6）：对上了就零下载判定「没变」；旧清单缺此字段时回退内容指纹 */
	treeSha?: string;
}
type Manifest = Record<string, ManifestEntry>; // key = `${repo}:${path}`

function loadManifest(): Manifest {
	try {
		return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8")) as Manifest;
	} catch {
		return {};
	}
}
function saveManifest(m: Manifest): void {
	const tmp = MANIFEST_PATH + ".tmp";
	fs.writeFileSync(tmp, JSON.stringify(m, null, 1), "utf-8");
	fs.renameSync(tmp, MANIFEST_PATH);
}

interface SourceFile {
	repo: string;
	projectName: string;
	path: string; // 仓内相对路径
	branch: string; // 缺3：默认分支（原文链接要用，不再写死 main）
	sha: string; // 源树 blob sha（速6）
}

/** 拉取所有映射仓的 .md 清单；任一仓失败抛错（调用方中止，防误删） */
async function listSourceFiles(token?: string): Promise<SourceFile[]> {
	const out: SourceFile[] = [];
	const projectMap = docsProjectMap();
	for (const { repo, name } of projectMap) {
		const branch = await (async () => {
			try {
				const r = await giteaRepo<{ default_branch?: string }>(repo, "", token, { timeout: 5000 });
				return r.default_branch || "main";
			} catch {
				throw new Error(`源仓不可达：${repo}（中止本次同步，避免误删思源镜像）`);
			}
		})();
		const tree = await giteaRepo<{ tree?: Array<{ path: string; type: string; sha?: string }>; truncated?: boolean }>(
			repo,
			`/git/trees/${branch}?recursive=true`,
			token,
			{ timeout: 8000 }
		);
		if (tree.truncated) throw new Error(`源仓文件树被截断（${repo}），中止同步`);
		for (const t of tree.tree ?? []) {
			if (t.type !== "blob") continue;
			if (!t.path.toLowerCase().endsWith(".md")) continue;
			out.push({ repo, projectName: name, path: t.path, branch, sha: String(t.sha ?? "") });
		}
	}
	return out;
}

async function fetchRawMd(repo: string, filePath: string, token?: string): Promise<string> {
	const enc = filePath.split("/").map(encodeURIComponent).join("/");
	const r = await fetch(`${GITEA_BASE}/api/v1/repos/${repo}/raw/${enc}`, {
		headers: token ? { Authorization: "token " + token } : {},
		signal: AbortSignal.timeout(8000)
	});
	if (!r.ok) throw new Error(`raw ${repo}/${filePath}: HTTP ${r.status}`);
	return r.text();
}

/** 剥 YAML front matter */
function stripFrontMatter(src: string): string {
	return src.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s+/, "");
}

/** 图片引用（当前仓库为零图片，防御性处理：替换为占位提示） */
function placeholderImages(src: string, giteaUrl: string): string {
	return src.replace(/!\[([^\]]*)\]\((?!https?:)([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, p: string) => {
		return `> 🖼 图片：${alt || p}（[见 Gitea 原文](${giteaUrl})）`;
	});
}

function prepareContent(repo: string, filePath: string, raw: string, branch: string): string {
	const enc = filePath.split("/").map(encodeURIComponent).join("/");
	const giteaUrl = `${GITEA_BASE}/${repo}/src/branch/${branch}/${enc}`;
	let body = placeholderImages(stripFrontMatter(raw), giteaUrl);
	const banner =
		`> 📄 镜像自 Gitea：\`${repo}/${filePath}\` · [原文 ↗](${giteaUrl}) · 更新 ${new Date().toISOString().slice(0, 10)}\n\n`;
	return banner + body;
}

export interface DocsSyncResult {
	ok: boolean;
	created: number;
	updated: number;
	removed: number;
	skipped: number;
	total: number;
	failed: Array<{ path: string; error: string }>;
	durationMs: number;
	error?: string;
}

async function runSync(): Promise<DocsSyncResult> {
	const t0 = Date.now();
	const res: DocsSyncResult = { ok: false, created: 0, updated: 0, removed: 0, skipped: 0, total: 0, failed: [], durationMs: 0 };
	const token = roleToken("制作人") ?? "";

	// 目标笔记本（按名找，未关闭）
	const nbs = await listNotebooks();
	const nb = nbs.find((n) => n.name === NOTEBOOK_NAME && !n.closed);
	if (!nb) throw new Error(`思源里找不到笔记本「${NOTEBOOK_NAME}」`);
	const box = nb.id;

	// 1) 源清单（任一仓失败 → 中止）
	const sources = await listSourceFiles(token);
	res.total = sources.length;
	const manifest = loadManifest();
	const keepKeys = new Set<string>();

	for (const src of sources) {
		const key = `${src.repo}:${src.path}`;
		keepKeys.add(key);
		if (res.failed.length >= 20) {
			res.skipped += 1;
			continue; // 失败过多时停止逐文件重试，快速结束
		}
		try {
			const prev = manifest[key];
			// 速6：源树 blob sha 对上 = 内容一定没变，零下载直接跳过
			if (prev && prev.treeSha && src.sha && prev.treeSha === src.sha) {
				res.skipped += 1;
				continue;
			}
			const raw = await fetchRawMd(src.repo, src.path, token);
			const digest = sha256(raw);
			if (prev && prev.sha1 === digest) {
				// 内容没变（旧清单还没有 treeSha）：补记源树指纹，下轮起零下载
				res.skipped += 1;
				manifest[key] = { ...prev, treeSha: src.sha };
				continue;
			}
			const base = src.path.replace(/\.md$/i, "");
			const hpath = `${ROOT_PATH}/${src.projectName}/${base}`;
			const md = prepareContent(src.repo, src.path, raw, src.branch);
			// 已有思源 id（manifest 或思源里已存在同路径）：先删再建（镜像无块引用，安全）
			const oldId = prev?.syId ?? (await findSiyuanDocIdByPath(box, hpath));
			if (oldId) {
				try {
					await removeSiyuanDoc(box, oldId);
				} catch (e) {
					if (!isAlreadyGone(e)) throw e;
				}
			}
			await sleep(RETAIN_MS_DELAY);
			const newId = await createSiyuanDoc(box, hpath, md);
			await sleep(RETAIN_MS_DELAY);
			manifest[key] = { sha1: digest, syId: newId, box, treeSha: src.sha };
			if (oldId) res.updated += 1;
			else res.created += 1;
		} catch (e) {
			res.failed.push({ path: `${src.repo}/${src.path}`, error: String(e).slice(0, 120) });
		}
	}

	// 2) 删除镜像（manifest 有、源清单没有）
	for (const [key, entry] of Object.entries(manifest)) {
		if (keepKeys.has(key)) continue;
		try {
			try {
				await removeSiyuanDoc(entry.box, entry.syId);
			} catch (e) {
				if (!isAlreadyGone(e)) throw e;
			}
			await sleep(RETAIN_MS_DELAY);
			delete manifest[key];
			res.removed += 1;
		} catch (e) {
			res.failed.push({ path: key, error: "删除失败：" + String(e).slice(0, 100) });
		}
	}

	saveManifest(manifest);
	res.durationMs = Date.now() - t0;
	res.ok = res.failed.length === 0;
	return res;
}

let syncing = false;
let lastPromise: Promise<DocsSyncResult> | null = null;

/** 手动触发（管理员按钮）。并发去重：同刻多次点击复用同一次运行 */
export function triggerDocsSync(): Promise<DocsSyncResult> {
	if (syncing && lastPromise) return lastPromise;
	syncing = true;
	lastPromise = runSync()
		.catch((e): DocsSyncResult => {
			appendError("docs-sync", String(e).slice(0, 200));
			return { ok: false, created: 0, updated: 0, removed: 0, skipped: 0, total: 0, failed: [], durationMs: 0, error: String(e).slice(0, 160) };
		})
		.finally(() => {
			syncing = false;
			lastPromise = null;
		});
	return lastPromise;
}

let timer: ReturnType<typeof setInterval> | undefined;
let lastRunDay = "";

/** 每日 04:30 后首检触发（与 04:10 自动备份错开）；启动补跑幂等（无变更即快速跳过） */
export function initDocsSync(): void {
	if (timer) return;
	timer = setInterval(() => {
		const now = new Date();
		const hhmm = now.getHours() * 100 + now.getMinutes();
		if (hhmm < 430) return;
		const today = now.toDateString();
		if (lastRunDay === today) return;
		lastRunDay = today;
		void triggerDocsSync().then((r) => {
			if (!r.ok) appendError("docs-sync", `每日同步有失败项：created=${r.created} failed=${r.failed.length}`);
		});
	}, 60_000);
	void triggerDocsSync().then((r) => {
		lastRunDay = new Date().toDateString();
		if (!r.ok) appendError("docs-sync", "启动同步失败：" + (r.error ?? `${r.failed.length} 个失败项`));
	});
}
