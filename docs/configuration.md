# Configuration

Environment variables read by the server (`src/server/config.js`). In Docker put them under `environment:` in `docker-compose.yml`.

## General
| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` / `TEXFORGE_PORT` | `3000` | Listen port |
| `TEXFORGE_HOST` | `0.0.0.0` | Listen address (`127.0.0.1` for this machine only) |
| `TEXFORGE_DATA_DIR` | `./data` (`/data` in Docker) | Accounts and projects |
| `TEXFORGE_HOST_DATA_DIR` | empty | Docker mode: absolute **host** path of the data dir (set by `scripts/setup-env.js`) |
| `TEXFORGE_TEMPLATES_DIR` | empty | Extra templates directory |
| `TEXFORGE_CORS_ORIGIN` | empty | Allowed browser origin for cross-site clients (CLI and VS Code do not need it) |
| `TEXFORGE_CSP` | `1` | Send a Content-Security-Policy header |

## Accounts
| Variable | Default | Meaning |
|----------|---------|---------|
| `TEXFORGE_AUTH` | `on` | `off` = single user, no sign-in |
| `TEXFORGE_SIGNUP` | `open` | `closed` = no new sign-ups (the very first account is always allowed) |
| `TEXFORGE_SESSION_DAYS` | `30` | Web session lifetime |
| `TEXFORGE_COOKIE_SECURE` | `0` | `1` when served over HTTPS |
| `TEXFORGE_TRUST_PROXY` | `0` | Use `X-Forwarded-For` for client IPs (behind a trusted proxy) |
| `TEXFORGE_LOGIN_ATTEMPTS_PER_MIN` | `10` | Per IP and username (`0` = off) |

## Compiling
| Variable | Default | Meaning |
|----------|---------|---------|
| `TEXFORGE_COMPILER` | `local` (`docker` in the compose setup) | `docker` = one sandbox container per compile; `local` = run latexmk in the server process |
| `TEXFORGE_COMPILER_IMAGE` | `texforge-compiler:latest` | Docker mode: compiler image |
| `TEXFORGE_DOCKER` | `docker` | Docker CLI binary |
| `TEXFORGE_COMPILE_UID` | `10001` | Docker mode, when the server runs as root: user id inside the compiler container |
| `TEXFORGE_ENGINES` | `pdflatex,xelatex,lualatex` | Enabled engines |
| `TEXFORGE_ALLOW_SHELL_ESCAPE` | on in docker mode, off in local mode | Allow `-shell-escape` (minted, pythontex) |
| `TEXFORGE_ALLOW_LATEXMKRC` | on in docker mode, off in local mode | Honour project `latexmkrc` files |
| `TEXFORGE_COMPILE_TIMEOUT_S` | `600` | Stop a compile after this many seconds; `0` = never |
| `TEXFORGE_MAX_CONCURRENT` | CPUs - 1 (min 2) | Compiles running at once |
| `TEXFORGE_MAX_QUEUE_PER_USER` | `5` | Waiting compiles per person |
| `TEXFORGE_DOCKER_MEMORY` | empty | Memory cap per compile, e.g. `4g`; empty = none |
| `TEXFORGE_DOCKER_CPUS` | `0` | CPU cap per compile; `0` = none |
| `TEXFORGE_DOCKER_PIDS` | `4096` | Process cap per compile (fork-bomb guard); `0` = none |
| `TEXFORGE_RATE_LIMIT_PER_MIN` | `0` | Compiles per IP per minute; `0` = off |
| `TEXFORGE_HOME` | temp dir | Local mode: HOME for TeX caches |
| `TEXFORGE_LATEXMK` | `latexmk` | Local mode: path to latexmk |

## Size limits (all `0` = unlimited, which is the default)
| Variable | Meaning |
|----------|---------|
| `TEXFORGE_MAX_BODY_MB` | Largest single HTTP request |
| `TEXFORGE_MAX_FILES` | Files per project |
| `TEXFORGE_MAX_FILE_MB` | Size per file |
| `TEXFORGE_MAX_PROJECT_MB` | Size per upload batch |
