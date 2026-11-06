# Troubleshooting

## Docker setup

**`run "node scripts/setup-env.js" first`** - compose needs `.env` with the host path of `./data`. Run it from the repository folder, then `docker compose up -d --build`.

**Compile says "The compiler image texforge-compiler:latest is not available"** - build it: `docker compose build compiler-image`.

**"Could not run Docker" / permission denied on the socket** - the server container needs access to `/var/run/docker.sock`. On Linux `scripts/setup-env.js` stores the socket's group in `.env` (`DOCKER_GID`); re-run it and `docker compose up -d`. On Docker Desktop the socket is available inside the VM automatically.

**Compile fails with "permission denied" writing in /work** - the data folder must be writable by the server container (it runs as root and chowns each project's build folder for the compiler user). If you changed `user:` in compose, make `./data` writable by that user.

**Compile works but fonts are missing** - the compiler image has Noto fonts (`fonts-noto-core`). For CJK rebuild with `--build-arg WITH_CJK=1`.

## Accounts

**"Sign-up is closed"** - `TEXFORGE_SIGNUP=closed`. Set it to `open` temporarily, or ask the administrator.

**Forgot password** - there is no email reset. Stop the server, edit `data/users.json`, delete that user's entry (and their tokens in `sessions.json`), and sign up again. The administrator can also share the projects with the new account first.

**"Please sign in" over and over behind a proxy** - serve over HTTPS and set `TEXFORGE_COOKIE_SECURE=1`; make sure the proxy forwards cookies and the `Host` header unchanged.

## Collaboration

**"Disconnected - reconnecting"** - the WebSocket to `/ws` failed. Behind nginx add `proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`. Your edits are kept and merged when it reconnects.

**Someone's undo removed my text** - the browser editor's undo history includes collaborators' edits (see [collaboration.md](collaboration.md)).

**VS Code: the shared folder is empty** - check `texforge.serverUrl`, run **TexForge: Sign In**, and make sure the project exists for your account.

**VS Code: edits snap back** - you may have view-only access, or the server was unreachable. The status bar item shows the connection.

## LaTeX

**`File 'xxx.sty' not found`** - check the spelling. The Docker compiler has full TeX Live. If a template ships the file, make sure it is in the project next to your `.tex`.

**`Font "..." cannot be found` (XeLaTeX / LuaLaTeX)** - the font is not installed in the compiler image. Use an installed name (`fc-list` inside the image) or add fonts to `Dockerfile.compiler`.

**`Missing character` / `Unicode character ... not set up`** - switch to XeLaTeX or LuaLaTeX and use a font that has the script.

**`Undefined citations` / `Reference ... undefined`** - check the key spelling and `\bibliography`/`\addbibresource`; latexmk runs BibTeX/Biber and extra passes automatically. Fix earlier errors first.

**`minted` errors** - needs shell-escape. In the Docker sandbox it is on automatically. In restricted local mode set `TEXFORGE_ALLOW_SHELL_ESCAPE=1` only for people you trust.

**"Compilation stopped after N seconds"** - raise `TEXFORGE_COMPILE_TIMEOUT_S` (or `0` for none), or look for an infinite loop.

**HTTP 429 / 503** - rate limit or fair-queue limit; wait for your running compile to finish.

## Web UI

**The editor is missing / zip upload does nothing** - the page could not load CodeMirror or JSZip from `public/vendor` or cdnjs. Run `npm run vendor` once with internet access (the Docker images do it at build time).

**The PDF preview is blank** - your browser's built-in PDF viewer is unavailable (some mobile browsers). Use **Open** or **Download PDF**.

## Still stuck?
Open the **Log** tab (or `texforge compile --remote --log`) and include it in an issue.
