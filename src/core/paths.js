'use strict';

const path = require('node:path');

const FORBIDDEN_NAMES = new Set(['latexmkrc', '.latexmkrc']);

/**
 * Validate and normalise a project-relative file path.
 * Rejects absolute paths, parent traversal, NUL bytes and directories.
 * Always returns a POSIX-style relative path.
 */
function sanitizeRelativePath(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 300) {
    throw new Error('Invalid file path');
  }
  if (input.includes('\0') || /[\u0001-\u001f]/.test(input)) {
    throw new Error('Invalid file path');
  }
  const unified = input.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) {
    throw new Error(`Absolute paths are not allowed: ${input}`);
  }
  const normalized = path.posix.normalize(unified);
  if (normalized === '.' || normalized.endsWith('/')) {
    throw new Error(`Not a file path: ${input}`);
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '')) {
    throw new Error(`Unsafe path: ${input}`);
  }
  return normalized;
}

/** latexmkrc files can execute arbitrary Perl, so untrusted uploads must not contain them. */
function isForbiddenName(relPath) {
  const base = relPath.split('/').pop().toLowerCase();
  return FORBIDDEN_NAMES.has(base);
}

function extOf(relPath) {
  const base = relPath.split('/').pop();
  const i = base.lastIndexOf('.');
  return i <= 0 ? '' : base.slice(i + 1).toLowerCase();
}

module.exports = { sanitizeRelativePath, isForbiddenName, extOf };
