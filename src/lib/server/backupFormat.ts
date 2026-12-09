// ── 门户备份包格式（.portalbak）─────────────────────────────────
// 魔数行 + JSON 索引行 + 各文件原始字节。零外部依赖；备份/恢复两端点共用。
export const BACKUP_MAGIC = "PORTALBK1";
export const ALLOWED_BACKUP_FILES = new Set(["portal.db", "usage.sqlite", "qwen_plan.json"]);
export const SQLITE_MAGIC = "SQLite format 3";

export interface BackupPart {
	name: string;
	buf: Buffer;
}

/** 组包：MAGIC\n + 索引 JSON\n + 各文件原始字节 */
export function buildBackup(parts: BackupPart[]): Buffer {
	const indexJson = JSON.stringify({
		format: BACKUP_MAGIC,
		created: new Date().toISOString(),
		files: parts.map((p) => ({ name: p.name, size: p.buf.length }))
	});
	const header = Buffer.from(BACKUP_MAGIC + "\n" + indexJson + "\n", "utf-8");
	return Buffer.concat([header, ...parts.map((p) => p.buf)]);
}

export interface ParsedBackup {
	created: string;
	files: Map<string, Buffer>;
}

/** 解析并校验备份包：白名单成员、完整长度、portal.db 必须是 SQLite 文件。失败抛错（消息可直接展示）。 */
export function parseBackup(buf: Buffer): ParsedBackup {
	const magicEnd = buf.indexOf("\n");
	if (magicEnd === -1 || buf.subarray(0, magicEnd).toString("utf-8") !== BACKUP_MAGIC) {
		throw new Error("不是有效的门户备份文件（.portalbak）");
	}
	const idxEnd = buf.indexOf("\n", magicEnd + 1);
	const index = JSON.parse(buf.subarray(magicEnd + 1, idxEnd).toString("utf-8")) as {
		created?: string;
		files?: Array<{ name: string; size: number }>;
	};
	if (!index.files?.length) throw new Error("备份索引为空");
	const files = new Map<string, Buffer>();
	let off = idxEnd + 1;
	for (const f of index.files) {
		if (!ALLOWED_BACKUP_FILES.has(f.name)) throw new Error("备份含不允许的成员：" + f.name);
		const piece = buf.subarray(off, off + f.size);
		if (piece.length !== f.size) throw new Error("备份内容不完整：" + f.name);
		files.set(f.name, Buffer.from(piece));
		off += f.size;
	}
	if (!files.has("portal.db")) throw new Error("备份里没有 portal.db（主库必选）");
	if (files.get("portal.db")!.subarray(0, 15).toString("utf-8") !== SQLITE_MAGIC) {
		throw new Error("portal.db 不是有效的 SQLite 文件");
	}
	return { created: index.created ?? "", files };
}
