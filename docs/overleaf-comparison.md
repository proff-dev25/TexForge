# How TexForge compares with Overleaf

This page walks through what happens in Overleaf when someone imports or customises a template, edits, compiles, previews and downloads, and shows what TexForge does at each step. Overleaf's plans and limits change over time (the free plan has historically limited compile time and collaborators and kept some features paid), so check their current pricing; the comparison below is about *workflow and features*.

## 1. Getting a document into the system

| Overleaf | TexForge |
|---|---|
| New blank project | **New project -> Blank project** (web), `texforge projects new`, **TexForge: Open Shared Project -> New project** (VS Code) |
| Start from the template gallery | Built-in templates (article, report, Beamer, IEEE, thesis, resume, multilingual XeLaTeX); your server can add more (`TEXFORGE_TEMPLATES_DIR`). No online gallery |
| **Upload a .zip** (journal template, an existing project) | **New project -> Upload .zip** (web), `texforge import file.zip`, **TexForge: Upload Folder or Zip as Shared Project** (VS Code) |
| Upload individual files or drag a folder into the file tree | Drag files, folders or a .zip onto the editor page; **Upload** menu; VS Code: drag into the Explorer or **Add Files to Shared Project** |
| Import from GitHub / a URL / Dropbox | **Not supported.** Download the zip yourself and import it. (CLI: `texforge clone / push / pull` syncs with the server, not with Git) |
| Copy someone's project (use it as a template) | **Make a copy** (web *More* menu or project card, `texforge projects copy`, VS Code *Make a Copy*). Anyone with view access can copy |

What happens on import in both: the files keep their folder structure, the **main file is detected** (the file with `\documentclass`), and the **engine is chosen** (from `% !TEX program = ...`, or from packages such as `fontspec`). Class files (`.cls`), style files (`.sty`), bibliography styles (`.bst`), images and PDFs are simply project files that sit next to your `.tex`, which is what makes customised templates work. TexForge additionally unwraps a single top-level folder in a zip and ignores `__MACOSX`, `.DS_Store` and `.git`.

## 2. Editing

| Overleaf | TexForge |
|---|---|
| Source editor with highlighting | Yes (browser) or your own VS Code |
| Visual (rich text) editor | No |
| Autocomplete for commands, labels, citations | Snippets in VS Code (`fig`, `tab`, `eq`...); no label/citation autocomplete yet |
| Several people editing at once | **Yes**, in the browser and in VS Code, with cursors |
| Comments, track changes (paid) | No |
| Project history / restore (limited on free) | No (planned). Download a .zip or copy the project as a snapshot |
| Rename / move / delete files, folders | Yes (web, CLI via push, VS Code Explorer) |
| Edit binary files | Neither edits PDFs or images; they are replaced by uploading a new version |

## 3. Compiling

| Overleaf | TexForge |
|---|---|
| Recompile button, optional auto-compile | **Compile** (`Ctrl/Cmd+Enter`), **Auto-compile** toggle, VS Code compile / compile-on-save |
| Stop a running compile | **Stop** button, `texforge stop`, *TexForge: Stop Compile* |
| Clear cached files | *More -> Clear build cache*, `texforge clear-cache`, *TexForge: Clear Server Build Cache* |
| Choose engine (pdfLaTeX, XeLaTeX, LuaLaTeX, LaTeX) | pdfLaTeX, XeLaTeX, LuaLaTeX (auto-detected or chosen; shared by everyone in the project) |
| Choose the main document | Yes |
| Choose the TeX Live version | One TeX Live version per server (the compiler image); rebuild the image to change it |
| Compile time limit (free plan: short; paid: longer) | Default 10 minutes, configurable, `0` = none |
| Restricted packages / shell-escape | **Allowed** in the Docker sandbox (`minted`, `pythontex`, custom `latexmkrc`) |
| BibTeX / Biber / indexes / glossaries | Run automatically by latexmk |
| Errors list with line numbers, raw log | Problems list with file, line, context **and a hint**; raw log; click to jump |

## 4. Preview

| Overleaf | TexForge |
|---|---|
| PDF viewer beside the editor, zoom, search | Web: your browser's built-in PDF viewer beside the editor (zoom, search, page navigation). VS Code: built-in page preview (zoom, fit width); optional external viewer |
| Click in the PDF to jump to the source and back (SyncTeX) | **Not yet** |
| Everyone sees the new PDF after a compile | Yes: collaborators are told and the PDF refreshes |

## 5. Download and export

| Overleaf | TexForge |
|---|---|
| Download PDF | **Download PDF** (web), `texforge compile --remote` writes `main.pdf`, *TexForge: Download Project, PDF or Build Files* |
| Download source .zip | *More -> Download project (.zip)*, `texforge export <id>`, VS Code export |
| Download output files (.aux, .bbl, .log ...) | *More -> Download build files*, `texforge export <id> --outputs`, VS Code export |
| Submit to a journal / publish as a template | No. Share a link or let people copy the project |
| Git / Dropbox sync (paid) | `texforge clone/pull/push` against your own server, and you can `git init` the clone |

## 6. PDFs: what "import a PDF" can and cannot mean

- **Use a PDF inside your document** (a figure, a scanned page, an appendix): upload it like any file and include it with `\includegraphics{figure.pdf}` or, for whole pages, `\usepackage{pdfpages}` and `\includepdf[pages=-]{file.pdf}`. This works in TexForge exactly as in Overleaf. The web UI previews uploaded PDFs in the file viewer.
- **Turn a PDF into editable LaTeX:** Overleaf does not do this, and neither does TexForge. A PDF has no structure to recover reliably (it stores positioned glyphs, not sections, equations or tables). Re-typing the content, or using a dedicated OCR/conversion tool and importing the resulting `.tex`, is the realistic route.
- **Edit a PDF directly:** not a LaTeX editor's job in either system.

## 7. Where TexForge is different on purpose
- You host it, so there are **no plan tiers or quotas**; the limits are the ones you set.
- The **same server** works from the web, the command line and VS Code, with the same shared projects.
- **Offline-friendly files:** projects are plain folders on the server, and `clone`/`export` give you everything at any time.

## 8. Not covered yet (honest list)
Visual editor, comments/track changes, project history, Git/GitHub/Dropbox sync, URL import, click-PDF-to-source (SyncTeX), citation/label autocomplete, spell-check beyond your browser's, an online template gallery, journal submission. See the [roadmap](roadmap.md).
