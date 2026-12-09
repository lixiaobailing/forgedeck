// ── 归档页数据：思源笔记本（树形浏览 + 最近更新 + 全文检索入口）──────
// ?nb=<笔记本名>  切换笔记本；缺省取 SIYUAN_DEFAULT_NOTEBOOK，未配置则取第一个笔记本。
// 另固定拉取 docs 镜像（SIYUAN_DOCS_NOTEBOOK / SIYUAN_DOCS_ROOT 下，docsSync 管道产出）置顶展示。
import { listNotebooks, listDocs, buildTree, isSiyuanId, SIYUAN_ENABLED } from "#lib/server/siyuan.ts";

const DOCS_NOTEBOOK = process.env.SIYUAN_DOCS_NOTEBOOK?.trim() || "Game";
const DOCS_ROOT = process.env.SIYUAN_DOCS_ROOT?.trim() || "/Project";
const DEFAULT_NOTEBOOK = process.env.SIYUAN_DEFAULT_NOTEBOOK?.trim() || "";

export const load = async ({ url }) => {
	const notebooks = SIYUAN_ENABLED ? await listNotebooks().catch(() => []) : [];
	const nbParam = url.searchParams.get("nb") ?? "";
	const current = nbParam || notebooks.find((n) => n.name === DEFAULT_NOTEBOOK)?.name || notebooks[0]?.name || "";
	const nb = notebooks.find((n) => n.name === current);
	let tree: ReturnType<typeof buildTree> = [];
	let docs: Awaited<ReturnType<typeof listDocs>> = [];
	let error = "";
	if (!SIYUAN_ENABLED) {
		error = "";
	} else if (nb && isSiyuanId(nb.id)) {
		try {
			docs = await listDocs(nb.id);
			tree = buildTree(docs);
		} catch (e) {
			error = String(e).slice(0, 120);
		}
	} else if (!nb && notebooks.length) {
		error = `找不到笔记本「${current}」`;
	}

	// docs 镜像（Game/Project/）固定展示：最近 12 篇 + 总数
	const gameNb = notebooks.find((n) => n.name === DOCS_NOTEBOOK);
	let projectDocs: Awaited<ReturnType<typeof listDocs>> = [];
	let projectTotal = 0;
	if (gameNb && isSiyuanId(gameNb.id)) {
		try {
			const all = await listDocs(gameNb.id);
			const inProject = all.filter((d) => d.hpath === DOCS_ROOT || d.hpath.startsWith(DOCS_ROOT + "/"));
			projectTotal = inProject.length;
			projectDocs = inProject.slice(0, 12);
		} catch {
			/* 镜像区块加载失败静默（Game 笔记本可能还没同步） */
		}
	}

	return {
		features: { siyuan: SIYUAN_ENABLED },
		defaultNotebook: DEFAULT_NOTEBOOK,
		notebooks,
		current,
		currentId: nb?.id ?? "",
		tree,
		docs,
		recent: docs.slice(0, 12),
		total: docs.length,
		error,
		projectDocs,
		projectTotal,
		docsNotebook: DOCS_NOTEBOOK
	};
};
