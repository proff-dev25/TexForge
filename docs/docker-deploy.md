# Self-hosting with Docker

## How it is built
- **`texforge`** (this repo's `Dockerfile`): the web server. Small Node image. Stores accounts and projects in `/data`.
- **`texforge-compiler`** (`Dockerfile.compiler`): full TeX Live + fonts. Not a service: the server starts one **throw-away container per compile**, with no network, all capabilities dropped, a read-only root filesystem and only that project's folder mounted. That is why shell-escape, `minted`, LuaLaTeX and `latexmkrc` are safe to allow.

## Setup
```bash
node scripts/setup-env.js          # writes .env with the absolute host path of ./data and the docker group id
docker compose up -d --build
```
Open http://localhost:3000. The first sign-up becomes the administrator.

Why the setup script? The server asks Docker to start compiler containers, and Docker needs the **host** path of the project folder. `.env` carries it (`TEXFORGE_HOST_DATA_DIR`). On Windows (Docker Desktop) paths like `C:\Users\you\texforge\data` are handled.

### Image options
```bash
docker compose build --build-arg WITH_CJK=1 compiler-image    # add CJK fonts (large)
docker compose build --build-arg WITH_MINTED=0 compiler-image  # skip Pygments
```

## What gets stored where
| Path | Content |
|------|---------|
| `data/users.json`, `data/sessions.json` | accounts (hashed passwords) and login tokens |
| `data/projects/<id>/files/` | the project's files |
| `data/projects/<id>/compile/` | build folder (kept so later compiles are fast) |
Back up `data/`.

## The Docker socket
The server mounts `/var/run/docker.sock` so it can start compiler containers. Anyone who can run commands inside the **server** container can control Docker on the host. User documents never run there: they run only inside the compiler containers. Keep the server image up to date, put it behind HTTPS, and read [security.md](security.md). If you cannot accept this, use the single-container variant below.

## Single container, no socket
```bash
docker compose -f docker-compose.simple.yml up -d --build
```
TeX Live and the server share one container. Compiles run with the restricted flags (no shell-escape, no `latexmkrc`, paranoid file access). `minted` will not work there.

## HTTPS with Caddy (example)
```
latex.example.org {
    reverse_proxy texforge:3000
}
```
Set `TEXFORGE_COOKIE_SECURE=1` and `TEXFORGE_TRUST_PROXY=1`. WebSockets (`/ws`) pass through Caddy and nginx (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).

## Sizing
Each compile uses CPU and memory while it runs. `TEXFORGE_MAX_CONCURRENT` (default: CPUs - 1) bounds simultaneous compiles; extra requests wait in a fair queue (one running compile per person at a time). Optionally cap each compile: `TEXFORGE_DOCKER_MEMORY=4g`, `TEXFORGE_DOCKER_CPUS=2`. A rough guide: 1 CPU and 1-2 GB RAM per concurrent compile; more for TikZ, pgfplots or large books.

## Health, logs, updating
- `GET /api/health` -> `{"ok":true}`; the image has a `HEALTHCHECK`.
- Compile events are logged as JSON lines (time, project, user, engine, ok, ms). File contents are never logged.
- Update: `git pull && docker compose up -d --build`.

## Without Docker
Install Node 22+ and TeX Live, run `npm start`. Use `TEXFORGE_COMPILER=local` (default) and read [security.md](security.md) for what that mode does and does not protect.
