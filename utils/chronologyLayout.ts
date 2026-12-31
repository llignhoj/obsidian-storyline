/**
 * Chronology layout: pure functions, no Obsidian imports, so they can be
 * tested on their own.
 *
 * Rows come from rules between cards, never from hand-placed positions:
 *   - within a column, each card is below the one before it (hard);
 *   - John's placements: a card happened before, after or together with a
 *     card in another column (hard; one that can't be met is reported);
 *   - a scene shared by two columns sits level in both (soft: dropped, and
 *     drawn as a diagonal, when it would contradict the rules above).
 * "Together" and shared scenes merge cards onto one row. Shared scenes are
 * tried in a fixed order (the longest list first, then the others; within a
 * column, its longest run that already goes downwards first), and a merge
 * that would create a cycle is skipped. Each row group then takes the
 * highest row its rules allow (longest path).
 *
 * Columns: the longest list goes in the middle and the others are arranged
 * around it in whichever order gives the fewest crossing join lines. Ties go
 * to the order the people are listed in the file. Same input, same picture.
 */

export type PlaceRel = 'before' | 'after' | 'with';

export interface PlaceRule {
    person: string;
    scene: string;
    rel: PlaceRel;
    otherPerson: string;
    otherScene: string;
}

export interface TimelineInput {
    person: string;
    ids: string[];
}

export interface LayoutCell {
    person: string;
    id: string;
    /** Position in the person's list (first occurrences only). */
    index: number;
    row: number;
}

export interface LayoutJoin {
    id: string;
    fromCol: number;
    fromRow: number;
    toCol: number;
    toRow: number;
}

export interface ChronologyLayout {
    /** People left to right. */
    columns: string[];
    anchor: string | null;
    rowCount: number;
    cells: LayoutCell[];
    joins: LayoutJoin[];
    crossings: number;
    /** Placements that couldn't be met (missing card or contradiction). */
    rejected: { rule: PlaceRule; reason: string }[];
}

/** First occurrence only; duplicates are reported by the checks, not drawn. */
function unique(ids: string[]): string[] {
    const seen = new Set<string>();
    return ids.filter(id => (seen.has(id) ? false : (seen.add(id), true)));
}

const key = (person: string, id: string) => `${person}\u0000${id}`;

export function computeRows(timelines: TimelineInput[], rules: PlaceRule[] = []): {
    rows: Map<string, number>; anchor: string | null; rejected: { rule: PlaceRule; reason: string }[];
} {
    const lists = timelines.map(t => ({ person: t.person, ids: unique(t.ids) }));
    const rejected: { rule: PlaceRule; reason: string }[] = [];
    const cells: string[] = [];
    for (const l of lists) for (const id of l.ids) cells.push(key(l.person, id));
    const n = cells.length;
    const idx = new Map(cells.map((c, i) => [c, i]));
    if (lists.length === 0) return { rows: new Map(), anchor: null, rejected };

    // Union-find over cells, with "less than" edges between groups.
    const parent = cells.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const out = new Map<number, Set<number>>(); // group -> groups below it (by root, rebuilt on demand)
    const edges: [number, number][] = []; // cell a above cell b

    const groupEdges = (): Map<number, Set<number>> => {
        out.clear();
        for (const [a, b] of edges) {
            const ra = find(a), rb = find(b);
            if (!out.has(ra)) out.set(ra, new Set());
            out.get(ra)!.add(rb);
        }
        return out;
    };
    const reaches = (from: number, to: number): boolean => {
        const g = groupEdges();
        const seen = new Set<number>([from]);
        const stack = [from];
        while (stack.length) {
            const x = stack.pop()!;
            if (x === to) return true;
            for (const y of g.get(x) ?? []) if (!seen.has(y)) { seen.add(y); stack.push(y); }
        }
        return false;
    };
    const canMerge = (a: number, b: number): boolean => {
        const ra = find(a), rb = find(b);
        if (ra === rb) return true;
        return !reaches(ra, rb) && !reaches(rb, ra);
    };
    const merge = (a: number, b: number) => { parent[find(a)] = find(b); };
    const canOrder = (above: number, below: number): boolean => {
        const ra = find(above), rb = find(below);
        return ra !== rb && !reaches(rb, ra);
    };

    // 1. Each column's own order.
    for (const l of lists) {
        for (let k = 0; k + 1 < l.ids.length; k++) {
            edges.push([idx.get(key(l.person, l.ids[k]))!, idx.get(key(l.person, l.ids[k + 1]))!]);
        }
    }

    // 2. John's placements: before/after first, then together.
    const resolve = (r: PlaceRule): [number, number] | null => {
        const a = idx.get(key(r.person, r.scene)), b = idx.get(key(r.otherPerson, r.otherScene));
        if (a === undefined || b === undefined) {
            rejected.push({ rule: r, reason: 'one of the scenes is not in that timeline' });
            return null;
        }
        return [a, b];
    };
    for (const r of rules.filter(x => x.rel !== 'with')) {
        const pair = resolve(r);
        if (!pair) continue;
        const [a, b] = pair;
        const [above, below] = r.rel === 'before' ? [a, b] : [b, a];
        if (canOrder(above, below)) edges.push([above, below]);
        else rejected.push({ rule: r, reason: 'it contradicts the timelines or another placement' });
    }
    for (const r of rules.filter(x => x.rel === 'with')) {
        const pair = resolve(r);
        if (!pair) continue;
        if (canMerge(pair[0], pair[1])) merge(pair[0], pair[1]);
        else rejected.push({ rule: r, reason: 'it contradicts the timelines or another placement' });
    }

    // Longest path over groups: each group's row.
    const levels = (): Map<number, number> => {
        const g = groupEdges();
        const roots = Array.from(new Set(cells.map((_, i) => find(i))));
        const indeg = new Map<number, number>(roots.map(r => [r, 0]));
        for (const [, s] of g) for (const y of s) indeg.set(y, (indeg.get(y) ?? 0) + 1);
        const level = new Map<number, number>(roots.map(r => [r, 0]));
        const queue = roots.filter(r => indeg.get(r) === 0);
        while (queue.length) {
            const x = queue.shift()!;
            for (const y of g.get(x) ?? []) {
                level.set(y, Math.max(level.get(y)!, level.get(x)! + 1));
                indeg.set(y, indeg.get(y)! - 1);
                if (indeg.get(y) === 0) queue.push(y);
            }
        }
        return level;
    };

    // 3. Shared scenes level where possible: longest list first, then the
    // rest. Within a column, first try the largest set of shared scenes whose
    // current rows go downwards in the column's order (longest increasing
    // run), then the others; a merge that would create a cycle is skipped.
    const order = lists
        .map((l, i) => ({ l, i }))
        .sort((a, b) => (b.l.ids.length - a.l.ids.length) || (a.i - b.i))
        .map(x => x.l);
    const anchor = order[0].person;
    const firstCell = new Map<string, number>();
    for (const l of order) {
        const shared = l.ids
            .map((id, k) => ({ id, k, f: firstCell.get(id) }))
            .filter((x): x is { id: string; k: number; f: number } => x.f !== undefined);
        if (shared.length) {
            const lv = levels();
            const vals = shared.map(x => lv.get(find(x.f)) ?? 0);
            const len = vals.map(() => 1), prev = vals.map(() => -1);
            for (let i = 0; i < vals.length; i++) {
                for (let j = 0; j < i; j++) {
                    if (vals[j] < vals[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
                }
            }
            let end = -1;
            for (let i = 0; i < vals.length; i++) if (end < 0 || len[i] > len[end]) end = i;
            const inRun = new Set<number>();
            for (let i = end; i >= 0; i = prev[i]) inRun.add(i);
            const tries = [...shared.filter((_, i) => inRun.has(i)), ...shared.filter((_, i) => !inRun.has(i))];
            for (const x of tries) {
                const c = idx.get(key(l.person, x.id))!;
                if (canMerge(x.f, c)) merge(x.f, c);
            }
        }
        for (const id of l.ids) if (!firstCell.has(id)) firstCell.set(id, idx.get(key(l.person, id))!);
    }

    // 4. Rows.
    const level = levels();
    const rows = new Map<string, number>();
    for (let i = 0; i < n; i++) rows.set(cells[i], level.get(find(i)) ?? 0);
    return { rows, anchor, rejected };
}

interface Seg { x1: number; y1: number; x2: number; y2: number; id: string }

function segmentsFor(columns: string[], cellsByPerson: Map<string, Map<string, number>>): Seg[] {
    const segs: Seg[] = [];
    const ids = new Set<string>();
    for (const m of cellsByPerson.values()) for (const id of m.keys()) ids.add(id);
    for (const id of ids) {
        const occ: { x: number; y: number }[] = [];
        columns.forEach((p, x) => {
            const y = cellsByPerson.get(p)?.get(id);
            if (y !== undefined) occ.push({ x, y });
        });
        for (let i = 0; i + 1 < occ.length; i++) {
            segs.push({ x1: occ[i].x, y1: occ[i].y, x2: occ[i + 1].x, y2: occ[i + 1].y, id });
        }
    }
    return segs;
}

function yAt(s: Seg, x: number): number {
    return s.y1 + (s.y2 - s.y1) * (x - s.x1) / (s.x2 - s.x1);
}

export function countCrossings(segs: Seg[]): number {
    let n = 0;
    for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
            const a = segs[i], b = segs[j];
            const lo = Math.max(a.x1, b.x1), hi = Math.min(a.x2, b.x2);
            if (lo >= hi) continue;
            const d1 = yAt(a, lo) - yAt(b, lo);
            const d2 = yAt(a, hi) - yAt(b, hi);
            if (d1 * d2 < 0) n++;
        }
    }
    return n;
}

function permutations<T>(items: T[]): T[][] {
    if (items.length <= 1) return [items.slice()];
    const out: T[][] = [];
    items.forEach((item, i) => {
        const rest = items.slice(0, i).concat(items.slice(i + 1));
        for (const p of permutations(rest)) out.push([item, ...p]);
    });
    return out;
}

/**
 * `pinLeft`: a column that always goes first (the Reader). The others are
 * arranged as usual, around the longest of them, for the fewest crossings.
 */
export function layoutChronology(timelines: TimelineInput[], rules: PlaceRule[] = [], pinLeft?: string): ChronologyLayout {
    const { rows, anchor, rejected } = computeRows(timelines, rules);
    const cellsByPerson = new Map<string, Map<string, number>>();
    for (const t of timelines) {
        const ys = new Map<string, number>();
        for (const id of unique(t.ids)) ys.set(id, rows.get(key(t.person, id))!);
        cellsByPerson.set(t.person, ys);
    }

    const all = timelines.map(t => t.person);
    const pinned = pinLeft && all.includes(pinLeft) ? pinLeft : null;
    const people = all.filter(p => p !== pinned);
    const head = pinned ? [pinned] : [];
    // The middle column: the longest one that isn't pinned.
    const len = new Map(timelines.map(t => [t.person, unique(t.ids).length] as const));
    const middle = anchor && anchor !== pinned ? anchor
        : people.slice().sort((a, b) => (len.get(b) ?? 0) - (len.get(a) ?? 0))[0] ?? null;
    let columns = head.concat(people);
    let best = Infinity;
    if (middle && people.length > 1) {
        const others = people.filter(p => p !== middle);
        const k = people.length;
        const mids = Array.from(new Set([Math.floor((k - 1) / 2), Math.ceil((k - 1) / 2)]));
        const perms = others.length <= 7 ? permutations(others) : [others];
        for (const perm of perms) {
            for (const m of mids) {
                const arr = head.concat(perm.slice(0, m), [middle], perm.slice(m));
                const c = countCrossings(segmentsFor(arr, cellsByPerson));
                if (c < best) { best = c; columns = arr; }
            }
        }
    } else {
        best = countCrossings(segmentsFor(columns, cellsByPerson));
    }

    const cells: LayoutCell[] = [];
    let rowCount = 0;
    for (const t of timelines) {
        const ys = cellsByPerson.get(t.person)!;
        unique(t.ids).forEach((id, index) => {
            const row = ys.get(id)!;
            rowCount = Math.max(rowCount, row + 1);
            cells.push({ person: t.person, id, index, row });
        });
    }
    const joins: LayoutJoin[] = segmentsFor(columns, cellsByPerson).map(s => ({
        id: s.id, fromCol: s.x1, fromRow: s.y1, toCol: s.x2, toRow: s.y2,
    }));
    return { columns, anchor, rowCount, cells, joins, crossings: Number.isFinite(best) ? best : 0, rejected };
}

/** Pairs of shared scenes two people live in opposite orders. */
export function orderCrossings(a: string[], b: string[]): [string, string][] {
    const ua = unique(a), ub = unique(b);
    const posB = new Map(ub.map((id, i) => [id, i]));
    const shared = ua.filter(id => posB.has(id));
    const out: [string, string][] = [];
    for (let i = 0; i < shared.length; i++) {
        for (let j = i + 1; j < shared.length; j++) {
            if (posB.get(shared[i])! > posB.get(shared[j])!) out.push([shared[i], shared[j]]);
        }
    }
    return out;
}

/**
 * Entries that break the list's agreement with a reference order: the ones
 * outside a longest increasing subsequence of reference positions. Entries
 * missing from the reference are ignored.
 */
export function outOfOrder(list: string[], reference: string[]): string[] {
    const pos = new Map(reference.map((id, i) => [id, i]));
    const seq = unique(list).filter(id => pos.has(id));
    const vals = seq.map(id => pos.get(id)!);
    const n = vals.length;
    const len = new Array<number>(n).fill(1);
    const prev = new Array<number>(n).fill(-1);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < i; j++) {
            if (vals[j] < vals[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
        }
    }
    let end = -1;
    for (let i = 0; i < n; i++) if (end < 0 || len[i] > len[end]) end = i;
    const keep = new Set<number>();
    for (let i = end; i >= 0; i = prev[i]) keep.add(i);
    return seq.filter((_, i) => !keep.has(i));
}
