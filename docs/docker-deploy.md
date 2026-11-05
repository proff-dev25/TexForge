# Self-hosting with Docker

## One command
```bash
docker compose up -d --build
```
Opens on port 3000. The image is based on `texlive/texlive:latest` (full TeX Live) and adds Node.js and Noto fonts (including Bangla).

### Image options
```bash
docker build --build-arg WITH_CJK=1 -t texforge .      # add Chinese/Japanese/Korean fonts (large)
docker build --build-arg WITH_MINTED=0 -t texforge .   # skip Pygments (needed by minted)
```

## Run it for yourself (laptop or home server)
Bind to localhost so only you can reach it:
```yaml
ports:
  - "127.0.0.1:3000:3000"
```

## Run it for a class, lab or team
1. Put it behind HTTPS (see below).
2. Require a token: `TEXFORGE_TOKEN=a-long-random-string`.
3. Keep the resource limits in `docker-compose.yml` (`mem_limit`, `cpus`, `pids_limit`, 2 GB `tmpfs`).
4. Choose concurrency to match your CPU: `TEXFORGE_MAX_CONCURRENT=2` (more jobs wait in a queue, up to `TEXFORGE_MAX_QUEUE`).
5. Read [security.md](security.md).

## HTTPS with Caddy (example)
```
latex.example.org {
    reverse_proxy texforge:3000
}
```
Add `TEXFORGE_TRUST_PROXY=1` so rate limits use the real client IP. Only enable that when the proxy is trusted and sets `X-Forwarded-For`.

## Add your own templates
```yaml
environment:
  TEXFORGE_TEMPLATES_DIR: /templates
volumes:
  - ./my-templates:/templates:ro
```
See [templates.md](templates.md).

## Health check and logs
- `GET /api/health` returns `{"ok":true}`; the image has a Docker `HEALTHCHECK`.
- Compile events are logged as JSON lines (time, ip, engine, file count, ok, ms). File contents are never logged.

## Updating
```bash
git pull && docker compose up -d --build
```

## Without Docker
Install TeX Live and Node 18+, then `npm start`. Use a dedicated unprivileged user and a process supervisor such as systemd; the Docker hardening flags above have no equivalent unless you configure them yourself.
