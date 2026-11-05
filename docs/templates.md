# Templates

TexForge does not restrict templates. If it compiles with TeX Live, it compiles here.

## Using any template (web UI)
1. Download the template (usually a `.zip` from a journal, university or CTAN).
2. **Upload** -> *.zip project or template...* (or drag the zip onto the page).
3. Check **Main file** (auto-detected) and **Engine** (auto-detected), then **Compile**.

Journal templates often include `.cls`, `.sty`, `.bst` and images. They work because those files sit beside your `.tex`. If a template needs a CTAN package that is not installed, the Problems tab says which one. The Docker image has full TeX Live, so this is rare.

Some templates need the XeLaTeX or LuaLaTeX engine, or `biber` instead of BibTeX. latexmk handles `biber` automatically when you use `biblatex`.

## Using any template (CLI / VS Code)
Unzip it into a folder and run `texforge compile` or **TexForge: Compile**.

## Built-in templates
| id | Engine | What |
|----|--------|------|
| `article-basic` | pdfLaTeX | Article with figure, table, equation, BibTeX |
| `report-chapters` | pdfLaTeX | Multi-file report |
| `beamer-slides` | pdfLaTeX | Presentation |
| `ieee-conference` | pdfLaTeX | Two-column IEEE paper (IEEEtran) |
| `thesis-book` | pdfLaTeX | Book-style thesis with biblatex + biber |
| `resume-simple` | pdfLaTeX | One-page CV |
| `unicode-multilingual` | XeLaTeX | System fonts, Bangla sample |

## Add your own template to a server
Create a folder per template:
```
my-templates/
  lab-report/
    template.json
    main.tex
    lab.cls
    logo.png
```
`template.json`:
```json
{
  "name": "Lab report",
  "description": "Our department's lab report format.",
  "main": "main.tex",
  "engine": "pdflatex",
  "tags": ["lab"]
}
```
Mount the folder and set `TEXFORGE_TEMPLATES_DIR` (see [docker-deploy.md](docker-deploy.md)). It appears in the web UI, `texforge templates --server ...` and the VS Code picker.

To ship a template with TexForge itself, put it in `templates/`, run `npm run sync:extension` and open a pull request.

## Bangla and other scripts
Use the `unicode-multilingual` template (XeLaTeX). The font name must exist on the machine that compiles. The Docker image installs `fonts-noto-core`, which includes *Noto Serif Bengali* and *Noto Sans Bengali*. On your own computer, list fonts with `fc-list :lang=bn` and put an installed name in `\newfontfamily\bangla[Script=Bengali]{...}`.
