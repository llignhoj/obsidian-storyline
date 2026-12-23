/**
 * StoryLineReview — invisible review anchors.
 *
 * A review pass marks each quoted passage with an empty span pair:
 *
 *   <span data-sl-anchor="ID"></span>passage<span data-sl-anchor-end="ID"></span>
 *
 * The pair wraps nothing (so Markdown inside the passage still renders), is
 * hidden in the editor by ReviewAnchorExtension, and is stripped from exports
 * and word counts. Issue notes and status live in the review file, never here.
 */

/** Matches one start or end anchor tag. Group 1 is "-end" or undefined, group 2 is the ID. */
const ANCHOR_TAG_SOURCE = '<span\\s+data-sl-anchor(-end)?="([^"]*)"\\s*>\\s*</span>';

export interface ReviewAnchorTag {
    id: string;
    kind: 'start' | 'end';
    /** Offset of the tag's first character. */
    from: number;
    /** Offset just past the tag's last character. */
    to: number;
}

export interface ReviewAnchorRange {
    id: string;
    /** Start of the start tag. */
    openFrom: number;
    /** End of the start tag = start of the anchored passage. */
    openTo: number;
    /** Start of the end tag = end of the anchored passage. */
    closeFrom: number;
    /** End of the end tag. */
    closeTo: number;
}

function anchorTagRegex(): RegExp {
    return new RegExp(ANCHOR_TAG_SOURCE, 'g');
}

/** Every anchor tag in the text, in document order. */
export function scanReviewAnchorTags(text: string): ReviewAnchorTag[] {
    const tags: ReviewAnchorTag[] = [];
    if (!text || !text.includes('data-sl-anchor')) return tags;
    for (const match of text.matchAll(anchorTagRegex())) {
        const from = match.index ?? 0;
        tags.push({
            id: match[2],
            kind: match[1] ? 'end' : 'start',
            from,
            to: from + match[0].length,
        });
    }
    return tags;
}

/**
 * Pair start and end tags by ID. If an anchor was copied and pasted, the
 * first complete pair wins; unmatched tags are ignored.
 */
export function scanReviewAnchorRanges(text: string): ReviewAnchorRange[] {
    const ranges: ReviewAnchorRange[] = [];
    const openStarts = new Map<string, ReviewAnchorTag>();
    const done = new Set<string>();
    for (const tag of scanReviewAnchorTags(text)) {
        if (done.has(tag.id)) continue;
        if (tag.kind === 'start') {
            if (!openStarts.has(tag.id)) openStarts.set(tag.id, tag);
            continue;
        }
        const start = openStarts.get(tag.id);
        if (!start) continue;
        ranges.push({ id: tag.id, openFrom: start.from, openTo: start.to, closeFrom: tag.from, closeTo: tag.to });
        openStarts.delete(tag.id);
        done.add(tag.id);
    }
    return ranges;
}

/** The anchored range for one review issue, or undefined if its anchors are gone. */
export function findReviewAnchorRange(text: string, id: string): ReviewAnchorRange | undefined {
    return scanReviewAnchorRanges(text).find(range => range.id === id);
}

/** Remove every review anchor tag. Used for exports and word counts. */
export function stripReviewAnchors(text: string): string {
    if (!text || !text.includes('data-sl-anchor')) return text;
    return text.replace(anchorTagRegex(), '');
}

/** Remove the anchor pair for one issue (e.g. when it is closed), leaving the passage intact. */
export function removeReviewAnchor(text: string, id: string): string {
    if (!text || !text.includes(id)) return text;
    return text.replace(anchorTagRegex(), (tag: string, _end: string | undefined, tagId: string) => (
        tagId === id ? '' : tag
    ));
}

export interface LocatedPassage {
    /** Start of the passage text (after the start anchor, if any). */
    from: number;
    /** End of the passage text (before the end anchor, if any). */
    to: number;
    /** How it was found: by its anchors, or by searching for the quote. */
    via: 'anchor' | 'quote';
}

/**
 * Find a review passage in `text`: by its anchor pair first, then by
 * searching for the quote, preferring the occurrence whose surroundings
 * match the stored prefix/suffix. Returns undefined if it can't be found
 * (the issue is stale).
 */
export function locateReviewPassage(
    text: string,
    target: { anchor?: string; quote?: string; prefix?: string; suffix?: string },
): LocatedPassage | undefined {
    if (target.anchor) {
        const range = findReviewAnchorRange(text, target.anchor);
        if (range) return { from: range.openTo, to: range.closeFrom, via: 'anchor' };
    }
    const quote = target.quote;
    if (!quote) return undefined;
    // Search the text with anchors removed, then map back to real offsets.
    const tags = scanReviewAnchorTags(text);
    const plain = stripReviewAnchors(text);
    // A start offset skips past a tag sitting exactly there; an end offset stops before it.
    const toReal = (plainOffset: number, isEnd: boolean): number => {
        let real = plainOffset;
        for (const tag of tags) {
            if (isEnd ? tag.from < real : tag.from <= real) real += tag.to - tag.from;
            else break;
        }
        return real;
    };
    const hits: number[] = [];
    for (let i = plain.indexOf(quote); i >= 0; i = plain.indexOf(quote, i + 1)) hits.push(i);
    if (hits.length === 0) return undefined;
    const score = (i: number): number => {
        let s = 0;
        const pre = (target.prefix ?? '').slice(-20);
        const suf = (target.suffix ?? '').slice(0, 20);
        if (pre && plain.slice(Math.max(0, i - pre.length), i) === pre) s += 1;
        if (suf && plain.slice(i + quote.length, i + quote.length + suf.length) === suf) s += 1;
        return s;
    };
    const best = hits.reduce((a, b) => (score(b) > score(a) ? b : a), hits[0]);
    return { from: toReal(best, false), to: toReal(best + quote.length, true), via: 'quote' };
}
