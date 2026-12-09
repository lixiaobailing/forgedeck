// ── 错误日志（追加写 data/logs/error.log）───────────────────────
// 服务端错误经 hooks.server.ts handleError 写入；客户端错误经
// POST /api/log-error 汇总到同一文件。容器内位于持久卷 /app/data/logs。
// 轮转：超过 2MB 时改名为 error.log.1（保留一代），避免无限膨胀。
import fs from "node:fs";
import path from "node:path";

const LOG_ROOT = path.resolve("data/logs");
// 文件名为编译期字面量（无外部输入）；resolve 后校验仍在日志根内，杜绝任何穿越
const LOG_FILE = path.resolve(LOG_ROOT, "error.log");
const ROTATE_BYTES = 2 * 1024 * 1024;

function assertInsideRoot(target: string): string {
	if (target !== LOG_ROOT && !target.startsWith(LOG_ROOT + path.sep)) {
		throw new Error("log path outside root");
	}
	return target;
}

export function appendError(source: string, message: string): void {
	try {
		fs.mkdirSync(LOG_ROOT, { recursive: true });
		const file = assertInsideRoot(LOG_FILE);
		// 轮转检查：读一个 stat 很便宜；超限滚动为 error.log.1（保留一代）
		try {
			const st = fs.statSync(file);
			if (st.size > ROTATE_BYTES) {
				fs.renameSync(file, assertInsideRoot(file + ".1"));
			}
		} catch {
			/* 文件尚不存在 → 直接写 */
		}
		const line =
			new Date().toISOString().replace("T", " ").slice(0, 19) +
			" [" +
			source +
			"] " +
			message.replace(/\s+/g, " ").slice(0, 1000) +
			"\n";
		fs.appendFileSync(file, line, "utf-8");
	} catch {
		/* 日志写入失败不影响主流程 */
	}
}

/** 诊断面板用：读错误日志尾部（最近 N 行） */
export function readErrorTail(lines = 50): string {
	try {
		const raw = fs.readFileSync(assertInsideRoot(LOG_FILE), "utf-8");
		const all = raw.split("\n").filter(Boolean);
		return all.slice(-lines).join("\n");
	} catch {
		return "";
	}
}
