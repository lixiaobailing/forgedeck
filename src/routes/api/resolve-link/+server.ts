// ── /api/resolve-link ── 工单正文相对链接解析 ────────────────────
// 工单里写的相对路径（如 rules/xxx.md）不一定在工单所在仓库：
// ① 先查工单所在仓库；② 回退查 FALLBACK_REPOS（规则仓，环境变量配置）。
// 找到 → 302 到 Gitea 文件页（src/branch/{默认分支}/…）；
// 没找到 → 302 到 /link-miss 说明页（这类路径多半是游戏工程目录内的本地文档）。
// 结果缓存 10 分钟（负缓存 5 分钟），避免每次点击都打 Gitea。
import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

import { GITEA_BASE, GITEA_ORG, FALLBACK_REPOS, giteaRepo, roleToken } from "#lib/server/gitea.ts";
import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { isAllowedRepo } from "#lib/server/issueOps.ts";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_PATH = 300;

interface ResolveCache {
	at: number;
	found: string | null; // 命中的仓库 full_name；null = 全部未命中
}
const POS_TTL = 10 * 60_000;
const NEG_TTL = 5 * 60_000;
const cache = new Map<string, ResolveCache>();

/** 防路径穿越并归一化：拒绝反斜杠/绝对路径/控制字符；剥掉开头的 ../ 与 ./（工单
 *  里的相对路径以仓库根为基准，`../rules/x.md` 实际指 `rules/x.md`），剥完后再校验一次 */
function safePath(raw: string): string | null {
	let p = raw.split("#")[0].trim();
	if (!p || p.length > MAX_PATH) return null;
	if (p.includes("\\") || /[\0\r\n]/.test(p)) return null;
	if (p.startsWith("/")) return null;
	p = p.replace(/^(?:\.\.\/|\.\.\\|\.\/)+/, "");
	if (!p || p.includes("..") || p.startsWith("/")) return null;
	return p;
}

function encPath(p: string): string {
	return p.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

async function repoHasFile(repo: string, path: string, token?: string): Promise<boolean> {
	try {
		const r = await giteaRepo<unknown>(repo, "/contents/" + encPath(path), token, { timeout: 5000 });
		return r !== null && r !== undefined;
	} catch {
		return false;
	}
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
	// 登录用户点击（Cookie 会话）或机器凭据均可
	if (!event.locals.user && !requireIfPrivate(event)) {
		return new Response("unauthorized", { status: 401 });
	}
	const { url } = event;
	const repo = url.searchParams.get("repo") ?? "";
	const rawPath = url.searchParams.get("path") ?? "";
	if (!REPO_RE.test(repo)) return new Response("bad repo", { status: 400 });
	// 复审 T1：?repo= 白名单（防 302 目标探测非项目仓的文件存在性）
	if (!isAllowedRepo(repo)) return new Response("bad repo", { status: 400 });
	const path = safePath(rawPath);
	if (!path) return new Response("bad path", { status: 400 });

	const token = roleToken("制作人");
	const cacheKey = repo + "|" + path;
	const hit = cache.get(cacheKey);
	if (hit) {
		const ttl = hit.found ? POS_TTL : NEG_TTL;
		if (Date.now() - hit.at < ttl) {
			if (hit.found) {
				const br = await defaultBranchOf(hit.found, token);
				// Kit 3：外部跳转要显式放行，且只允许 Gitea 源
				redirect(302, `${GITEA_BASE}/${hit.found}/src/branch/${br}/${encPath(path)}`, { external: [GITEA_BASE] });
			}
			redirect(302, `/link-miss?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`);
		}
	}

	const candidates = [repo, ...FALLBACK_REPOS.filter((r) => r !== repo)];
	let found: string | null = null;
	for (const cand of candidates) {
		if (await repoHasFile(cand, path, token)) {
			found = cand;
			break;
		}
	}
	cache.set(cacheKey, { at: Date.now(), found });

	if (found) {
		const br = await defaultBranchOf(found, token);
		redirect(302, `${GITEA_BASE}/${found}/src/branch/${br}/${encPath(path)}`, { external: [GITEA_BASE] });
	}
	redirect(302, `/link-miss?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`);
};
