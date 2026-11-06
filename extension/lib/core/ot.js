/*
 * Operational transformation for plain text (the "text0" model used by ShareJS).
 * An operation is an array of components applied one after another:
 *   { i: 'text', p: position }   insert
 *   { d: 'text', p: position }   delete (carries the deleted text so overlaps can be resolved)
 * Positions are UTF-16 code unit offsets, the same unit used by JavaScript strings,
 * CodeMirror and VS Code.
 *
 * This file works in Node (CommonJS) and in the browser (global TexForgeOT).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TexForgeOT = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function append(dest, c) {
    if ((c.i != null && c.i === '') || (c.d != null && c.d === '')) return;
    if (dest.length === 0) { dest.push(c); return; }
    const last = dest[dest.length - 1];
    if (last.i != null && c.i != null && last.p <= c.p && c.p <= last.p + last.i.length) {
      dest[dest.length - 1] = { i: last.i.slice(0, c.p - last.p) + c.i + last.i.slice(c.p - last.p), p: last.p };
    } else if (last.d != null && c.d != null && c.p <= last.p && last.p <= c.p + c.d.length) {
      dest[dest.length - 1] = { d: c.d.slice(0, last.p - c.p) + last.d + c.d.slice(last.p - c.p), p: c.p };
    } else {
      dest.push(c);
    }
  }

  function normalize(op) {
    const out = [];
    for (const c of op) append(out, c.i != null ? { i: c.i, p: c.p } : { d: c.d, p: c.p });
    return out;
  }

  function apply(text, op) {
    let s = text;
    for (const c of op) {
      if (!Number.isInteger(c.p) || c.p < 0 || c.p > s.length) throw new Error('Operation position out of range');
      if (c.i != null) {
        s = s.slice(0, c.p) + c.i + s.slice(c.p);
      } else {
        const deleted = s.slice(c.p, c.p + c.d.length);
        if (deleted !== c.d) throw new Error('Delete component does not match document');
        s = s.slice(0, c.p) + s.slice(c.p + c.d.length);
      }
    }
    return s;
  }

  function transformPosition(pos, c, insertAfter) {
    if (c.i != null) {
      return (c.p < pos || (c.p === pos && insertAfter)) ? pos + c.i.length : pos;
    }
    if (pos <= c.p) return pos;
    if (pos <= c.p + c.d.length) return c.p;
    return pos - c.d.length;
  }

  function transformComponent(dest, c, other, side) {
    if (c.i != null) {
      append(dest, { i: c.i, p: transformPosition(c.p, other, side === 'right') });
      return;
    }
    if (other.i != null) {
      let s = c.d;
      if (c.p < other.p) {
        append(dest, { d: s.slice(0, other.p - c.p), p: c.p });
        s = s.slice(other.p - c.p);
      }
      if (s !== '') append(dest, { d: s, p: c.p + other.i.length });
      return;
    }
    // delete vs delete
    if (c.p >= other.p + other.d.length) {
      append(dest, { d: c.d, p: c.p - other.d.length });
    } else if (c.p + c.d.length <= other.p) {
      append(dest, { d: c.d, p: c.p });
    } else {
      let rest = '';
      if (c.p < other.p) rest = c.d.slice(0, other.p - c.p);
      if (c.p + c.d.length > other.p + other.d.length) rest += c.d.slice(other.p + other.d.length - c.p);
      if (rest !== '') append(dest, { d: rest, p: transformPosition(Math.min(c.p, other.p), other) });
    }
  }

  function transformComponentX(left, right, destLeft, destRight) {
    transformComponent(destLeft, left, right, 'left');
    transformComponent(destRight, right, left, 'right');
  }

  /** Returns [left', right']: left' applies after right, right' applies after left. */
  function transformX(left, right) {
    const newRight = [];
    for (let rc of right) {
      const newLeft = [];
      let k = 0;
      let consumed = false;
      while (k < left.length) {
        const nextC = [];
        transformComponentX(left[k], rc, newLeft, nextC);
        k += 1;
        if (nextC.length === 1) {
          rc = nextC[0];
        } else if (nextC.length === 0) {
          for (let j = k; j < left.length; j += 1) append(newLeft, left[j]);
          consumed = true;
          break;
        } else {
          const [l2, r2] = transformX(left.slice(k), nextC);
          for (const l of l2) append(newLeft, l);
          for (const r of r2) append(newRight, r);
          consumed = true;
          break;
        }
      }
      if (!consumed) append(newRight, rc);
      left = newLeft;
    }
    return [left, newRight];
  }

  /** Smallest op that turns oldText into newText (common prefix/suffix). */
  function diffToOp(oldText, newText) {
    if (oldText === newText) return [];
    let start = 0;
    const max = Math.min(oldText.length, newText.length);
    while (start < max && oldText.charCodeAt(start) === newText.charCodeAt(start)) start += 1;
    let endOld = oldText.length;
    let endNew = newText.length;
    while (endOld > start && endNew > start && oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)) {
      endOld -= 1;
      endNew -= 1;
    }
    const op = [];
    if (endOld > start) op.push({ d: oldText.slice(start, endOld), p: start });
    if (endNew > start) op.push({ i: newText.slice(start, endNew), p: start });
    return op;
  }

  function isValidOp(op) {
    if (!Array.isArray(op) || op.length > 100000) return false;
    return op.every((c) => c && Number.isInteger(c.p) && c.p >= 0
      && ((typeof c.i === 'string' && c.d === undefined) || (typeof c.d === 'string' && c.i === undefined)));
  }

  /**
   * Client side of the protocol (Jupiter style): at most one operation is in flight;
   * further local edits are buffered and sent after the acknowledgement.
   * hooks.send(version, op)  - deliver an op to the server
   * hooks.apply(op)          - apply a (transformed) remote op to the editor
   */
  function createClient(version, hooks) {
    let inflight = null;
    let buffer = [];
    const api = {
      get version() { return version; },
      get pending() { return inflight !== null || buffer.length > 0; },
      local(op) {
        if (!op.length) return;
        if (inflight === null) {
          inflight = normalize(op);
          hooks.send(version, inflight);
        } else {
          buffer = normalize(buffer.concat(op));
        }
      },
      ack(newVersion) {
        version = newVersion;
        inflight = null;
        if (buffer.length) {
          inflight = buffer;
          buffer = [];
          hooks.send(version, inflight);
        }
      },
      remote(op, newVersion) {
        version = newVersion;
        let incoming = op;
        if (inflight !== null) {
          const [inflight2, incoming2] = transformX(inflight, incoming);
          inflight = inflight2;
          incoming = incoming2;
        }
        if (buffer.length) {
          const [buffer2, incoming3] = transformX(buffer, incoming);
          buffer = buffer2;
          incoming = incoming3;
        }
        if (incoming.length) hooks.apply(incoming);
      },
      reset(newVersion) {
        version = newVersion;
        inflight = null;
        buffer = [];
      },
    };
    return api;
  }

  /**
   * Editor-facing session for one document: wraps the OT client and adds recovery after a dropped connection.
   * opts: { version, text, send(version, op), getText(), applyRemote(op) }
   */
  function createSession(opts) {
    let synced = opts.text;
    const client = createClient(opts.version, { send: opts.send, apply: opts.applyRemote });
    const idle = () => { if (!client.pending) synced = opts.getText(); };
    return {
      get version() { return client.version; },
      get pending() { return client.pending; },
      local(op) { client.local(op); },
      ack(version) { client.ack(version); idle(); },
      remote(op, version) { client.remote(op, version); idle(); },
      /** The server rejected an op or lost track of us: take the server text as is. */
      resync(version, text) {
        client.reset(version);
        const current = opts.getText();
        if (current !== text) opts.applyRemote(diffToOp(current, text));
        synced = text;
      },
      /** After reconnecting: keep offline edits and merge them with what happened on the server meanwhile. */
      reconnect(serverVersion, serverText) {
        const localText = opts.getText();
        client.reset(serverVersion);
        if (localText === serverText) { synced = serverText; return; }
        if (localText === synced) {
          opts.applyRemote(diffToOp(localText, serverText));
          synced = serverText;
          return;
        }
        const localOp = diffToOp(synced, localText);
        const serverOp = diffToOp(synced, serverText);
        const [localAfter, serverAfter] = transformX(localOp, serverOp);
        if (serverAfter.length) opts.applyRemote(serverAfter);
        synced = serverText;
        client.local(localAfter);
      },
    };
  }

  return { apply, transformX, diffToOp, normalize, isValidOp, createClient, createSession };
}));
