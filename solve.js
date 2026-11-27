const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

function tokenize(text) {
  const starts = [];
  const ends = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) {
      starts.push(pos);
      ends.push(text.length);
      break;
    }
    starts.push(pos);
    ends.push(nl + 1);
    pos = nl + 1;
  }
  return { starts: Int32Array.from(starts), ends: Int32Array.from(ends) };
}

function intern(text, lines, table) {
  const ids = new Uint32Array(lines.starts.length);
  for (let i = 0; i < ids.length; i++) {
    const key = text.slice(lines.starts[i], lines.ends[i]);
    let id = table.get(key);
    if (id === undefined) {
      id = table.size;
      table.set(key, id);
    }
    ids[i] = id;
  }
  return ids;
}

function pushRun(kinds, counts, kind, count) {
  if (count <= 0) return;
  const last = kinds.length - 1;
  if (last >= 0 && kinds[last] === kind) counts[last] += count;
  else {
    kinds.push(kind);
    counts.push(count);
  }
}

function middleRuns(a, aStart, n, b, bStart, m) {
  if (n === 0) return m === 0 ? [[], []] : [[INSERT], [m]];
  if (m === 0) return [[DELETE], [n]];

  let history = new Int32Array(16);
  let d0 = 0;
  while (d0 < n && d0 < m && a[aStart + d0] === b[bStart + d0]) d0++;
  history[0] = d0;
  if (d0 === n && d0 === m) return [[KEEP], [d0]];

  let distance = 0;
  let found = false;
  for (let d = 1; d <= n + m; d++) {
    const base = d * (d + 1) / 2;
    const end = base + d + 1;
    if (end > history.length) {
      let size = history.length;
      while (size < end) size *= 2;
      const grown = new Int32Array(size);
      grown.set(history);
      history = grown;
    }
    history.fill(-1, base, end);
    const prev = (d - 1) * d / 2;
    for (let i = 0, k = -d; i <= d; i++, k += 2) {
      let xDel = -1;
      let xIns = -1;
      if (i > 0) {
        const x0 = history[prev + i - 1];
        if (x0 >= 0 && x0 < n) xDel = x0 + 1;
      }
      if (i < d) {
        const x0 = history[prev + i];
        if (x0 >= 0 && x0 - k - 1 < m) xIns = x0;
      }
      if (xDel < 0 && xIns < 0) continue;
      let x = xDel >= xIns ? xDel : xIns;
      let y = x - k;
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x++;
        y++;
      }
      history[base + i] = x;
      if (x === n && y === m) {
        distance = d;
        found = true;
        break;
      }
    }
    if (found) break;
  }
  if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');

  const reverseKinds = [];
  const reverseCounts = [];
  let x = n;
  let k = n - m;
  for (let d = distance; d > 0; d--) {
    const i = (k + d) / 2;
    const prev = (d - 1) * d / 2;
    let xDel = -1;
    let xIns = -1;
    if (i > 0) {
      const x0 = history[prev + i - 1];
      if (x0 >= 0 && x0 < n) xDel = x0 + 1;
    }
    if (i < d) {
      const x0 = history[prev + i];
      if (x0 >= 0 && x0 - k - 1 < m) xIns = x0;
    }
    const isDelete = xDel >= xIns;
    const xAfter = isDelete ? xDel : xIns;
    pushRun(reverseKinds, reverseCounts, KEEP, x - xAfter);
    pushRun(reverseKinds, reverseCounts, isDelete ? DELETE : INSERT, 1);
    if (isDelete) {
      k--;
      x = history[prev + i - 1];
    } else {
      k++;
      x = history[prev + i];
    }
  }
  pushRun(reverseKinds, reverseCounts, KEEP, history[0]);

  const kinds = [];
  const counts = [];
  for (let i = reverseKinds.length - 1; i >= 0; i--) {
    pushRun(kinds, counts, reverseKinds[i], reverseCounts[i]);
  }
  return [kinds, counts];
}

function lineText(op, text, lines, index, out) {
  const start = lines.starts[index];
  const end = lines.ends[index];
  out.push(op, text.slice(start, end));
  if (text.charCodeAt(end - 1) !== 10) out.push('\n%\n');
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  const oldLines = tokenize(oldText);
  const newLines = tokenize(newText);
  const n = oldLines.starts.length;
  const m = newLines.starts.length;
  const table = new Map();
  const oldIds = intern(oldText, oldLines, table);
  const newIds = intern(newText, newLines, table);

  let prefix = 0;
  while (prefix < n && prefix < m && oldIds[prefix] === newIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && oldIds[n - suffix - 1] === newIds[m - suffix - 1]) suffix++;

  const [middleKinds, middleCounts] = middleRuns(oldIds, prefix, n - prefix - suffix, newIds, prefix, m - prefix - suffix);
  const kinds = [];
  const counts = [];
  if (prefix) pushRun(kinds, counts, KEEP, prefix);
  for (let i = 0; i < middleKinds.length; i++) pushRun(kinds, counts, middleKinds[i], middleCounts[i]);
  if (suffix) pushRun(kinds, counts, KEEP, suffix);

  const changes = [];
  let oldPos = 0;
  let newPos = 0;
  let deleted = 0;
  let inserted = 0;
  let active = null;
  for (let r = 0; r < kinds.length; r++) {
    const kind = kinds[r];
    const count = counts[r];
    if (kind === KEEP) {
      oldPos += count;
      newPos += count;
      active = null;
    } else {
      if (active === null) {
        active = { o: oldPos, p: newPos, dels: 0, ins: 0 };
        changes.push(active);
      }
      if (kind === DELETE) {
        active.dels += count;
        oldPos += count;
        deleted += count;
      } else {
        active.ins += count;
        newPos += count;
        inserted += count;
      }
    }
  }

  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) lineText('=', oldText, oldLines, at, out);
      for (let j = 0; j < c.dels; j++) lineText('-', oldText, oldLines, c.o + j, out);
      for (let j = 0; j < c.ins; j++) lineText('+', newText, newLines, c.p + j, out);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) lineText('=', oldText, oldLines, at, out);
  }
  return out.join('');
}
