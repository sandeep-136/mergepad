# Mergepad

Two editors, one text. Each pane is a replica of the same document with its own clock and its own operation log; they merge character by character, with no server, no locking and no "last write wins".

Live: https://sandeep-136.github.io/mergepad/

## What it is

A text CRDT — a replicated growable array — written in plain JavaScript, with a page that makes it visible: type in either pane, watch the other catch up, and read the operation log underneath. Two tabs of the page also merge through a broadcast channel, so the same document can be edited from two windows on one device.

## How it works

- **Every character has an identity.** An insertion is not "put an l at index 2", it is "put this l after that e". Positions are relative to a character that already exists, so an edit elsewhere never moves it.
- **Two insertions in the same place** are ordered by the pair (lamport timestamp, replica id). Both replicas compute that pair the same way, so they agree on the order without coordinating.
- **Deletes are tombstones.** The character stays in the structure, marked dead, because an insertion made after it still needs an anchor. The page shows each replica's tombstone count rather than hiding the cost.
- **Operations may arrive in any order.** One that arrives before the character it attaches to waits in a pending list and lands when the anchor appears. Applying the same operation twice changes nothing.
- **Typing becomes operations by diffing.** On each keystroke the page compares the editor with the replica, finds the changed span, and emits the smallest set of inserts and deletes that explains it. If operations from the other replica arrived mid-keystroke, a second diff brings the replica back to what the person actually sees, so a merge cannot silently corrupt a pane.

## Tests

17 tests, no browser needed (`node --test tests/crdt.test.mjs`):

- text building, insertion in the middle, deletion, tombstones counted
- `editFromDiff` producing the smallest edit for an insertion, a deletion and a replacement, and nothing for an unchanged text
- idempotence: applying the same operation twice changes nothing
- an operation that arrives before its anchor waits and then lands in the right place
- two replicas exchanging operations converge; two insertions at the same place converge; a delete on one and an insert on the other converge
- order independence: a fresh replica fed the log backwards, or shuffled twenty times, rebuilds the same text
- a snapshot rebuilds a replica exactly
- 30 rounds of random edits from two replicas with random sync points, plus a shuffled replay each round
- 40 rounds of two people typing at once through the editor path, which is the case that used to corrupt the pane

## Limits

No network transport, so a second device would need something this page does not have. No accounts, presence, cursors or cross-replica undo. No compaction: every character ever typed stays until a pass that this page does not run.

## Layout

```
index.html   the two panes, the log and the explanation
crdt.js      the replica, the hub, and the editor-to-operations path
app.js       page wiring, local storage, the broadcast channel
tests/       the convergence tests
```

A project by Sandeep Sagar
