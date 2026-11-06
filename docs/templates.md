# Templates

TexForge does not restrict templates. If it compiles with TeX Live, it compiles here.

## Using any template (web UI)
1. Download the template (usually a `.zip` from a journal, university or CTAN).
2. **New project -> Upload .zip...** (or, inside an existing project, drag the zip onto the page).
3. Check **Main file** (auto-detected) and **Engine** (auto-detected), then **Compile**.

Journal templates often include `.cls`, `.sty`, `.bst` and images. They work because those files sit beside your `.tex`. The Docker compiler image has full TeX Live, so missing packages are rare. In the Docker sandbox, templates that need shell-escape (`minted`) or a custom `latexmkrc` work too.

## Using any template (CLI / VS Code)
Unzip it into a folder and run `texforge compile` or **TexForge: Compile**; or `texforge projects new "Name"`, then `texforge clone`, copy the template in and `texforge push`.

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
Mount the folder into the server container and set `TEXFORGE_TEMPLATES_DIR` (for example add `- ./my-templates:/templates:ro` under `volumes:` and `TEXFORGE_TEMPLATES_DIR: /templates` under `environment:`). It appears in the web UI, `texforge templates --server ...` and the VS Code picker.

To ship a template with TexForge itself, put it in `templates/`, run `npm run sync:extension` and open a pull request.

## Bangla and other scripts
Use the `unicode-multilingual` template (XeLaTeX). The font name must exist on the machine that compiles. The compiler image installs `fonts-noto-core`, which includes *Noto Serif Bengali* and *Noto Sans Bengali*. On your own computer, list fonts with `fc-list :lang=bn` and put an installed name in `\newfontfamily\bangla[Script=Bengali]{...}`.
