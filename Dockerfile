# TexForge: web UI + compile server on a full TeX Live image.
# Build:  docker build -t texforge .
# Run:    docker run --rm -p 3000:3000 texforge
FROM texlive/texlive:latest

ARG WITH_MINTED=1
ARG WITH_CJK=0
ENV DEBIAN_FRONTEND=noninteractive

# Node.js runs the server (no npm packages needed). Noto fonts give XeLaTeX/LuaLaTeX
# real coverage for Bangla, Devanagari, Arabic and more. CJK fonts are large: opt in.
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs ca-certificates fontconfig fonts-noto-core \
 && if [ "$WITH_MINTED" = "1" ]; then apt-get install -y --no-install-recommends python3-pygments; fi \
 && if [ "$WITH_CJK" = "1" ]; then apt-get install -y --no-install-recommends fonts-noto-cjk; fi \
 && fc-cache -f \
 && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 texforge
WORKDIR /app
COPY --chown=texforge:texforge package.json LICENSE README.md ./
COPY --chown=texforge:texforge src ./src
COPY --chown=texforge:texforge public ./public
COPY --chown=texforge:texforge templates ./templates
COPY --chown=texforge:texforge docs ./docs

ENV NODE_ENV=production \
    PORT=3000 \
    TEXFORGE_WORK_DIR=/tmp/texforge-jobs \
    TEXFORGE_HOME=/home/texforge/cache
USER texforge
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server/index.js"]
