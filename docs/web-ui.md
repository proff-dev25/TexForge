# Web UI

Open the server's address (default http://localhost:3000).

## Layout
- **Left:** project files. Hover a file for *rename* / *delete*. `+` creates a file; use `chapters/intro.tex` to create folders.
- **Middle:** the editor (CodeMirror with LaTeX highlighting).
- **Right:** **PDF**, **Problems** and **Log** tabs.

## Top bar
| Control | What it does |
|---------|--------------|
| Project name | Used for the downloaded `.zip` name |
| Templates | Start from a built-in or server-provided template |
| Upload | Add files, a folder, or a `.zip` project/template |
| Download .zip | Export the whole project |
| Engine | Auto, pdfLaTeX, XeLaTeX or LuaLaTeX |
| Main file | The file to compile. Auto-detect picks the file with `\documentclass` |
| shell-escape | Visible only if the server operator enabled it (needed by `minted`) |
| Compile | `Ctrl/Cmd + Enter` |

## Uploading
- Drag and drop files, folders or a `.zip` anywhere on the page.
- A zip with a single top-level folder is unwrapped automatically.
- You can replace the project or add the files to it.
- `latexmkrc` files are refused (they can run code).

## Engines
**Auto** reads a magic comment (`% !TEX program = xelatex`), then looks at your packages: `fontspec`, `unicode-math`, `polyglossia`, `xeCJK` choose XeLaTeX; `luacode` chooses LuaLaTeX; everything else uses pdfLaTeX.

## Errors
The **Problems** tab lists errors and warnings with the file, line, the offending source line and a plain-English hint. Click one to jump there. The **Log** tab shows the raw LaTeX log.

## Privacy
Your project lives in your browser. When you compile, the files are sent to the server, built in a temporary folder and deleted after the job expires.

## Keyboard
`Ctrl/Cmd + Enter` compile, `Ctrl/Cmd + S` save locally.

## Offline note
The editor and zip support load from a CDN (cdnjs). Without internet the editor falls back to a plain text box and zip import/export is unavailable. Self-hosters can vendor those files into `public/`.
