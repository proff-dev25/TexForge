# TexForge

**Free, open-source LaTeX for everyone.** A web editor, a command-line tool and a VS Code extension that all share one compiler core. No account, no compile-time quota, no paywalled packages: you run it, so the limits are yours.

- **Web UI**: edit, upload any template (`.zip`, folder or files), compile, preview the PDF, click an error to jump to the line.
- **CLI**: `texforge compile` locally or against a server, `texforge new` from a template.
- **VS Code extension**: compile on save, errors in the Problems panel, templates, snippets.
- **Full TeX Live** in the Docker image: pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, and the whole package tree, so templates "just work".
- **Zero runtime dependencies**: Node.js only. Nothing to `npm install`.

> Every feature exists in the web UI, the CLI and the extension. That is the project's **parity rule**.

## Quick start (Docker, recommended)

```bash
git clone <this repo> texforge && cd texforge
docker compose up -d --build
# open http://localhost:3000
```

The first build downloads TeX Live (several GB). After that it starts in seconds.

## Quick start (no Docker)

You need Node 18+ and TeX Live (`latexmk`, `pdflatex`).

```bash
npm start                       # web UI at http://localhost:3000
node src/cli/index.js doctor    # check your TeX install
```

## Use the CLI

```bash
node src/cli/index.js templates                 # list templates
node src/cli/index.js new article-basic paper   # create ./paper from a template
node src/cli/index.js compile paper             # compile locally -> paper/main.pdf
node src/cli/index.js compile paper --server http://localhost:3000   # compile on a server
```

Install it as `texforge` anywhere with `npm install -g .` (from this folder) or `npm link`.

## Use VS Code

Install the extension from `extension/` (see [docs/vscode-extension.md](docs/vscode-extension.md)), open a folder with a `.tex` file, press `Ctrl+Alt+B`.

## Documentation

| Guide | |
|-------|-|
| [Getting started](docs/getting-started.md) | The 5-minute tour |
| [Web UI](docs/web-ui.md) | Editing, uploading templates, downloading |
| [CLI](docs/cli.md) | All commands and options |
| [VS Code extension](docs/vscode-extension.md) | Install, settings, local vs. server mode |
| [Self-hosting with Docker](docs/docker-deploy.md) | Run it for yourself, a class or a lab |
| [Templates](docs/templates.md) | Use any template; add your own |
| [Configuration](docs/configuration.md) | Every environment variable |
| [HTTP API](docs/api.md) | For building your own client |
| [Security](docs/security.md) | **Read before exposing a server to the internet** |
| [Troubleshooting](docs/troubleshooting.md) | Common problems |
| [Architecture](docs/architecture.md), [Roadmap](docs/roadmap.md) | How it works, what is next |

## What TexForge is not (yet)

- No real-time multi-user editing, comments or track-changes.
- No click-PDF-to-jump-to-source (SyncTeX) yet. The PDF is shown with your browser's built-in viewer.
- A public server needs stronger isolation than this project ships. See [docs/security.md](docs/security.md).

## License

MIT. See [LICENSE](LICENSE). Contributions welcome: [CONTRIBUTING.md](CONTRIBUTING.md).
