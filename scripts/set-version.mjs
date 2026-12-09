#!/usr/bin/env node
// ── 版本单一真源（复审 P1-4 / 方向 G）────────────────────────────
// 用法：
//   node scripts/set-version.mjs 1.2.0        # 写入四处
//   node scripts/set-version.mjs --check      # 只校验一致性（CI 用）
// 覆盖四处：package.json.version / appVersion.ts / docker-compose.pull.yml tag / CHANGELOG 顶部条目
import fs from "node:fs";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (p) => fs.readFileSync(p, "utf8");
const write = (p, s) => fs.writeFileSync(p, s, { encoding: "utf8" });

function currentAppVersion() {
	const m = read("src/lib/appVersion.ts").match(/APP_VERSION = "v([^"]+)"/);
	return m ? m[1] : null;
}
function currentPkgVersion() {
	return JSON.parse(read("package.json")).version;
}

if (process.argv[2] === "--check") {
	const app = currentAppVersion();
	const pkg = currentPkgVersion();
	const pull = read("docker-compose.pull.yml").match(/forgedeck:(v?[\d.]+)/)?.[1];
	const changelogTop = read("src/lib/version.ts").match(/version: "([^"]+)"/)?.[1];
	const bad = [];
	if (app !== pkg) bad.push(`appVersion(${app}) != package.json(${pkg})`);
	if (changelogTop !== app) bad.push(`CHANGELOG 顶部(${changelogTop}) != appVersion(${app})`);
	if (pull && pull.replace(/^v/, "") !== app) bad.push(`compose.pull tag(${pull}) != appVersion(${app})`);
	if (bad.length) {
		console.error("版本不一致：\n  - " + bad.join("\n  - "));
		console.error("修复：node scripts/set-version.mjs " + app);
		process.exit(1);
	}
	console.log("版本一致：" + app);
	process.exit(0);
}

const ver = process.argv[2];
if (!ver || !/^\d+\.\d+\.\d+$/.test(ver)) {
	console.error("用法：node scripts/set-version.mjs <X.Y.Z>   或   --check");
	process.exit(2);
}
const pkg = JSON.parse(read("package.json"));
pkg.version = ver;
write("package.json", JSON.stringify(pkg, null, 2) + "\n");
write("src/lib/appVersion.ts", read("src/lib/appVersion.ts").replace(/APP_VERSION = "v[^"]+"/, `APP_VERSION = "v${ver}"`));
write(
	"docker-compose.pull.yml",
	read("docker-compose.pull.yml").replace(/forgedeck:v[\d.]+/, `forgedeck:v${ver}`)
);
console.log(`已写入 v${ver}（package.json / appVersion / compose tag）`);
console.log("记得在 src/lib/version.ts 的 CHANGELOG 顶部补一条同版本号说明。");
