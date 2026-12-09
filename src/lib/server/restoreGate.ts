// ── 恢复闸门（清单 安9）───────────────────────────────────────
// 恢复流程会关闭数据库单例、清 WAL、再覆盖 portal.db。这期间若还有写请求进来，
// 它们会在半途重新打开旧库连接，覆盖完之后就往一个已被替换的文件里写。
// 所以恢复进行中，除恢复接口自身外的 API 写请求一律 503。
// 进程内布尔量即可：恢复只发生在同一个 Node 进程里。
let active = false;

export function setRestoreGate(on: boolean): void {
	active = on;
}

export function restoreGateActive(): boolean {
	return active;
}
