import type { ChronologyLink } from '../services/ChronologyManifest';

/**
 * Chronology links, evaluated one person at a time.
 *
 * A link joins two scenes (or starts at one and stays open) for the people
 * it lists. Each person's range is worked out from *their own* order, so the
 * same link can span different stretches, or be wrong, in different columns.
 */

/** One link as it falls in one person's timeline. Indexes are positions in that person's list. */
export interface LinkSpan {
    /** Index into data.links. */
    linkIndex: number;
    link: ChronologyLink;
    start: number;
    end: number;
    /** No end scene: runs to the end of the timeline. */
    open: boolean;
    /** The end scene comes before the start scene in this person's order. */
    reversed: boolean;
    /** 0 = nearest the column; nested links get higher tracks, further out. */
    track: number;
}

export type LinkProblemKind = 'missing-start' | 'missing-end';

export interface LinkProblem {
    linkIndex: number;
    link: ChronologyLink;
    person: string;
    kind: LinkProblemKind;
}

/** The spans of every link that lists `person`, with tracks assigned, plus anything that can't be drawn. */
export function linkSpansFor(person: string, ids: string[], links: ChronologyLink[]): { spans: LinkSpan[]; problems: LinkProblem[] } {
    const spans: LinkSpan[] = [];
    const problems: LinkProblem[] = [];
    links.forEach((link, linkIndex) => {
        if (!link.people.includes(person)) return;
        const start = ids.indexOf(link.from);
        if (start < 0) { problems.push({ linkIndex, link, person, kind: 'missing-start' }); return; }
        const open = !link.to;
        const end = open ? Math.max(start, ids.length - 1) : ids.indexOf(link.to!);
        if (end < 0) { problems.push({ linkIndex, link, person, kind: 'missing-end' }); return; }
        // A closed link covers the stretch between its scenes whichever way round they come:
        // with time travel, people can live a pair in opposite orders.
        const reversed = end < start;
        spans.push({ linkIndex, link, start: Math.min(start, end), end: Math.max(start, end), open, reversed, track: 0 });
    });
    assignTracks(spans);
    return { spans, problems };
}

/**
 * Give each span a track so nothing draws over anything else:
 * a span sits outside every span it contains, and spans that share any row
 * (including an end card) never share a track. Deterministic: shortest
 * first, then earliest start, then file order.
 */
export function assignTracks(spans: LinkSpan[]): void {
    const order = spans.slice().sort((a, b) =>
        (a.end - a.start) - (b.end - b.start) || a.start - b.start || a.linkIndex - b.linkIndex);
    const done: LinkSpan[] = [];
    for (const s of order) {
        let min = 0;
        const taken = new Set<number>();
        for (const d of done) {
            if (d.start > s.end || s.start > d.end) continue;
            taken.add(d.track);
            if (contains(s, d)) min = Math.max(min, d.track + 1);
        }
        let t = min;
        while (taken.has(t)) t++;
        s.track = t;
        done.push(s);
    }
}

function contains(outer: LinkSpan, inner: LinkSpan): boolean {
    return outer.start <= inner.start && inner.end <= outer.end;
}

/** Pairs that partly overlap: one starts inside the other and ends outside it. Nesting and touching ends don't count. */
export function overlappingSpans(spans: LinkSpan[]): [LinkSpan, LinkSpan][] {
    const out: [LinkSpan, LinkSpan][] = [];
    const sorted = spans.slice().sort((a, b) => a.start - b.start || a.linkIndex - b.linkIndex);
    for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
            const a = sorted[i], b = sorted[j];
            if (a.start < b.start && b.start < a.end && a.end < b.end) out.push([a, b]);
        }
    }
    return out;
}

/** People for a link saved before links had a `people` list: everyone whose timeline has its scenes. */
export function defaultLinkPeople(link: { from: string; to?: string }, timelines: Record<string, string[]>): string[] {
    return Object.keys(timelines).filter(p => {
        const ids = timelines[p];
        return ids.includes(link.from) && (!link.to || ids.includes(link.to));
    });
}
