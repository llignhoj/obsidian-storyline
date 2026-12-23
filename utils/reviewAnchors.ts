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
