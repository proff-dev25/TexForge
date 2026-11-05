'use strict';

const path = require('node:path');

/**
 * Friendly explanations for the LaTeX errors people hit most often.
 * Each entry: [pattern, hint text or function(match) -> text].
 */
const HINTS = [
  [/Undefined control sequence/i, 'A command is not defined. Check for a typo, or a missing \\usepackage{...} for the package that provides it.'],
  [/File [`'‘]([^'’]+)['’] not found/i, (m) =>
    /\.(sty|cls|def|cfg|clo)$/i.test(m[1])
      ? `The package/class "${m[1]}" is not installed on this compiler. Upload it next to your main .tex file, or compile on a full TeX Live install.`
      : `The file "${m[1]}" is missing from the project. Upload it and check the path and extension.`],
  [/Missing \$ inserted/i, 'A math-only symbol (_ ^ \\alpha ...) was used outside math mode. Wrap it in $...$ or escape it, e.g. \\_.'],
  [/Runaway argument|File ended while scanning/i, 'Braces are unbalanced. Look for a missing } near the reported line.'],
  [/Too many \}'s|Extra \}/i, 'There is one } too many. Check the lines just above.'],
  [/Environment (\S+) undefined/i, (m) => `The environment "${m[1]}" is not defined. Load the package that provides it.`],
  [/requires either XeTeX or LuaTeX|fontspec.*(XeTeX|LuaTeX)/i, 'This document needs XeLaTeX or LuaLaTeX. Change the engine.'],
  [/Emergency stop|no output PDF file produced/i, 'Fix the first error in the list; later errors are often follow-ups of it.'],
  [/shell.?escape|write18|-shell-escape/i, 'This package needs shell-escape (for example minted). Enable it only on servers you trust (TEXFORGE_ALLOW_SHELL_ESCAPE=1) or compile locally with --shell-escape.'],
  [/Citation [`'‘].*?['’].*undefined/i, 'The citation key is not in your .bib file, or the bibliography has not been processed. Check the key spelling and your \\bibliography / \\printbibliography line.'],
  [/Reference [`'‘].*?['’].*undefined/i, 'The label does not exist (typo?) or the document needs another compile pass.'],
  [/Missing character: There is no/i, 'The current font has no glyph for this character. Use XeLaTeX or LuaLaTeX with a font that supports the script (for Bangla: \\setmainfont{Noto Serif Bengali}).'],
  [/Unicode character .* not set up for use with LaTeX/i, 'pdfLaTeX cannot typeset this character. Switch to XeLaTeX or LuaLaTeX.'],
  [/Misplaced alignment tab character &/i, 'A bare & was used outside a table. Write \\& for a literal ampersand.'],
  [/Unknown graphics extension|Cannot determine size of graphic|Unable to load picture/i, 'Check the image file name and extension. pdfLaTeX supports png, jpg and pdf.'],
  [/Option clash for package (\S+)/i, (m) => `The package "${m[1]}" is loaded twice with different options. Load it once.`],
  [/Command (\\\S+) already defined/i, (m) => `${m[1]} already exists. Use \\renewcommand or pick another name.`],
  [/Paragraph ended before .* was complete/i, 'A command argument contains a blank line. Remove the empty line inside the braces.'],
];

function explain(message) {
  for (const [re, hint] of HINTS) {
    const m = re.exec(message);
    if (m) return typeof hint === 'function' ? hint(m) : hint;
  }
  return null;
}

const FILE_EXT = '(?:tex|sty|cls|clo|def|cfg|fd|ltx|bbl|aux|toc|lof|lot|out|bbx|cbx|lbx|bib|ldf)';

/** Best-effort tracking of which file TeX is currently reading, from "(file" ... ")" markers. */
function trackFiles(line, stack) {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '(') {
      const m = new RegExp(`^((?:\\.{1,2}/|/)?[^\\s()]+\\.${FILE_EXT})`).exec(line.slice(i + 1));
      if (m) {
        stack.push(m[1]);
        i += m[1].length;
      } else {
        stack.push(null);
      }
    } else if (ch === ')') {
      stack.pop();
    }
  }
}

function currentUserFile(stack) {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i]) return stack[i].startsWith('/') ? null : stack[i];
  }
  return null;
}

function mapFile(file, mainDir) {
  if (!file) return null;
  const rel = path.posix.normalize(path.posix.join(mainDir || '.', file.replace(/\\/g, '/')));
  return rel.replace(/^\.\//, '');
}

/**
 * Parse a LaTeX .log produced with -file-line-error into structured diagnostics.
 * Returns [{ severity: 'error'|'warning'|'info', file, line, message, context, hint, count }]
 */
function parseLog(raw, options = {}) {
  const mainDir = options.mainDir || '.';
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
  const found = [];
  const stack = [];

  const add = (d) => found.push({ file: null, line: null, context: null, ...d });

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // 1. file:line: message  (from -file-line-error)
    let m = /^((?:\.{1,2}\/|\/)?[^\s:][^:]*?\.[A-Za-z0-9]+):(\d+): (.*)$/.exec(line);
    if (m) {
      let context = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
        const c = /^l\.(\d+)\s?(.*)$/.exec(lines[j]);
        if (c) {
          context = c[2].trim() || null;
          break;
        }
      }
      add({ severity: 'error', file: mapFile(m[1], mainDir), line: Number(m[2]), message: m[3].trim(), context });
      continue;
    }

    // 2. "! message" errors (fatal errors and logs without -file-line-error)
    m = /^! (.*)$/.exec(line);
    if (m) {
      let ln = null;
      let context = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j += 1) {
        const c = /^l\.(\d+)\s?(.*)$/.exec(lines[j]);
        if (c) {
          ln = Number(c[1]);
          context = c[2].trim() || null;
          break;
        }
      }
      add({
        severity: 'error',
        file: ln ? mapFile(currentUserFile(stack), mainDir) : null,
        line: ln,
        message: m[1].replace(/^==> /, '').trim(),
        context,
      });
      continue;
    }

    // 3. LaTeX / Class / Package warnings (may span several lines until a blank line)
    m = /^(?:LaTeX|Class (\S+)|Package (\S+)) Warning: (.*)$/.exec(line);
    if (m) {
      let text = m[3];
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== '' && j < i + 7) {
        text += ` ${lines[j].replace(/^\(\S+\)\s*/, '').trim()}`;
        j += 1;
      }
      const lm = /on input line (\d+)\.?\s*$/.exec(text);
      const file = lm ? mapFile(currentUserFile(stack), mainDir) : null;
      add({
        severity: 'warning',
        file,
        line: lm ? Number(lm[1]) : null,
        message: text.replace(/\s*on input line \d+\.?\s*$/, '').replace(/\s+/g, ' ').trim(),
      });
      i = j - 1;
      continue;
    }

    // 4. Missing glyphs
    m = /^Missing character: (.*)$/.exec(line);
    if (m) {
      add({ severity: 'warning', message: `Missing character: ${m[1].trim()}` });
      continue;
    }

    // 5. Overfull / underfull boxes (informational)
    m = /^(Overfull|Underfull) \\([hv])box \((.*?)\)(.*)$/.exec(line);
    if (m) {
      const lm = /lines (\d+)--\d+|line (\d+)/.exec(m[4]);
      add({
        severity: 'info',
        file: lm ? mapFile(currentUserFile(stack), mainDir) : null,
        line: lm ? Number(lm[1] || lm[2]) : null,
        message: `${m[1]} \\${m[2]}box (${m[3]})`,
      });
      continue;
    }

    trackFiles(line, stack);
  }

  // De-duplicate, counting repeats.
  const merged = new Map();
  for (const d of found) {
    const key = [d.severity, d.file, d.line, d.message].join('|');
    const existing = merged.get(key);
    if (existing) existing.count += 1;
    else merged.set(key, { ...d, count: 1 });
  }
  const result = [...merged.values()];
  for (const d of result) {
    d.hint = d.severity === 'info' ? null : explain(d.message);
  }
  return result;
}

module.exports = { parseLog, explain };
