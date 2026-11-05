# Troubleshooting

## "latexmk was not found"
Install TeX Live (https://tug.org/texlive/) or MiKTeX, then run `texforge doctor`. Or use a server: `--server URL` / `texforge.serverUrl`.

## `File 'xxx.sty' not found`
The package is not installed on that compiler. On the Docker image (full TeX Live) check the spelling; on a minimal local install run `tlmgr install <package>` (TeX Live) or let MiKTeX install it. If the template shipped the file, make sure it is in the project next to your `.tex`.

## `Font "..." cannot be found` (XeLaTeX / LuaLaTeX)
The font is not installed on the machine that compiles. List what you have with `fc-list`. The Docker image includes Noto fonts (`fonts-noto-core`); add `--build-arg WITH_CJK=1` for CJK. Use `\setmainfont{...}` with an installed name.

## `Missing character` or `Unicode character ... not set up`
pdfLaTeX cannot typeset that character. Switch the engine to XeLaTeX or LuaLaTeX and use a font that has the script.

## `Undefined citations` or `Reference ... undefined`
latexmk runs BibTeX/Biber and reruns automatically. If it persists: check the key in your `.bib`, that `\bibliography{refs}` (or `\addbibresource`) names the right file, and fix earlier errors first. For `biblatex` the `biber` tool must be installed.

## `minted` / shell-escape errors on a server
Shell escape is off by default for safety. Ask the operator to set `TEXFORGE_ALLOW_SHELL_ESCAPE=1`, then tick **shell-escape** (web) or set `texforge.shellEscape` (VS Code).

## "Compilation timed out"
Default limit is 120 s. Look for an infinite loop or a very heavy TikZ/pgfplots figure. Operators can raise `TEXFORGE_COMPILE_TIMEOUT_S`.

## HTTP 429 / 503
429: too many compiles from your IP (wait a minute). 503: the queue is full; retry shortly. Operators can raise `TEXFORGE_RATE_LIMIT_PER_MIN` / `TEXFORGE_MAX_CONCURRENT` / `TEXFORGE_MAX_QUEUE`.

## HTTP 401
The server requires a token. Web UI: enter it in the dialog. CLI: `--token` or `TEXFORGE_TOKEN`. VS Code: *TexForge: Set Server Token*.

## The PDF preview is blank in the web UI
The preview uses your browser's built-in PDF viewer (some mobile browsers have none). Use **Open** or **Download PDF**.

## The editor is a plain text box / zip upload does nothing
The page could not load CodeMirror or JSZip from cdnjs (offline or blocked). Connect to the internet, or vendor those files into `public/` and update `index.html`.

## First XeLaTeX / LuaLaTeX compile is slow
Font caches are being built. Persist `TEXFORGE_HOME` (the compose file mounts a volume) so it happens once.

## VS Code: the PDF opens in an external app
VS Code has no built-in PDF viewer. Install the *vscode-pdf* extension (`tomoki1207.pdf`) and set `texforge.pdfViewer` to `vscode-tab`.

## Still stuck?
Run `texforge compile --log`, or open the **Log** tab, and include the log in an issue.
