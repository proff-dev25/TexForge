# Security

LaTeX is a programming language. Compiling a stranger's document means running a stranger's program. This page explains how TexForge handles that and which setup to choose.

## Two compile modes

### Docker sandbox (`TEXFORGE_COMPILER=docker`, recommended)
Every compile runs in a **new container** from the compiler image:
- no network (`--network none`)
- all Linux capabilities dropped, `no-new-privileges`
- read-only root filesystem, a size-limited `/tmp`
- an unprivileged user, not root
- only **that project's** build folder is mounted: other projects, accounts and the server are not visible
- process-count limit (default 4096), optional memory and CPU limits, time limit (default 10 minutes), container removed afterwards

Inside that sandbox shell-escape, `minted`, `pythontex`, LuaLaTeX scripting and `latexmkrc` are allowed, because the worst a hostile document can do is burn its own CPU and write to its own folder. This is what lets everything work "like Overleaf".

What it does not protect against: a bug in Docker or the kernel that lets code escape a container (rare, but possible; keep your host updated), and resource exhaustion beyond the limits you configure.

### Restricted local mode (`TEXFORGE_COMPILER=local`)
`latexmk` runs inside the server process with protective flags: shell-escape off, `latexmkrc` ignored and refused, paranoid file access (`openin_any=p`, `openout_any=p`), minimal environment (so secrets are not visible to TeX), timeout with process-group kill, path validation. **LuaLaTeX can still read files the server user can read** (including other projects). If the server is open to people you do not trust: use the Docker sandbox, or at least `TEXFORGE_ENGINES=pdflatex,xelatex`.

## The Docker socket
In sandbox mode the server container mounts the Docker socket. That is powerful: anyone who can run code in the **server** container can control Docker on the host. User documents never run in the server container, only in compiler containers. Reduce risk by: keeping the server image updated, using HTTPS, not exposing anything else from that container, and running TexForge on a host dedicated to it. If you cannot accept the socket, use `docker-compose.simple.yml` (restricted mode).

## Accounts and access
- Passwords: scrypt with a random salt; login attempts throttled; response time does not reveal whether a username exists.
- Tokens: random 256-bit values, stored only as SHA-256 hashes; web sessions expire (default 30 days); logout revokes the token.
- Cookie: HTTP-only, `SameSite=Lax` (add `Secure` with `TEXFORGE_COOKIE_SECURE=1` on HTTPS).
- CSRF/CSWSH: cross-site writes are refused (Origin check, JSON-only bodies); WebSocket upgrades from other origins are refused.
- Roles are enforced on the server for every HTTP and WebSocket action. Viewers cannot send edits.
- Share links are random 144-bit tokens; revoke any time. Treat an edit link like a key.
- Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options`.

All of this is covered by tests in `test/server.test.js`.

## Recommended setups
| Situation | Setup |
|-----------|-------|
| Only you | `TEXFORGE_AUTH=off`, bind to `127.0.0.1` |
| Friends, a class or a lab | Docker sandbox, HTTPS, accounts, `TEXFORGE_SIGNUP=closed` after everyone has joined |
| Open to the internet | Docker sandbox on a dedicated host, HTTPS, memory/CPU limits per compile, a sensible `TEXFORGE_COMPILE_TIMEOUT_S`, rate limits, backups, and monitoring. Free compute attracts abuse (crypto-mining in a document is possible): keep limits on |

## Local compiles on your own computer
`texforge compile` and the VS Code extension in local mode run on your machine with your permissions and honour `latexmkrc`. Do not compile documents you do not trust on your own computer; use a server instead.

## Reporting
See `SECURITY.md`.
