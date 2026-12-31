/* Mergepad — the page. Two replicas, one hub, one broadcast channel for other tabs. */
import { Replica, Hub, applyEdit } from './crdt.js';

const STORAGE_KEY = 'mergepad.log.v1';
const hub = new Hub();
const a = hub.add(new Replica('A'));
const b = hub.add(new Replica('B'));
const editors = { A: document.getElementById('editor-a'), B: document.getElementById('editor-b') };
const known = { A: '', B: '' };
let channel = null;
let syncTimer = null;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(hub.log));
  } catch (error) {
    /* storage may be full or blocked; the session still works */
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    for (const op of JSON.parse(raw)) {
      hub.publish('restore', [op]);
      for (const replica of hub.replicas.values()) replica.apply(op);
    }
  } catch (error) {
    /* a broken snapshot should not stop the page */
  }
}

function statsOf(replica) {
  const stats = replica.stats();
  return `${stats.characters} chars · ${stats.tombstones} tombstones · clock ${replica.clock}`;
}

function renderOps() {
  const list = document.getElementById('ops');
  list.replaceChildren();
  const recent = hub.log.slice(-10);
  if (!recent.length) {
    list.append(el('li', 'op-empty', 'Nothing yet. Type in either pane.'));
    return;
  }
  for (const op of recent) {
    const item = el('li', `op op-${op.type}`);
    item.append(el('span', 'op-site', String(op.id).split(':')[0]));
    item.append(el('span', 'op-kind', op.type));
    item.append(el('span', 'op-what', op.type === 'insert' ? JSON.stringify(op.ch) : 'tombstone'));
    item.append(el('span', 'op-ts', `ts ${op.ts}`));
    list.append(item);
  }
}

function render() {
  for (const site of ['A', 'B']) {
    const replica = site === 'A' ? a : b;
    const text = replica.text();
    const editor = editors[site];
    if (document.activeElement !== editor) {
      if (editor.value !== text) editor.value = text;
      known[site] = text;
    }
    document.getElementById(`stats-${site.toLowerCase()}`).textContent = statsOf(replica);
  }
  const same = a.text() === b.text();
  const node = document.getElementById('converged');
  node.textContent = same
    ? 'Both replicas hold the same text.'
    : 'The replicas differ until the next sync.';
  node.className = `converged ${same ? 'ok' : 'waiting'}`;
  document.getElementById('headline').textContent =
    `${hub.log.length} operations · ${a.text().length} characters · ${a.stats().tombstones} tombstones`;
  renderOps();
}

function syncNow() {
  // every operation in the log, delivered to both replicas: idempotent, so this is safe
  for (const op of hub.log) {
    a.apply(op);
    b.apply(op);
  }
  render();
}

function broadcast(ops) {
  if (!channel) return;
  try {
    channel.postMessage({ ops });
  } catch (error) {
    /* the channel can be closed by the browser */
  }
}

function localEdit(site, ops) {
  if (!ops.length) return;
  hub.publish(site, ops);
  save();
  broadcast(ops);
  render();
}

function wire(site) {
  const editor = editors[site];
  const replica = site === 'A' ? a : b;
  known[site] = replica.text();
  editor.addEventListener('input', () => {
    const next = editor.value;
    const ops = applyEdit(replica, hub, site, known[site], next);
    known[site] = replica.text();
    localEdit(site, ops);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 250);
  });
}

function reset() {
  try { localStorage.removeItem(STORAGE_KEY); } catch (error) { /* ignore */ }
  for (const replica of hub.replicas.values()) {
    replica.items.clear();
    replica.byAnchor.clear();
    replica.pending = [];
    replica.clock = 0;
  }
  hub.log.length = 0;
  known.A = '';
  known.B = '';
  editors.A.value = '';
  editors.B.value = '';
  render();
}

function startChannel() {
  if (typeof BroadcastChannel !== 'function') return;
  channel = new BroadcastChannel('mergepad');
  channel.onmessage = (event) => {
    const ops = (event.data && event.data.ops) || [];
    if (!ops.length) return;
    for (const op of ops) hub.log.push(op);
    syncNow();
    save();
  };
}

function init() {
  load();
  wire('A');
  wire('B');
  document.getElementById('sync').addEventListener('click', () => { syncNow(); save(); });
  document.getElementById('reset').addEventListener('click', reset);
  startChannel();
  if (!hub.log.length) {
    const seed = 'Mergepad keeps two copies of this text.\n\nType in either pane: each keystroke becomes an operation, and the other copy catches up a moment later.';
    const ops = a.insert(0, seed);
    localEdit('A', ops);
  }
  syncNow();
  render();
}

document.addEventListener('DOMContentLoaded', init);
