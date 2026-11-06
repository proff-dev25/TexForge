# TexForge server (web UI, accounts, real-time collaboration).
# LaTeX runs in separate, throw-away "compiler" containers (see Dockerfile.compiler), one per compile,
# so user documents can use shell-escape, minted, LuaLaTeX and custom latexmkrc safely.
FROM docker:cli AS dockercli

FROM node:22-bookworm-slim
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
COPY package.json LICENSE README.md ./
COPY src ./src
COPY public ./public
COPY templates ./templates
COPY docs ./docs
COPY scripts ./scripts
# Local copies of CodeMirror/JSZip so the UI works offline (falls back to the CDN if this step cannot download).
RUN node scripts/vendor-assets.js || true

ENV NODE_ENV=production \
    PORT=3000 \
    TEXFORGE_DATA_DIR=/data \
    TEXFORGE_COMPILER=docker \
    TEXFORGE_COMPILER_IMAGE=texforge-compiler:latest
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server/index.js"]
