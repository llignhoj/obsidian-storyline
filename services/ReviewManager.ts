import { App, TFile, normalizePath } from 'obsidian';
import type { ReviewIssue, ReviewPass, ReviewStatus } from '../models/Review';
import { locateReviewPassage, removeReviewAnchor } from '../utils/reviewAnchors';

export const REVIEWS_CHANGED_EVENT = 'storyline:reviews-changed';

/** A review issue together with the pass it belongs to. */
export interface ReviewEntry {
    pass: ReviewPass;
    issue: ReviewIssue;
}

/**
 * StoryLineReview — loads review passes from `<project>/System/reviews/*.json`,
 * keeps them in memory, and writes status changes back.
 *
 * The only time this touches a scene file is to remove an issue's invisible
 * anchors when it is closed, or to apply a fix the writer agreed to.
 */
export class ReviewManager {
    private passes: ReviewPass[] = [];
    private loadedFolder: string | null = null;
    private loading: Promise<void> | null = null;
    /** Paths we just wrote, so our own modify events don't trigger a reload loop. */
    private ownWrites = new Set<string>();

    constructor(private app: App, private getSystemFolder: () => string) {}

    getReviewsFolder(): string {
        return normalizePath(`${this.getSystemFolder()}/reviews`);
    }

    isReviewFile(path: string): boolean {
        const folder = this.getReviewsFolder();
        return path.startsWith(folder + '/') && path.toLowerCase().endsWith('.json');
    }

    /** Load (or reload) every pass file for the active project. */
    async load(force = false): Promise<void> {
        const folder = this.getReviewsFolder();
        if (!force && this.loadedFolder === folder) return;
        if (this.loading) return this.loading;
        this.loading = (async () => {
            const files = this.app.vault.getFiles().filter(f => this.isReviewFile(f.path));
            const passes: ReviewPass[] = [];
            for (const file of files) {
                try {
                    const data = JSON.parse(await this.app.vault.read(file)) as ReviewPass;
                    if (!data || !Array.isArray(data.issues)) continue;
                    data.filePath = file.path;
                    for (const issue of data.issues) {
                        if (!issue.status) issue.status = 'open';
                    }
                    passes.push(data);
                } catch (e) {
                    console.warn(`StoryLine: could not read review file ${file.path}`, e);
                }
            }
            passes.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
            this.passes = passes;
            this.loadedFolder = folder;
        })();
        try {
            await this.loading;
        } finally {
            this.loading = null;
        }
    }

    /** True if the change came from a file we wrote ourselves (consumes the marker). */
    consumeOwnWrite(path: string): boolean {
        return this.ownWrites.delete(path);
    }

    getPasses(): ReviewPass[] {
        return this.passes;
    }

    /** Every issue whose scene ID is in `sceneIds`. */
    getEntriesForScenes(sceneIds: Set<string>): ReviewEntry[] {
        const entries: ReviewEntry[] = [];
        for (const pass of this.passes) {
            for (const issue of pass.issues) {
                if (sceneIds.has(issue.sceneId)) entries.push({ pass, issue });
            }
        }
        return entries;
    }

    /** Change an issue's status and save the pass. Closing removes the issue's anchors. */
    async setStatus(entry: ReviewEntry, status: ReviewStatus, scenePath?: string, note?: string): Promise<void> {
        const { pass, issue } = entry;
        if (issue.status === status) return;
        issue.status = status;
        if (note !== undefined) issue.statusNote = note;
        issue.statusHistory = [...(issue.statusHistory ?? []), { status, date: today(), ...(note ? { note } : {}) }];
        if (status === 'closed' && issue.anchor && scenePath) {
            await this.removeAnchors(scenePath, issue.anchor);
        }
        await this.savePass(pass);
    }

    /**
     * Apply an agreed fix: replace the passage with `replacement`, remove its
     * anchors, and record agree → closed. Returns false if the passage can't
     * be found (stale), in which case nothing is changed.
     */
    async applyFix(entry: ReviewEntry, scenePath: string): Promise<boolean> {
        const { issue } = entry;
        if (issue.kind !== 'fix' || issue.replacement === undefined) return false;
        const file = this.app.vault.getAbstractFileByPath(scenePath);
        if (!(file instanceof TFile)) return false;
        let applied = false;
        await this.app.vault.process(file, (text) => {
            const found = locateReviewPassage(text, issue);
            if (!found) return text;
            applied = true;
            let next = text.slice(0, found.from) + issue.replacement + text.slice(found.to);
            if (issue.anchor) next = removeReviewAnchor(next, issue.anchor);
            return next;
        });
        if (!applied) return false;
        await this.setStatus(entry, 'agree', undefined, 'Applied in StoryLine.');
        await this.setStatus(entry, 'closed');
        return true;
    }

    /** Whether the issue's passage can still be found in the scene text. Scene-level issues are never stale. */
    isStale(issue: ReviewIssue, sceneText: string | undefined): boolean {
        if (!issue.quote && !issue.anchor) return false;
        if (sceneText === undefined) return true;
        return !locateReviewPassage(sceneText, issue);
    }

    private async removeAnchors(scenePath: string, anchorId: string): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(scenePath);
        if (!(file instanceof TFile)) return;
        await this.app.vault.process(file, text => removeReviewAnchor(text, anchorId));
    }

    private async savePass(pass: ReviewPass): Promise<void> {
        if (!pass.filePath) return;
        const file = this.app.vault.getAbstractFileByPath(pass.filePath);
        if (!(file instanceof TFile)) return;
        const { filePath, ...data } = pass;
        this.ownWrites.add(filePath);
        await this.app.vault.modify(file, JSON.stringify(data, null, 2) + '\n');
    }
}

function today(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
