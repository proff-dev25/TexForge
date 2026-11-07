# VS Code extension

Two ways to work:

1. **Local folders**: compile with your own TeX Live (or a TexForge server) and see errors in the Problems panel.
2. **Shared projects**: open a TexForge project as a workspace folder and edit it live with others.

## Install

**From source:** `npm run sync:extension`, open `extension/` in VS Code and press **F5**.

**As a `.vsix`:** `npm run package:extension` (runs `npx @vscode/vsce package`, needs internet once), then `code --install-extension extension/texforge-vscode-0.2.0.vsix`.

Requires VS Code 1.85 or newer.

## Shared projects (multi-user)
1. Set `texforge.serverUrl` (for example `http://localhost:3000`), or let the next step ask you.
2. **TexForge: Sign In** (or **Create Account**). The token is kept in VS Code's secret storage.
3. **TexForge: Open Shared Project**: pick a project, create one (blank or from a template), or join with a share link. It opens as a folder named *"<project> (TexForge)"*.
4. Open `main.tex`. Type. Collaborators' edits appear live; their cursors are shown with their names. The status bar shows how many people are online (click to list them).
5. **TexForge: Compile** (or `Ctrl+Alt+B`) builds on the server. Errors appear in Problems; the PDF opens (see *PDF viewing*). If someone else compiles, you get a notification with **View PDF**.
6. **TexForge: Share Project** invites a person by username or copies an edit/view link.

Everything in the Explorer works: create, rename, delete files and folders; drag in images. Changes made by others appear automatically. Saving a live file is a no-op because edits are already synchronised; there is no "file changed on disk" conflict dialog.

Viewers can read and compile but not change files.

## Local folders
Open a folder with `.tex` files and press `Ctrl+Alt+B`. With `texforge.mode: auto` the extension uses local `latexmk` if installed, otherwise the TexForge server. A folder you opened from disk is never uploaded unless you use server mode.

## Commands
| Command | |
|---|---|
| TexForge: Compile | Build the main file (local folder or shared project) |
| TexForge: View PDF | Open the last PDF |
| TexForge: New Project from Template | Create a local folder from a template |
| TexForge: Clean Build Files | `latexmk -C` (local) |
| TexForge: Show Log / Check TeX Installation | Raw log / tool check |
| TexForge: Sign In / Create Account / Sign Out | Server account |
| TexForge: Open Shared Project | Browse, create or join a shared project |
| TexForge: Share Project | Invite people or copy a link |
| TexForge: Show Collaborators | Who is online and where |
| TexForge: Upload Folder or Zip as Shared Project | Import a local folder or .zip (any template) as a new shared project |
| TexForge: Add Files to Shared Project | Add images, PDFs, .bib/.cls/.sty files or zips |
| TexForge: Download Project, PDF or Build Files | Save sources (.zip), the PDF or build files to disk |
| TexForge: Make a Copy of Shared Project | Your own copy (use any shared project as a template) |
| TexForge: Stop Compile / Clear Server Build Cache | Maintenance |
| TexForge: Set Server Token | Paste a token manually |

## Settings
| Setting | Default | |
|---|---|---|
| `texforge.serverUrl` | empty | Server address |
| `texforge.mode` | `auto` | `auto`, `local`, `server` (local folders) |
| `texforge.mainFile` | empty | Main file for a local folder |
| `texforge.engine` | `auto` | `pdflatex`, `xelatex`, `lualatex` |
| `texforge.compileOnSave` | `false` | Compile when a `.tex` file is saved |
| `texforge.shellEscape` | `false` | `-shell-escape` for local compiles (minted) |
| `texforge.timeoutSeconds` | `120` | Local compile timeout |
| `texforge.latexmkPath` | empty | If `latexmk` is not on PATH |
| `texforge.pdfViewer` | `auto` | `auto`, `vscode-tab`, `external`, `none` |
| `texforge.openPdf` | `first` | `first`, `always`, `never` |

For shared projects the main file and engine are project settings shared with everyone (change them in the web UI).

## PDF viewing
- **Shared projects:** the PDF opens in a built-in preview panel beside the editor (page images rendered on the server; zoom and fit-width buttons). It refreshes after every compile. For full quality, text selection or search, use *Download Project, PDF or Build Files* or set `texforge.pdfViewer` to `external`.
- **Local folders:** VS Code has no built-in PDF viewer. In `auto` mode TexForge uses the *vscode-pdf* extension (`tomoki1207.pdf`) in a side tab if installed, otherwise your system PDF app. Most viewers reload the file when it changes.

## Snippets
`fig`, `tab`, `eq`, `align`, `itemize`, `enum`, `frame`, `sec`, `lst`, `cite`, `ref`.

## Notes
- Shared files use `\n` line endings; a file opened with CRLF is switched to LF.
- Only UTF-8 text files are edited live; images and other binaries are transferred whole.
- VS Code 1.85 or newer is required. The extension talks to the server with built-in Node modules only.
