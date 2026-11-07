# Importing and exporting

## Import: bring in any template or existing project

### Web
- **New project -> Upload .zip...** creates a project from a zip (a journal template, a project exported from another system).
- Inside a project: **Upload** (files, folder, .zip) or drag and drop anywhere on the editor page.
- Existing files with the same name are replaced; if someone has the file open the change is merged live.

### Command line
```bash
texforge import ./my-template            # a folder
texforge import journal-template.zip --name "Journal paper"
```
Prints the detected main file and engine and where to open the project.

### VS Code
- **TexForge: Upload Folder or Zip as Shared Project**: pick a local folder or .zip, name it, and it opens as a shared project folder.
- **TexForge: Add Files to Shared Project**: pick images, PDFs, `.bib` files, `.cls`/`.sty` files or zips.
- Or drag files into the Explorer while a shared project is open.

### What happens automatically
- A single top-level folder inside a zip is unwrapped.
- The **main file** is the `.tex` file with `\documentclass` (preferring `main.tex`, files near the root, and files that contain `\begin{document}`).
- The **engine** comes from `% !TEX program = xelatex`, else from packages (`fontspec`, `unicode-math`, `polyglossia`, `xeCJK` -> XeLaTeX; `luacode` -> LuaLaTeX), else pdfLaTeX.
- Skipped: `__MACOSX/`, `.DS_Store`, `.git/`, unsafe paths (`..`, absolute), symbolic links. `latexmkrc` is accepted in the Docker sandbox and skipped in restricted local mode. Anything skipped is reported.
- Nothing is size-limited by default (set `TEXFORGE_MAX_*` if you want caps). ZIP64 archives (over 4 GB) are not supported.

### PDFs and images
They are kept as files and used by your document: `\includegraphics{figs/plot.pdf}`, or `\usepackage{pdfpages}` + `\includepdf[pages=-]{scan.pdf}`. See [overleaf-comparison.md](overleaf-comparison.md) for why a PDF cannot be turned back into editable LaTeX.

## Customised templates and class files
Put your `.cls`, `.sty`, `.bst`, fonts and logos in the project next to the `.tex` (or in sub-folders and refer to them by path). They are used exactly as on your own computer. Fonts loaded by file name with `fontspec` (`Path=./fonts/`) work too. Want your institution's template for everyone? Put it in a folder with a `template.json` and set `TEXFORGE_TEMPLATES_DIR` ([templates.md](templates.md)), or just share a project and let people **copy** it.

## Export

| You want | Web | CLI | VS Code |
|---|---|---|---|
| Project sources (.zip) | *More -> Download project (.zip)* | `texforge export <id>` | *TexForge: Download Project, PDF or Build Files* |
| The PDF | **Download PDF** (above the preview) | `texforge compile --remote` (writes `main.pdf`) | same command, choose *PDF* |
| Build files (pdf, log, aux, bbl, synctex...) | *More -> Download build files* | `texforge export <id> --outputs` | same command |
| A working copy to edit offline | -- | `texforge clone <id>`, then `pull`/`push` | -- |
| Your own copy of someone's project | *Copy* on the project card, or *More -> Make a copy* | `texforge projects copy <id>` | *TexForge: Make a Copy of Shared Project* |

Exports include live edits that have not been saved yet.
