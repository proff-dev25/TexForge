# Command-line tool

Run `node src/cli/index.js <command>` from the repository, or install it with `npm install -g .` to get the `texforge` command.

## Local folders (no server needed)
```
texforge compile [dir]          Compile with your local TeX Live
texforge new <template> [dir]   Create a project from a template
texforge templates              List templates
texforge clean [dir]            Remove build files
texforge doctor                 Check installed TeX tools
texforge serve                  Start the server (same as npm start)
```
`compile` options: `--main`, `--engine`, `--out`, `--shell-escape`, `--timeout <s>`, `--json`, `--log`, and `--server <url>` to compile the folder on a server without saving it as a project.

## Accounts
```
texforge register --server http://localhost:3000 --username alice
texforge login    --server http://localhost:3000 --username alice
texforge whoami
texforge logout
```
The password is prompted (hidden). In scripts use `TEXFORGE_PASSWORD`. The login is stored as a personal access token in `~/.config/texforge/credentials.json` (mode 0600; `%APPDATA%\texforge` on Windows). Override with `TEXFORGE_CONFIG_DIR`.

## Import, export, copy
```
texforge import ./template-folder            upload a folder as a new project (any template or existing project)
texforge import journal.zip --name "Paper"    upload a .zip
texforge export <id> [--out file.zip]        download the sources
texforge export <id> --outputs               download pdf, log, aux, bbl... of the latest build
texforge projects copy <id> --name "My copy" make your own copy of a project you can see
texforge stop <id>                           stop a running compile
texforge clear-cache <id>                    delete the server's build files for the project
```

## Shared projects
```
texforge projects                          list
texforge projects new "My paper" --template ieee-conference
texforge projects rm <id>
texforge projects share <id> --role viewer     prints an invite link
texforge projects invite <id> alice --role editor
texforge clone <id> [dir]                  download into a folder (creates .texforge.json)
texforge pull [dir]                        fetch changes; never overwrites files you edited locally
texforge push [dir]                        upload files you changed (--prune also deletes removed files)
texforge compile --remote [dir]            push, compile on the server, write the PDF next to your sources
texforge compile --project <id>            compile any project you can access
```
`.texforge.json` remembers the server, the project and the last synchronised version of each file. It is never uploaded.

## Exit codes
`0` success, `1` LaTeX errors, `2` usage or infrastructure problem. Handy in CI:
```yaml
- run: texforge compile --remote
  env: { TEXFORGE_CONFIG_DIR: ..., }
```

## Local vs. server compile
Local compile uses your TeX Live and honours a project's `latexmkrc` (it is your own machine). Server compile runs in the server's sandbox.
