/**
 * StoryLineReview — review passes and the issues they raise.
 *
 * One pass = one JSON file in `<project>/System/reviews/`. Passes are written
 * by whoever does the reviewing (e.g. Claude, using the controlling prompt and
 * up to three lenses). StoryLine renders them, navigates to them and tracks
 * their status. See the StoryLineReview proposal for the full design.
 */

/** `issue` = one of the (at most three) serious issues; `fix` = mechanical typo/format fix; `keep` = a strength to protect. */
export type ReviewItemKind = 'issue' | 'fix' | 'keep';

export type ReviewSeverity = 'error' | 'warning' | 'info';

/** Workflow: open → agree / disagree / ignore → closed. For fixes, agree = apply, disagree = reject. */
export type ReviewStatus = 'open' | 'agree' | 'disagree' | 'ignore' | 'closed';

export const REVIEW_STATUSES: ReviewStatus[] = ['open', 'agree', 'disagree', 'ignore', 'closed'];

export interface ReviewStatusChange {
    status: ReviewStatus;
    date: string;
    note?: string;
}

export interface ReviewIssue {
    id: string;
    kind: ReviewItemKind;
    /** The scene's frontmatter `id`. */
    sceneId: string;
    /** Exact passage. Empty for a scene-level issue. */
    quote?: string;
    prefix?: string;
    suffix?: string;
    /** ID used by the invisible anchor pair in the scene file. */
    anchor?: string;
    category?: string;
    severity?: ReviewSeverity;
    note?: string;
    suggestion?: string;
    /** Fixes only: corrected text for `quote`. */
    replacement?: string;
    status: ReviewStatus;
    statusNote?: string;
    statusHistory?: ReviewStatusChange[];
}

export interface ReviewLenses {
    review?: string;
    genre?: string;
    style?: string;
}

export interface ReviewPass {
    schemaVersion?: number;
    id: string;
    created?: string;
    reviewer?: string;
    controller?: string;
    lenses?: ReviewLenses;
    scope?: { type?: string; sceneIds?: string[]; paths?: string[] };
    /** Lesser issues noticed but deliberately not listed. */
    heldBack?: number;
    issues: ReviewIssue[];
    /** Runtime only: vault path of the pass file. Never written back. */
    filePath?: string;
}

/** Display name for a lens path: "Writing/Prompts/Philip K. Dick Editor.md" → "Philip K. Dick Editor". */
export function lensDisplayName(path: string | undefined): string {
    if (!path) return '';
    const base = path.split('/').pop() ?? path;
    return base.replace(/\.md$/i, '');
}

/** "Honest Review + Science Fiction Editor + Philip K. Dick Editor" */
export function passLensLabel(pass: ReviewPass): string {
    const l = pass.lenses ?? {};
    return [l.review, l.genre, l.style].map(lensDisplayName).filter(Boolean).join(' + ') || 'Review';
}

export function isOpenStatus(status: ReviewStatus): boolean {
    return status !== 'closed';
}

// ── Review requests ────────────────────────────────────

export type LensType = 'review' | 'genre' | 'style';

export const LENS_TYPES: LensType[] = ['review', 'genre', 'style'];

/** A note tagged `storyline/lens`. */
export interface LensInfo {
    path: string;
    name: string;
    type: LensType | null;
    description?: string;
}

/**
 * A review the writer asked for in StoryLine but that hasn't been run yet.
 * Stored in `<project>/System/reviews/requests/<id>.json`. The
 * `storyline-review` skill reads it, writes the pass, and marks it done.
 */
export interface ReviewRequest {
    schemaVersion: number;
    id: string;
    created: string;
    status: 'pending' | 'done';
    /** Project folder, vault-relative. */
    project: string;
    scope: { type: 'scene' | 'chapter' | 'novel'; label: string; sceneIds: string[]; paths: string[] };
    lenses: ReviewLenses;
    completed?: string;
    passFile?: string;
    /** Runtime only. */
    filePath?: string;
}
