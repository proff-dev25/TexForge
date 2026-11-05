# Getting started

Pick the path that matches you.

| I want to... | Do this |
|--------------|---------|
| Try it in a browser | [Run the server](#1-run-the-server) and open http://localhost:3000 |
| Write in VS Code | Run the server (or install TeX Live), then [install the extension](vscode-extension.md) |
| Compile from a terminal or CI | Use the [CLI](cli.md) |
| Host it for others | [Self-host with Docker](docker-deploy.md) |

## 1. Run the server

**Docker (recommended, includes full TeX Live):**
```bash
docker compose up -d --build
```
Open http://localhost:3000.

**Without Docker** (needs Node 18+ and TeX Live):
```bash
npm start
```

## 2. Your first document

1. The editor opens with a starter article. Press **Compile** (or `Ctrl/Cmd + Enter`).
2. The PDF appears on the right. Errors appear in the **Problems** tab; click one to jump to the line.
3. Click **Templates** to start from a thesis, IEEE paper, slides, resume or multilingual document.

## 3. Bring your own template

Click **Upload** and choose a `.zip`, a folder or files. TexForge detects the main `.tex` file and the engine automatically. Missing a package? On the Docker image almost every CTAN package is already installed; if a template ships its own `.cls`/`.sty` files, they work because they sit next to your `.tex`.

See [templates.md](templates.md).

## 4. Keep your work

The web UI autosaves in your browser (IndexedDB). Use **Download .zip** to export the whole project. Nothing is stored on the server after a job expires (default 15 minutes).
