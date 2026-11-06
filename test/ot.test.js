'use strict';

const test = require('node:test');
const assert = require('node:assert');
const OT = require('../src/core/ot');

// deterministic PRNG
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function randomOp(doc, rand, maxComponents = 4) {
  const op = [];
  let text = doc;
  const n = 1 + Math.floor(rand() * maxComponents);
  for (let k = 0; k < n; k += 1) {
    if (text.length > 0 && rand() < 0.45) {
      const p = Math.floor(rand() * text.length);
      const len = 1 + Math.floor(rand() * Math.min(6, text.length - p));
      op.push({ d: text.slice(p, p + len), p });
      text = text.slice(0, p) + text.slice(p + len);
    } else {
      const p = Math.floor(rand() * (text.length + 1));
      const ins = String.fromCharCode(97 + Math.floor(rand() * 26)).repeat(1 + Math.floor(rand() * 4));
      op.push({ i: ins, p });
      text = text.slice(0, p) + ins + text.slice(p);
    }
  }
  return op;
}

test('apply validates deletes', () => {
  assert.strictEqual(OT.apply('hello', [{ i: 'X', p: 1 }, { d: 'll', p: 3 }]), 'hXeo');
  assert.throws(() => OT.apply('hello', [{ d: 'zz', p: 0 }]));
  assert.throws(() => OT.apply('hi', [{ i: 'x', p: 9 }]));
});

test('diffToOp round-trips', () => {
  const rand = rng(7);
  for (let n = 0; n < 500; n += 1) {
    const a = 'abcdefghij'.repeat(1 + Math.floor(rand() * 3));
    const b = OT.apply(a, randomOp(a, rand));
    assert.strictEqual(OT.apply(a, OT.diffToOp(a, b)), b);
  }
});

test('transformX converges (TP1) for random concurrent operations', () => {
  const rand = rng(12345);
  for (let n = 0; n < 5000; n += 1) {
    const doc = 'The quick brown fox jumps over the lazy dog. '.slice(0, 5 + Math.floor(rand() * 40));
    const a = randomOp(doc, rand);
    const b = randomOp(doc, rand);
    const [a2, b2] = OT.transformX(a, b);
    const left = OT.apply(OT.apply(doc, b), a2);
    const right = OT.apply(OT.apply(doc, a), b2);
    assert.strictEqual(left, right, `diverged on ${JSON.stringify({ doc, a, b })}`);
  }
});

test('concurrent insert at same position keeps both inserts in a stable order', () => {
  const [a2, b2] = OT.transformX([{ i: 'A', p: 1 }], [{ i: 'B', p: 1 }]);
  assert.strictEqual(OT.apply(OT.apply('xy', [{ i: 'B', p: 1 }]), a2), 'xABy');
  assert.strictEqual(OT.apply(OT.apply('xy', [{ i: 'A', p: 1 }]), b2), 'xABy');
});

test('an insert inside text another user deleted survives', () => {
  const doc = 'hello world';
  const del = [{ d: 'lo wo', p: 3 }];
  const ins = [{ i: '!!', p: 5 }];
  const [ins2, del2] = OT.transformX(ins, del);
  const r1 = OT.apply(OT.apply(doc, del), ins2);
  const r2 = OT.apply(OT.apply(doc, ins), del2);
  assert.strictEqual(r1, r2);
  assert.ok(r1.includes('!!'));
});

// ---- full client/server simulation with random latency ----
class Server {
  constructor(text) { this.text = text; this.version = 0; this.history = []; this.clients = []; }
  receive(from, baseVersion, op) {
    let o = op;
    const offset = this.version - this.history.length;
    for (const h of this.history.slice(baseVersion - offset)) o = OT.transformX(o, h)[0];
    this.text = OT.apply(this.text, o);
    this.history.push(o);
    this.version += 1;
    from.queue.push({ type: 'ack', version: this.version });
    for (const c of this.clients) if (c !== from) c.queue.push({ type: 'op', op: o, version: this.version });
  }
}

class SimClient {
  constructor(server, text) {
    this.server = server;
    this.text = text;
    this.queue = []; // messages from server, delivered in order
    this.outbox = []; // messages to server, delivered in order
    this.ot = OT.createClient(0, {
      send: (version, op) => this.outbox.push({ version, op }),
      apply: (op) => { this.text = OT.apply(this.text, op); },
    });
    server.clients.push(this);
  }
  edit(rand) {
    const op = randomOp(this.text, rand, 2);
    this.text = OT.apply(this.text, op);
    this.ot.local(op);
  }
  deliverFromServer() {
    const m = this.queue.shift();
    if (!m) return false;
    if (m.type === 'ack') this.ot.ack(m.version); else this.ot.remote(m.op, m.version);
    return true;
  }
  deliverToServer() {
    const m = this.outbox.shift();
    if (!m) return false;
    this.server.receive(this, m.version, m.op);
    return true;
  }
}

test('client/server protocol converges with 4 users and random delays', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const rand = rng(seed);
    const initial = 'Lorem ipsum dolor sit amet.\n\\section{Intro}\n';
    const server = new Server(initial);
    const clients = [0, 1, 2, 3].map(() => new SimClient(server, initial));
    for (let step = 0; step < 150; step += 1) {
      const c = clients[Math.floor(rand() * clients.length)];
      const r = rand();
      if (r < 0.4) c.edit(rand);
      else if (r < 0.7) c.deliverToServer();
      else c.deliverFromServer();
    }
    // drain everything
    let progress = true;
    while (progress) {
      progress = false;
      for (const c of clients) {
        while (c.deliverToServer()) progress = true;
        while (c.deliverFromServer()) progress = true;
      }
    }
    for (const c of clients) assert.strictEqual(c.text, server.text, `client diverged (seed ${seed})`);
    for (const c of clients) assert.strictEqual(c.ot.pending, false);
  }
});

test('session recovers after a dropped connection and keeps offline edits', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const rand = rng(seed * 31);
    const initial = 'alpha beta gamma\ndelta epsilon\n';
    const server = new Server(initial);
    const make = () => {
      const box = { text: initial, out: [], inbox: [] };
      box.session = OT.createSession({
        version: 0, text: initial,
        send: (v, op) => box.out.push({ v, op }),
        getText: () => box.text,
        applyRemote: (op) => { box.text = OT.apply(box.text, op); },
      });
      box.edit = () => { const op = randomOp(box.text, rand, 2); box.text = OT.apply(box.text, op); box.session.local(op); };
      return box;
    };
    const a = make();
    const b = make();
    const deliver = (box, other) => {
      // box -> server
      while (box.out.length) {
        const m = box.out.shift();
        let o = m.op;
        const offset = server.version - server.history.length;
        for (const h of server.history.slice(m.v - offset)) o = OT.transformX(o, h)[0];
        server.text = OT.apply(server.text, o);
        server.history.push(o);
        server.version += 1;
        box.inbox.push({ type: 'ack', version: server.version });
        other.inbox.push({ type: 'op', op: o, version: server.version });
      }
      while (box.inbox.length) {
        const m = box.inbox.shift();
        if (m.type === 'ack') box.session.ack(m.version); else box.session.remote(m.op, m.version);
      }
    };
    // A goes offline: its messages are lost in both directions.
    for (let i = 0; i < 3; i += 1) { b.edit(); deliver(b, a); a.inbox.length = 0; }
    for (let i = 0; i < 3; i += 1) a.edit();
    a.out.length = 0; // unsent ops are lost with the connection
    for (let i = 0; i < 2; i += 1) { b.edit(); deliver(b, a); a.inbox.length = 0; }
    // reconnect
    a.session.reconnect(server.version, server.text);
    let guard = 0;
    while ((a.out.length || b.out.length || a.inbox.length || b.inbox.length) && guard < 50) { deliver(a, b); deliver(b, a); guard += 1; }
    assert.strictEqual(a.text, server.text, `A diverged (seed ${seed})`);
    assert.strictEqual(b.text, server.text, `B diverged (seed ${seed})`);
  }
});
