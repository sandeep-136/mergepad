/* Tests for the text CRDT: the order it produces, and whether two replicas that have
   seen the same operations agree no matter what order they arrived in. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Replica, Hub } from '../crdt.js';

test('typing at the end builds the text', () => {
  const a = new Replica('A');
  a.insert(0, 'hello');
  assert.equal(a.text(), 'hello');
});

test('typing in the middle lands where it was typed', () => {
  const a = new Replica('A');
  a.insert(0, 'ac');
  a.insert(1, 'b');
  assert.equal(a.text(), 'abc');
  a.insert(0, 'z');
  assert.equal(a.text(), 'zabc');
});

test('deleting removes exactly the characters asked for', () => {
  const a = new Replica('A');
  a.insert(0, 'abcdef');
  a.remove(1, 2);
  assert.equal(a.text(), 'adef');
});

test('a delete leaves a tombstone behind', () => {
  const a = new Replica('A');
  a.insert(0, 'abc');
  a.remove(1, 1);
  const stats = a.stats();
  assert.equal(stats.characters, 2);
  assert.equal(stats.tombstones, 1);
});

test('editFromDiff turns a change into the smallest edit', () => {
  const a = new Replica('A');
  a.insert(0, 'the cat sat');
  const before = a.text();
  const ops = a.editFromDiff(before, 'the cat sat down');
  assert.equal(ops.length, 5, 'five insertions, no deletions');
  assert.equal(a.text(), 'the cat sat down');

  const more = a.editFromDiff(a.text(), 'the dog sat down');
  assert.equal(more.filter((op) => op.type === 'delete').length, 3);
  assert.equal(a.text(), 'the dog sat down');
});

test('an unchanged text produces no operations', () => {
  const a = new Replica('A');
  a.insert(0, 'same');
  assert.deepEqual(a.editFromDiff('same', 'same'), []);
});

test('applying the same operation twice changes nothing', () => {
  const a = new Replica('A');
  const ops = a.insert(0, 'abc');
  for (const op of ops) assert.equal(a.apply(op), false, 'already known');
  assert.equal(a.text(), 'abc');
});

test('an operation that arrives before its anchor waits, then lands in the right place', () => {
  const a = new Replica('A');
  const b = new Replica('B');
  const first = a.insert(0, 'xy');
  const second = a.insert(2, 'Z');
  b.apply(first[0]);
  b.apply(second[0]);                       // anchor missing
  assert.equal(b.text(), 'x');
  assert.equal(b.stats().pending, 1);
  b.apply(first[1]);
  assert.equal(b.text(), 'xyZ');
  assert.equal(b.stats().pending, 0);
});

test('two replicas that exchange operations agree', () => {
  const a = new Replica('A');
  const b = new Replica('B');
  const hub = new Hub();
  hub.add(a);
  hub.add(b);
  hub.publish('A', a.insert(0, 'hello '));
  hub.publish('B', b.insert(6, 'world'));
  assert.equal(a.text(), 'hello world');
  assert.equal(b.text(), 'hello world');
});

test('two insertions at the same place converge to the same text', () => {
  const a = new Replica('A');
  const b = new Replica('B');
  const base = a.insert(0, 'ab');
  b.apply(base[0]); b.apply(base[1]);
  const fromA = a.insert(1, 'A');
  const fromB = b.insert(1, 'B');
  for (const op of fromB) a.apply(op);
  for (const op of fromA) b.apply(op);
  assert.equal(a.text(), b.text());
  assert.equal(a.text().length, 4);
  assert.ok(a.text().includes('A') && a.text().includes('B'));
});

test('a delete on one replica and an insert on another converge', () => {
  const a = new Replica('A');
  const b = new Replica('B');
  const base = a.insert(0, 'abc');
  for (const op of base) b.apply(op);
  const del = a.remove(1, 1);
  const ins = b.insert(3, 'd');
  for (const op of del) b.apply(op);
  for (const op of ins) a.apply(op);
  assert.equal(a.text(), 'acd');
  assert.equal(b.text(), 'acd');
});

test('the order does not depend on which replica asks, or on the order the ops arrive', () => {
  const a = new Replica('A');
  const b = new Replica('B');
  const base = a.insert(0, 'x');
  b.apply(base[0]);
  const ops = [...a.insert(1, '1'), ...b.insert(1, '2'), ...a.insert(1, '3')];
  const forwards = new Replica('C');
  for (const op of [...base, ...ops]) forwards.apply(op);
  const backwards = new Replica('D');
  for (const op of [...ops].reverse().concat(base)) backwards.apply(op);
  for (const op of [...base, ...ops]) { a.apply(op); b.apply(op); }
  assert.equal(forwards.text(), backwards.text());
  assert.equal(a.text(), forwards.text());
  assert.equal(b.text(), forwards.text());
});

test('a shuffled log rebuilds the same document', () => {
  const a = new Replica('A');
  const ops = [];
  ops.push(...a.insert(0, 'the quick brown fox'));
  ops.push(...a.insert(4, 'very '));
  ops.push(...a.remove(0, 4));
  const text = a.text();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const shuffled = ops.slice().sort(() => Math.random() - 0.5);
    const fresh = new Replica('Z');
    for (const op of shuffled) fresh.apply(op);
    assert.equal(fresh.text(), text, `attempt ${attempt}`);
  }
});

test('a snapshot rebuilds a replica exactly', () => {
  const a = new Replica('A');
  a.insert(0, 'hello world');
  a.remove(5, 1);
  const snapshot = a.snapshot();
  const fresh = new Replica('Z');
  for (const op of snapshot) fresh.apply(op);
  assert.equal(fresh.text(), a.text());
});

test('two replicas making random edits and syncing at random times always agree', () => {
  for (let round = 0; round < 30; round += 1) {
    const a = new Replica('A');
    const b = new Replica('B');
    const log = [];
    let textA = '';
    let textB = '';
    for (let step = 0; step < 40; step += 1) {
      const who = Math.random() < 0.5 ? a : b;
      const current = who.text();
      const at = Math.floor(Math.random() * (current.length + 1));
      const action = Math.random();
      let ops = [];
      if (action < 0.6 || current.length === 0) {
        const chunk = 'xyz'.slice(0, 1 + Math.floor(Math.random() * 3));
        ops = who.insert(at, chunk);
      } else {
        const count = 1 + Math.floor(Math.random() * Math.min(3, current.length - at));
        ops = who.remove(at, count);
      }
      log.push(...ops);
      // sync some of the time: between syncs the two replicas are allowed to differ
      if (Math.random() < 0.4) {
        for (const op of log) { a.apply(op); b.apply(op); }
        assert.equal(a.text(), b.text(), `round ${round} step ${step} after a sync`);
      }
      textA = a.text();
      textB = b.text();
    }
    for (const op of log) { a.apply(op); b.apply(op); }
    assert.equal(a.text(), b.text(), `round ${round} final`);
    // and a replica fed the same log in a random order lands on the same text
    const shuffled = new Replica('S');
    for (const op of log.slice().sort(() => Math.random() - 0.5)) shuffled.apply(op);
    assert.equal(shuffled.text(), a.text(), `round ${round} replay`);
    void textA; void textB;
  }
});

test('the hub keeps a log and delivers to every replica', () => {
  const hub = new Hub();
  const a = hub.add(new Replica('A'));
  const b = hub.add(new Replica('B'));
  hub.publish('A', a.insert(0, 'one'));
  hub.publish('B', b.insert(3, ' two'));
  assert.equal(hub.log.length, 7, "three characters from A and four from B");
  assert.equal(a.text(), 'one two');
  assert.equal(b.text(), 'one two');
});

test('two people typing at once, each through the editor path, end up with the same text', async () => {
  const { applyEdit } = await import('../crdt.js');
  for (let round = 0; round < 40; round += 1) {
    const hub = new Hub();
    const a = hub.add(new Replica('A'));
    const b = hub.add(new Replica('B'));
    hub.publish('A', a.insert(0, 'shared line'));
    let shownA = a.text();
    let shownB = b.text();
    for (let step = 0; step < 12; step += 1) {
      // A appends a letter; B deletes from the front or appends, without syncing first
      const nextA = shownA + 'a';
      applyEdit(a, hub, 'A', shownA, nextA);
      shownA = a.text();
      const nextB = shownB.length > 2 && Math.random() < 0.5 ? shownB.slice(1) : shownB + 'b';
      applyEdit(b, hub, 'B', shownB, nextB);
      shownB = b.text();
    }
    for (const op of hub.log) { a.apply(op); b.apply(op); }
    assert.equal(a.text(), b.text(), `round ${round}`);
    assert.ok(a.text().length > 0);
  }
});
