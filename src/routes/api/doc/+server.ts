// ── GET /api/doc ── 读取 Gitea 仓库文档原文（门户内 Markdown 阅读用）──
// ?repo=owner/name&path=仓库内相对路径。结果内存缓存 5 分钟。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { GITEA_BASE, giteaRepo, roleToken, FALLBACK_REPOS } from "#lib/server/gitea.ts";
import { searchDocsByName } from "#lib/server/siyuan.ts";
import { isAllowedRepo } from "#lib/server/issueOps.ts";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_PATH = 300;
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; body: DocBody }>();

interface DocBody {
	ok: boolean;
	isMd: boolean;
	name: string;
	text?: string;
	giteaUrl: string;
	repo?: string; // 实际命中仓（回退后可能与请求仓不同）
	error?: string;
	/** 本仓与全部回退仓都没有这个文件（多为游戏工程内本地文档） */
	notFound?: boolean;
	/** 思源同名/相关文档候选（notFound 时回查），exact = 文档名与目标文件名完全一致 */
	syHits?: Array<{ id: string; name: string; exact: boolean }>;
}

/** 防路径穿越并归一化（与 resolve-link 同规则） */
function safePath(raw: string): string | null {
	let p = raw.split("#")[0].trim();
	if (!p || p.length > MAX_PATH) return null;
	if (p.includes("\\") || /[\0\r\n]/.test(p)) return null;
	if (p.startsWith("/")) return null;
	p = p.replace(/^(?:\.\.\/|\.\/)+/, "");
	if (!p || p.includes("..") || p.startsWith("/")) return null;
	return p;
}

function encPath(p: string): string {
	return p.split("/").map((s) => encodeURIComponent(s)).join("/");
}

async function defaultBranchOf(repo: string, token?: string): Promise<string> {
	try {
		const r = await giteaRepo<{ default_branch?: string }>(repo, "", token, { timeout: 5000 });
		return r.default_branch || "main";
	} catch {
		return "main";
	}
}

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const url = event.url;
	const repo = url.searchParams.get("repo") ?? "";
	const rawPath = url.searchParams.get("path") ?? "";
	if (!REPO_RE.test(repo)) return Response.json({ ok: false, error: "bad repo" }, { status: 400 });
	// 复审 T1：?repo= 白名单（FALLBACK_REPOS 内部回退链不受影响）
	if (!isAllowedRepo(repo)) return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });
	const path = safePath(rawPath);
	if (!path) return Response.json({ ok: false, error: "bad path" }, { status: 400 });

	const name = path.split("/").pop() ?? path;
	const isMd = /\.md$/i.test(name);
	const cacheKey = repo + "|" + path.toLowerCase();
	const hit = cache.get(cacheKey);
	if (hit && Date.now() - hit.at < TTL_MS) return Response.json(hit.body);

	const token = roleToken("制作人");
	const branch = await defaultBranchOf(repo, token);
	const giteaUrl = `${GITEA_BASE}/${repo}/src/branch/${branch}/${encPath(path)}`;
	let body: DocBody;
	if (!isMd) {
		body = { ok: true, isMd: false, name, giteaUrl, repo };
	} else {
		try {
			const content = await giteaRepo<{ content?: string; encoding?: string }>(
				repo,
				"/contents/" + encPath(path),
				token,
				{ timeout: 6000 }
			);
			const text =
				content.encoding === "base64" && content.content
					? Buffer.from(content.content, "base64").toString("utf-8")
					: (content.content ?? "");
			body = { ok: true, isMd: true, name, text: text.slice(0, 200_000), giteaUrl, repo };
		} catch {
			// 本仓没有 → 回退规则仓（与 resolve-link 同款回退链）；都没有 → 思源同名回查兜底
			const syHits: Array<{ id: string; name: string; exact: boolean }> = [];
			try {
				const base = name.replace(/\.md$/i, "");
				for (const h of await searchDocsByName(base, 5)) {
					const docName = h.hpath.split("/").filter(Boolean).pop() ?? "";
					syHits.push({ id: h.id, name: h.name, exact: docName === base });
				}
			} catch {
				/* 思源不可达时跳过候选 */
			}
			body = { ok: false, isMd: true, name, giteaUrl, repo, error: "not found", notFound: true, syHits };
			for (const fb of FALLBACK_REPOS.filter((r) => r !== repo)) {
				try {
					const fbBranch = await defaultBranchOf(fb, token);
					const content = await giteaRepo<{ content?: string; encoding?: string }>(
						fb,
						"/contents/" + encPath(path),
						token,
						{ timeout: 6000 }
					);
					const text =
						content.encoding === "base64" && content.content
							? Buffer.from(content.content, "base64").toString("utf-8")
							: (content.content ?? "");
					body = {
						ok: true,
						isMd: true,
						name,
						text: text.slice(0, 200_000),
						giteaUrl: `${GITEA_BASE}/${fb}/src/branch/${fbBranch}/${encPath(path)}`,
						repo: fb
					};
					break;
				} catch {
					/* 下一个回退仓 */
				}
			}
		}
	}
	cache.set(cacheKey, { at: Date.now(), body });
	return Response.json(body);
};
