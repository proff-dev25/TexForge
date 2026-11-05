# Command-line tool

Run it from the repository: `node src/cli/index.js <command>`. Install globally with `npm install -g .` to get the `texforge` command.

```
texforge compile [dir]          Compile a project
texforge new <template> [dir]   Create a project from a template
texforge templates              List templates
texforge clean [dir]            Remove build artefacts (local only)
texforge doctor                 Check installed TeX tools
texforge serve                  Start the web UI + server
```

## compile
```bash
texforge compile                       # current directory, auto-detect main file and engine
texforge compile thesis --main thesis/main.tex --engine xelatex
texforge compile --server http://localhost:3000 --out build/paper.pdf
texforge compile --json                # machine-readable result (add --log to include the raw log)
texforge compile --log                 # also print the raw LaTeX log
```
| Option | Meaning |
|--------|---------|
| `--main <file>` | Main file relative to the directory |
| `--engine <name>` | `pdflatex`, `xelatex`, `lualatex` |
| `--server <url>` | Compile on a TexForge server (also `TEXFORGE_SERVER`) |
| `--token <t>` | Bearer token (also `TEXFORGE_TOKEN`) |
| `--out <file>` | PDF output path |
| `--shell-escape` | Allow `\write18` (local), or request it from the server if allowed |
| `--timeout <s>` | Local timeout, default 120 |
| `--json`, `--log` | Output modes |

**Exit codes:** `0` success, `1` LaTeX errors, `2` usage or infrastructure problem. This makes it easy to use in CI:
```yaml
- run: node src/cli/index.js compile paper --out paper.pdf
```

## new / templates
```bash
texforge templates
texforge new ieee-conference my-paper
texforge new thesis-book thesis --server http://localhost:3000   # templates from a server
```
`--force` allows writing into a non-empty directory.

## doctor
Checks `latexmk`, `pdflatex`, `xelatex`, `lualatex`, `biber`, `bibtex`, `kpsewhich`. Exits `2` if `latexmk` or `pdflatex` is missing.

## Local vs. server compile
Local compile uses your TeX install and **does** honour a project's `latexmkrc` (it is your own machine). Server compile ignores `latexmkrc` and disables shell-escape unless the operator allows it.
