# VS Code extension

## Install

### From source (development)
1. `npm run sync:extension` (copies the shared core and templates into `extension/`).
2. Open the `extension/` folder in VS Code and press **F5**. A new window opens with the extension loaded.

### As a `.vsix` file
```bash
npm run package:extension      # runs sync, then: npx @vscode/vsce package
code --install-extension extension/texforge-vscode-0.1.0.vsix
```
(`vsce` is downloaded by `npx`, so this step needs internet access once.)

## Use
1. Open a folder that contains your `.tex` file.
2. Run **TexForge: Compile** from the Command Palette, click the status-bar item, or press `Ctrl+Alt+B` (`Cmd+Alt+B` on macOS).
3. Errors and warnings appear in the **Problems** panel at the right line, with hints.
4. The PDF opens after the first compile of a session (see `texforge.openPdf`).

## Local or server mode
| Mode | Needs | Good for |
|------|-------|----------|
| `local` | TeX Live / MiKTeX with `latexmk` | Offline work, your own machine |
| `server` | A TexForge server URL | No TeX install, shared full TeX Live |
| `auto` (default) | Either of the above | Uses local if `latexmk` exists, otherwise the server |

For server mode set `texforge.serverUrl` (for example `http://localhost:3000`). If the server requires a token run **TexForge: Set Server Token** (stored in VS Code's secret storage, not in settings).

## Commands
| Command | |
|---------|-|
| TexForge: Compile | Build the main file |
| TexForge: View PDF | Open the last PDF |
| TexForge: New Project from Template | Pick a template and a folder |
| TexForge: Clean Build Files | `latexmk -C` |
| TexForge: Show Log | Raw LaTeX log |
| TexForge: Check TeX Installation | Runs the same checks as `texforge doctor` |
| TexForge: Set Server Token | Save the server token |

## Settings
| Setting | Default | |
|---------|---------|-|
| `texforge.mode` | `auto` | `auto`, `local`, `server` |
| `texforge.serverUrl` | empty | Server address |
| `texforge.mainFile` | empty | Main file relative to the workspace folder; empty = auto-detect |
| `texforge.engine` | `auto` | Or `pdflatex` / `xelatex` / `lualatex` |
| `texforge.compileOnSave` | `false` | Compile when a `.tex` file is saved |
| `texforge.shellEscape` | `false` | Pass `-shell-escape` (minted). Trusted projects only |
| `texforge.timeoutSeconds` | `120` | Local timeout |
| `texforge.latexmkPath` | empty | If `latexmk` is not on PATH |
| `texforge.pdfViewer` | `auto` | `auto`, `vscode-tab`, `external`, `none` |
| `texforge.openPdf` | `first` | `first`, `always`, `never` |

## PDF viewing
VS Code has no built-in PDF viewer. In `auto` mode TexForge uses the **vscode-pdf** extension (`tomoki1207.pdf`) in a side tab if it is installed, otherwise your operating system's PDF app. Most viewers reload the file when it changes, so after the first open you only need to compile again.

## Snippets
`fig`, `tab`, `eq`, `align`, `itemize`, `enum`, `frame`, `sec`, `lst`, `cite`, `ref`.

## Tips
- Put `% !TEX program = xelatex` on the first line to pick the engine per file.
- Multi-file projects: set `texforge.mainFile` to your root document.
- The extension works alongside other LaTeX extensions; if both are installed, use only one compile shortcut.
