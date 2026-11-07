# Web UI

## Projects page
Lists your projects with your role. **New project** offers blank, template or `.zip` import. Paste a share link in the box at the top and press **Join** to join someone's project. Owners can rename and delete; others can leave.

## Editor
- **Left:** files. Hover for *rename* / *delete*. `+` creates a file (use `chapters/intro.tex` for folders).
- **Middle:** editor with LaTeX highlighting. Other people's cursors appear with their names. The corner shows "all changes saved" once the server has your edits.
- **Right:** **PDF**, **Problems**, **Log**.
- **Top bar:** back to projects, collaborators' avatars, **Share**, **Upload**, **Download .zip**, **Engine**, **Main file**, **Compile**.

Engine and main file are project settings: changing them changes them for everyone.

## More menu, Auto-compile, Stop
**More** has: download project (.zip), download build files (pdf, log, aux, bbl...), make a copy, clear build cache. **Auto-compile** recompiles a few seconds after you or a collaborator stop typing (your choice is remembered). **Stop** appears while a compile runs.

## Uploading
Drag files, folders or a `.zip` anywhere on the editor page, or use **Upload**. Zip files are unpacked by the server (so it works offline and identically from the CLI and VS Code); a zip with one top-level folder is unwrapped. Uploaded PDFs and images can be previewed by clicking them in the file list. See [import-export.md](import-export.md). Existing files with the same name are replaced (live text is merged, not clobbered). Missing a template? See [templates.md](templates.md).

## Compile
`Ctrl/Cmd + Enter`. Anyone with access can compile. Errors list the file, line and a hint; click one to jump there. **Log** shows the raw LaTeX log. **Download PDF** saves the result.

## Download
**Download .zip** exports every file in the project.

## Engines
**Auto** reads `% !TEX program = xelatex`, then looks at your packages (`fontspec`, `unicode-math`, `polyglossia`, `xeCJK` choose XeLaTeX; `luacode` chooses LuaLaTeX), otherwise pdfLaTeX.

## Offline use of the editor libraries
The editor (CodeMirror) is loaded from a local copy in `public/vendor/` when it exists (the Docker images download it at build time: `npm run vendor`), otherwise from cdnjs. If neither is reachable the page shows a message instead of the editor.

## Keyboard
`Ctrl/Cmd + Enter` compile. `Ctrl/Cmd + S` just confirms that changes are saved automatically.
