# Architecture

```
        +-----------+     +-----------+     +------------------+
        |  Web UI   |     |    CLI    |     | VS Code extension|
        | public/   |     | src/cli   |     | extension/       |
        +-----+-----+     +-----+-----+     +---------+--------+
              | HTTP            | local or HTTP        | local or HTTP
              v                 v                      v
        +-----------------------------------------------------+
        | src/server  (HTTP API, limits, queue, static files) |
        +----------------------------+------------------------+
                                     v
        +-----------------------------------------------------+
        | src/core   paths | files | log parser | compile      |
        |            templates                                 |
        +----------------------------+------------------------+
                                     v
                     latexmk -> pdflatex | xelatex | lualatex
                                (+ bibtex / biber)
```

## One core, three front ends
`src/core` has no UI and no network code:
- `paths.js`: safe relative paths, forbidden names.
- `files.js`: main-file and engine detection, project validation, reading a directory into the transport format.
- `compile.js`: builds the latexmk command, sandbox environment, timeout, result.
- `log.js`: turns a LaTeX log (run with `-file-line-error`) into diagnostics with hints.
- `templates.js`: lists, reads and installs templates.

The server, CLI and extension call the same functions, so behaviour is identical. The extension keeps a synced copy in `extension/lib/core` (`npm run sync:extension`; CI verifies it).

## Compile flow (server)
1. Validate the JSON project (paths, sizes, forbidden files).
2. Detect main file and engine unless given.
3. Wait for a free slot (queue), write files to a random job folder.
4. Run `latexmk -cd -<engine> -interaction=nonstopmode -file-line-error -synctex=1 -no-shell-escape -f -norc <main>` with a minimal environment, `openin_any=p`, `openout_any=p`, and a timeout that kills the process group.
5. Read the `.log`, parse diagnostics, respond with JSON. The PDF stays available for the job TTL.

## Why zero dependencies?
Easy to audit, nothing to break, trivial to deploy and to vendor. The cost is a small hand-written arg parser and a vanilla-JS UI.

## Why latexmk?
It decides how many passes are needed and runs BibTeX/Biber and indexing automatically, so users do not manage the build.
