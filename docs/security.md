# Security

LaTeX is a programming language. Compiling a stranger's document means running a stranger's program. Read this page before exposing a server to people you do not trust.

## What TexForge does
For every server compile:
- **Shell escape is off** (`-no-shell-escape`, `shell_escape=f`). `\write18` cannot run commands. Operators can allow it with `TEXFORGE_ALLOW_SHELL_ESCAPE=1` (needed by `minted`, `pythontex`).
- **`latexmkrc` is ignored and refused.** latexmk config files can run arbitrary Perl.
- **Paranoid file access** (`openin_any=p`, `openout_any=p`): documents cannot `\input` absolute paths or parent directories, or write outside the job folder.
- **Minimal environment.** TeX processes see only `PATH`, `HOME`, locale and TeX variables, so secrets such as `TEXFORGE_TOKEN` are not exposed.
- **Path validation.** Absolute paths, `..`, NUL bytes and duplicate names are rejected; symlinks are never followed or created.
- **Limits.** Timeout (process group killed), concurrency and queue limits, per-IP rate limit, body/file/project size limits.
- **Isolation of jobs.** Each job has its own random folder, deleted after a short time-to-live.
- **Web hardening.** Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options`, no wildcard CORS, constant-time token comparison.

These measures are covered by tests in `test/server.test.js`.

## What TexForge does not do
TexForge uses **process-level** protection only. It does not put each job in its own container, user namespace or VM. Known consequences:

| Risk | Mitigation you can apply |
|------|--------------------------|
| **LuaLaTeX** documents can run Lua code that reads files the server user can read (including other jobs' folders) | Remove it on public servers: `TEXFORGE_ENGINES=pdflatex,xelatex` |
| A malicious document can burn CPU/RAM or write large files | `mem_limit`, `cpus`, `pids_limit`, size-limited `tmpfs` (all in `docker-compose.yml`) |
| Outbound network from the container | Block egress at the firewall / Docker network level |
| Shared server, mutually distrusting users | Run one container (or gVisor/Firecracker sandbox) per job or per user |

## Recommended setups
| Situation | Setup |
|-----------|-------|
| Only you | Bind to `127.0.0.1`. Default settings are fine |
| Classroom or lab you trust | Token, HTTPS, resource limits, default engines |
| Open to the internet | Token or accounts in front, HTTPS, no `lualatex`, shell-escape off, egress blocked, and ideally per-job sandboxing. Treat the default setup as **not enough** on its own |

## Shell escape
`minted` and similar packages need it. Turning it on lets a document run any command as the server user. Enable only for people you would give a shell to.

## Local compiles
`texforge compile` and the VS Code extension in local mode run on your machine with your permissions and honour `latexmkrc`. Do not compile documents you do not trust on your own computer; use a server with the sandbox settings instead.

## Reporting
See `SECURITY.md`.
