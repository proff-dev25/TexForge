# TexForge LaTeX for VS Code

Write LaTeX in VS Code and compile it **locally** (latexmk) or on a **TexForge server** (no TeX install needed).
Free and open source. No account, no compile limits.

## Features
- One-click compile (`Ctrl+Alt+B` / `Cmd+Alt+B`) and optional compile-on-save
- Errors and warnings appear in the **Problems** panel at the right line, with plain-English hints
- Engines: pdfLaTeX, XeLaTeX, LuaLaTeX (auto-detected, or set `% !TEX program = xelatex`)
- **New Project from Template**: article, report, Beamer slides, IEEE paper, thesis, resume, multilingual XeLaTeX
- Snippets: `fig`, `tab`, `eq`, `align`, `itemize`, `frame`, `cite`, ...
- Uses your own template files too: put any `.cls`, `.sty`, `.bst` or images next to your `.tex`

## Quick start
1. Install TeX Live (local mode), **or** run a TexForge server and set `texforge.serverUrl`.
2. Open a folder that contains a `.tex` file.
3. Run **TexForge: Compile**.

Full documentation: see `docs/vscode-extension.md` in the TexForge repository.
