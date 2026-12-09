# ── ForgeDeck · SvelteKit 5 全栈单容器 ──────────────────────────
# 构建上下文即本目录；产物为 adapter-node 狮立服务器（build/ + node_modules）。
# 数据目录经环境变量注入（PORTAL_DATA_DIR），不再构建期 sed 改写源码。
FROM node:22-alpine AS build
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV HOST=0.0.0.0 \
	PORT=8200 \
	# 日报数据目录：默认容器内 /data/report；不挂载时 Token 模块自动降级（缺文件即静默隐藏）
	PORTAL_DATA_DIR=/data/report
LABEL org.opencontainers.image.title="ForgeDeck" \
	org.opencontainers.image.description="自托管工单驾驶舱：Gitea 单源直连 · Token 成本核算 · 多 AI Agent 协作" \
	org.opencontainers.image.licenses="MIT"
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
# 非 root 运行：/app/data（portal.db / 备份 / 日志）预建并交给 node 用户；
# NAS 命名卷迁移时宿主机侧 chown 一次（见部署说明）
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 8200
# 免鉴权 /api/health（hooks 白名单放行），公开/私有两种模式都可用
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "build"]
