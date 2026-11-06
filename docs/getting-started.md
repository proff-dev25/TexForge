# Getting started

## 1. Start the server

**Docker (recommended):**
```bash
node scripts/setup-env.js
docker compose up -d --build
```
Open http://localhost:3000.

**Without Docker** (needs Node 22+ and TeX Live):
```bash
TEXFORGE_AUTH=off npm start     # just you, no sign-in
npm start                       # accounts and sharing
```
Data (accounts, projects) is stored in `./data` (`/data` in Docker). Back that folder up.

## 2. Create your account
Open the page, choose **Create account**. The first account is the administrator. In single-user mode (`TEXFORGE_AUTH=off`) you are signed in automatically as `local`.

## 3. Your first project
**New project** -> blank, a template (article, IEEE paper, thesis, slides, resume, multilingual), or **Upload .zip** to import a project or a journal template. Press **Compile** (`Ctrl/Cmd + Enter`). The PDF appears on the right; errors appear under **Problems**.

## 4. Work together
Click **Share**. Add a person by username, or create a link and send it. They sign in, open the link, and join. Everyone sees the same files; typing is merged live and each person's cursor is shown. Anyone can compile; everyone sees the new PDF. See [accounts-and-sharing.md](accounts-and-sharing.md) and [collaboration.md](collaboration.md).

## 5. Your editor of choice
- **VS Code:** [vscode-extension.md](vscode-extension.md). Open the shared project as a folder and edit live.
- **Terminal / any editor:** `texforge clone`, edit with anything, `texforge push`, `texforge compile --remote`. See [cli.md](cli.md).

## 6. Keep your work
Projects live on the server. **Download .zip** (web) or `texforge clone` (CLI) gives you a full copy any time.
