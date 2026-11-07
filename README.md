# TexForge

**Free, open-source, collaborative LaTeX.** Write together in real time, compile without artificial limits, and use any template. A web editor, a command-line tool and a VS Code extension share one server and one compiler core. You run it, so the limits are yours.

| | |
|---|---|
| **Accounts and sharing** | Sign up, create projects, invite people by username or share a link (edit or view-only). |
| **Real-time co-editing** | Several people type in the same file at once, in the browser or in VS Code. Colored cursors show who is where. |
| **Compile without the usual restrictions** | Every compile runs in its own throw-away Docker container with no network: `minted`, shell-escape, LuaLaTeX and `latexmkrc` all work. Default time limit is 10 minutes; set it to `0` for none. No file-size or project-size caps by default. |
| **Import anything, export everything** | Upload a `.zip`, folder or loose files (templates, class files, images, PDFs) from the web, the CLI or VS Code. Download sources, the PDF or all build files. Copy any project you can see. [Details](docs/import-export.md) |
| **Overleaf-style workflow** | Auto-compile, stop, clear cache, PDF preview next to the editor (browser and VS Code), error list with hints. [Side-by-side comparison](docs/overleaf-comparison.md) |
| **Web, CLI, VS Code** | Every feature is in all three. Open a shared project as a normal VS Code folder and edit it live. |
| **Clear errors** | Errors link to the exact line, with a plain-English hint. |
| **Zero npm dependencies** | Node.js and Docker are all you need. |

## Quick start (Docker)

```bash
git clone <this repo> texforge && cd texforge
node scripts/setup-env.js          # once: writes .env (host path of ./data, docker group)
docker compose up -d --build       # first build downloads TeX Live (several GB)
```

Open **http://localhost:3000** and create an account. The first account becomes the administrator.

Prefer one container and no Docker socket? `docker compose -f docker-compose.simple.yml up -d --build` (compiles then use restricted safety flags; see [Security](docs/security.md)).

## Quick start (no Docker)

You need Node 22+ and TeX Live (`latexmk`).

```bash
TEXFORGE_AUTH=off npm start        # single-user mode, no sign-in: http://localhost:3000
# or with accounts:
npm start
```

## Use it from the terminal

```bash
alias texforge="node $PWD/src/cli/index.js"

texforge login --server http://localhost:3000 --username alice
texforge projects new "My paper" --template ieee-conference
texforge clone <project-id> paper && cd paper
texforge push                      # upload your edits
texforge compile --remote          # build on the server, writes main.pdf
texforge projects share <id> --role editor     # prints an invite link
texforge compile                   # or compile a plain folder with local TeX Live
```

## Use it from VS Code

Install the extension from [`extension/`](extension/) (see [docs/vscode-extension.md](docs/vscode-extension.md)), run **TexForge: Open Shared Project**, and edit with your collaborators live. Normal folders compile locally with `Ctrl+Alt+B`.

## Documentation

| Guide | |
|-------|-|
| [Getting started](docs/getting-started.md) | The 5-minute tour |
| [Accounts and sharing](docs/accounts-and-sharing.md) | Sign-up, roles, invite links, admin tips |
| [Real-time collaboration](docs/collaboration.md) | How live editing works and its limits |
| [Import and export](docs/import-export.md) | Templates, zips, PDFs, downloads |
| [Compared with Overleaf](docs/overleaf-comparison.md) | Workflow and feature analysis, gaps |
| [Web UI](docs/web-ui.md) | Editing, uploading, templates |
| [CLI](docs/cli.md) | All commands |
| [VS Code extension](docs/vscode-extension.md) | Local folders and shared projects |
| [Self-hosting with Docker](docs/docker-deploy.md) | Run it for yourself, a class or a lab |
| [Templates](docs/templates.md) | Use any template; add your own |
| [Configuration](docs/configuration.md) | Every environment variable |
| [HTTP and WebSocket API](docs/api.md) | Build your own client |
| [Security](docs/security.md) | **Read before exposing a server to the internet** |
| [Troubleshooting](docs/troubleshooting.md) | Common problems |
| [Architecture](docs/architecture.md), [Roadmap](docs/roadmap.md) | How it works, what is next |

## About "no limits"

TexForge adds no artificial limits: no per-user compile quota, no paywalled packages, no file-size cap, no account tiers. The only built-in guards protect the machine that hosts it: a compile time limit (default 10 minutes, `0` = off), fair scheduling so one person cannot hog every compile slot, and an optional memory/CPU cap per compile. Your server's CPU, RAM and disk are the real ceiling. Raise or remove the guards in [Configuration](docs/configuration.md).

## Known limits of this version

- Undo (`Ctrl+Z`) in the browser editor can also undo a collaborator's recent edit; per-user undo is on the [roadmap](docs/roadmap.md).
- No click-PDF-to-source (SyncTeX) yet; the web preview is your browser's built-in PDF viewer.
- No comments, track-changes, project history, Git/GitHub/URL import yet. A PDF can be included in a document but not converted back into LaTeX (neither can Overleaf). See [the comparison](docs/overleaf-comparison.md).
- A server open to strangers needs the Docker sandbox setup and care; read [Security](docs/security.md).

## License

MIT. See [LICENSE](LICENSE). Contributions welcome: [CONTRIBUTING.md](CONTRIBUTING.md).
