# Configuration

All settings are environment variables read by the server (`src/server/config.js`).

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` / `TEXFORGE_PORT` | `3000` | Listen port |
| `TEXFORGE_HOST` | `0.0.0.0` | Listen address (`127.0.0.1` for local-only) |
| `TEXFORGE_TOKEN` | empty | If set, every `/api/*` request except `/api/health` needs `Authorization: Bearer <token>` |
| `TEXFORGE_ENGINES` | `pdflatex,xelatex,lualatex` | Enabled engines. Drop `lualatex` on public servers |
| `TEXFORGE_ALLOW_SHELL_ESCAPE` | `0` | `1` lets clients request `-shell-escape` (minted, pythontex). Trusted users only |
| `TEXFORGE_COMPILE_TIMEOUT_S` | `120` | Kill a compile after this many seconds |
| `TEXFORGE_MAX_CONCURRENT` | `2` | Compiles running at once |
| `TEXFORGE_MAX_QUEUE` | `20` | Waiting compiles before the server answers 503 |
| `TEXFORGE_RATE_LIMIT_PER_MIN` | `30` | Compiles per IP per minute (`0` disables) |
| `TEXFORGE_JOB_TTL_MIN` | `15` | Minutes a finished job's PDF/log stay downloadable |
| `TEXFORGE_MAX_BODY_MB` | `60` | Maximum request size |
| `TEXFORGE_MAX_FILES` | `500` | Files per project |
| `TEXFORGE_MAX_FILE_MB` | `20` | Size per file |
| `TEXFORGE_MAX_PROJECT_MB` | `40` | Total project size |
| `TEXFORGE_WORK_DIR` | `<tmp>/texforge-jobs` | Where job folders are created (wiped on start) |
| `TEXFORGE_HOME` | `<tmp>/texforge-home` | `HOME` for TeX (font and Lua caches). Persist it for faster XeLaTeX/LuaLaTeX |
| `TEXFORGE_TEMPLATES_DIR` | empty | Extra templates directory |
| `TEXFORGE_LATEXMK` | `latexmk` | Path to latexmk |
| `TEXFORGE_CORS_ORIGIN` | empty | Allowed browser origin for cross-site clients (CLI and VS Code do not need it) |
| `TEXFORGE_TRUST_PROXY` | `0` | Use `X-Forwarded-For` for client IPs |
| `TEXFORGE_CSP` | `1` | Send a Content-Security-Policy header. Set `0` if you host your own modified UI |

Defaults are for a personal or small-team server. Tune the limits for your hardware.
