/* Mergepad's text CRDT.

   A sequence of characters where every character carries an id and the id of the
   character it was inserted after. Two replicas that have seen the same set of
   operations render the same text, whatever order the operations arrived in, because
   the only thing that decides the order of two insertions at the same place is the
   pair (lamport timestamp, site id) - a total order both replicas compute the same way.

   Deletes are tombstones: the character stays, marked dead, so an insertion that was
   made after it still has something to attach to. */

export function idOf(site, counter) {
  return `${site}:${counter}`;
}

export class Replica {
  constructor(site, startClock = 0) {
    this.site = site;
    this.clock = startClock;          // lamport clock
    this.items = new Map();           // id -> { id, ch, after, ts, deleted }
    this.known = new Set();           // op ids already applied, for idempotence
    this.pending = [];                // ops applied while their anchor was missing
    this.children = new Map();        // after id (or '') -> [item ids]
    this.byAnchor = new Map();
  }

  /* ---------- local edits ---------- */

  /** Insert `text` at `index` (in visible characters). Returns the operations. */
  insert(index, text) {
    const visible = this.visibleIds();
    const after = index <= 0 ? '' : visible[Math.min(index, visible.length) - 1];
    const ops = [];
    let anchor = after;
    for (const ch of text) {
      this.clock += 1;
      const op = { type: 'insert', id: idOf(this.site, this.clock), ch, after: anchor, ts: this.clock };
      this.apply(op);
      ops.push(op);
      anchor = op.id;
    }
    return ops;
  }

  /** Delete `count` characters starting at `index`. Returns the operations. */
  remove(index, count) {
    const visible = this.visibleIds();
    const doomed = visible.slice(Math.max(0, index), Math.max(0, index) + Math.max(0, count));
    return doomed.map((id) => {
      this.clock += 1;
      const op = { type: 'delete', id, ts: this.clock };
      this.apply(op);
      return op;
    });
  }

  /** Turn a before/after pair into the smallest set of operations that explains it. */
  editFromDiff(previous, next) {
    if (previous === next) return [];
    let start = 0;
    while (start < previous.length && start < next.length && previous[start] === next[start]) start += 1;
    let endOld = previous.length;
    let endNew = next.length;
    while (endOld > start && endNew > start && previous[endOld - 1] === next[endNew - 1]) {
      endOld -= 1;
      endNew -= 1;
    }
    const removed = endOld - start;
    const inserted = next.slice(start, endNew);
    const ops = [];
    if (removed > 0) ops.push(...this.remove(start, removed));
    if (inserted.length) ops.push(...this.insert(start, inserted));
    return ops;
  }

  /* ---------- applying operations from anywhere ---------- */

  apply(op) {
    if (op.type === 'insert') {
      if (this.items.has(op.id)) return false;
      if (op.after && !this.items.has(op.after)) {
        // the anchor has not arrived yet: keep the op until it does
        this.pending.push(op);
        return false;
      }
      this.items.set(op.id, { id: op.id, ch: op.ch, after: op.after || '', ts: op.ts, deleted: false });
      const key = op.after || '';
      if (!this.byAnchor.has(key)) this.byAnchor.set(key, []);
      this.byAnchor.get(key).push(op.id);
      this.byAnchor.get(key).sort((a, b) => this.compareIds(b, a));
      this.clock = Math.max(this.clock, op.ts);
      this.drainPending();
      return true;
    }
    if (op.type === 'delete') {
      const item = this.items.get(op.id);
      if (!item) {
        this.pending.push(op);
        return false;
      }
      if (item.deleted) return false;
      item.deleted = true;
      this.clock = Math.max(this.clock, op.ts || 0);
      return true;
    }
    throw new Error(`unknown operation "${op.type}"`);
  }

  /** Order two item ids by (lamport timestamp, site id), newest first. */
  compareIds(a, b) {
    const left = this.items.get(a);
    const right = this.items.get(b);
    const leftTs = left ? left.ts : 0;
    const rightTs = right ? right.ts : 0;
    if (leftTs !== rightTs) return leftTs - rightTs;
    return String(a).localeCompare(String(b));
  }

  drainPending() {
    let moved = true;
    while (moved) {
      moved = false;
      const waiting = this.pending;
      this.pending = [];
      for (const op of waiting) {
        const before = this.items.size;
        const applied = this.applyWithoutQueue(op);
        if (applied || this.items.size !== before) moved = true;
        else this.pending.push(op);
      }
    }
  }

  applyWithoutQueue(op) {
    if (op.type === 'insert') {
      if (this.items.has(op.id)) return false;
      if (op.after && !this.items.has(op.after)) return false;
      this.items.set(op.id, { id: op.id, ch: op.ch, after: op.after || '', ts: op.ts, deleted: false });
      const key = op.after || '';
      if (!this.byAnchor.has(key)) this.byAnchor.set(key, []);
      this.byAnchor.get(key).push(op.id);
      this.byAnchor.get(key).sort((a, b) => this.compareIds(b, a));
      this.clock = Math.max(this.clock, op.ts);
      return true;
    }
    const item = this.items.get(op.id);
    if (!item) return false;
    if (item.deleted) return false;
    item.deleted = true;
    this.clock = Math.max(this.clock, op.ts || 0);
    return true;
  }

  /* ---------- reading ---------- */

  /** The visible text: a depth-first walk of the tree the insertions describe. */
  text() {
    let out = '';
    const walk = (anchor) => {
      for (const id of this.byAnchor.get(anchor) || []) {
        const item = this.items.get(id);
        if (!item) continue;
        if (!item.deleted) out += item.ch;
        walk(id);
      }
    };
    walk('');
    return out;
  }

  /** The ids of the visible characters, in reading order. */
  visibleIds() {
    const out = [];
    const walk = (anchor) => {
      for (const id of this.byAnchor.get(anchor) || []) {
        const item = this.items.get(id);
        if (!item) continue;
        if (!item.deleted) out.push(id);
        walk(id);
      }
    };
    walk('');
    return out;
  }

  stats() {
    const total = this.items.size;
    const dead = [...this.items.values()].filter((item) => item.deleted).length;
    return { characters: total - dead, tombstones: dead, operations: total, pending: this.pending.length };
  }

  /** Everything needed to rebuild this replica from nothing. */
  snapshot() {
    return [...this.items.values()].map((item) => ({
      type: 'insert', id: item.id, ch: item.ch, after: item.after, ts: item.ts,
    })).concat([...this.items.values()].filter((item) => item.deleted).map((item) => ({ type: 'delete', id: item.id })));
  }
}

/** Apply one keystroke-level change from an editor to a replica, through the hub.

    `previous` is the text the editor held before the change and `next` the text it holds
    now. If operations from the other replica arrived while the user was typing, the
    replica no longer matches what the editor shows; the second diff brings it back to
    what the person actually sees, so a merge can never silently corrupt the pane. */
export function applyEdit(replica, hub, site, previous, next) {
  const ops = replica.editFromDiff(previous, next);
  hub.publish(site, ops);
  if (replica.text() !== next) {
    const repair = replica.editFromDiff(replica.text(), next);
    hub.publish(site, repair);
    ops.push(...repair);
  }
  return ops;
}

/** A hub that keeps the operations and hands them to every replica. */
export class Hub {
  constructor() {
    this.log = [];
    this.replicas = new Map();
  }

  add(replica) {
    this.replicas.set(replica.site, replica);
    return replica;
  }

  /** Record operations from one replica and deliver them to the others. */
  publish(from, ops) {
    for (const op of ops) {
      this.log.push(op);
      for (const replica of this.replicas.values()) {
        if (replica.site === from) continue;
        replica.apply(op);
      }
    }
    return this.log.length;
  }
}
