import { App, TFile, getAllTags, normalizePath } from 'obsidian';
import { LENS_TYPES } from '../models/Review';
import type { LensInfo, LensType, ReviewIssue, ReviewPass, ReviewRequest, ReviewStatus } from '../models/Review';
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
    private requests: ReviewRequest[] = [];
    private loadedFolder: string | null = null;
    private loading: Promise<void> | null = null;
    /** Paths we just wrote, so our own modify events don't trigger a reload loop. */
    private ownWrites = new Set<string>();

    constructor(private app: App, private getSystemFolder: () => string) {}

    /**
     * Load in the background if the active project's passes aren't loaded yet
     * (e.g. a view rendered before the project was set, or the project changed),
     * then announce the change so views redraw.
     */
    private ensureLoadedSoon(): void {
        if (this.isLoaded() || this.loading) return;
        void this.load().then(() => this.app.workspace.trigger(REVIEWS_CHANGED_EVENT));
    }

    getReviewsFolder(): string {
        return normalizePath(`${this.getSystemFolder()}/reviews`);
    }

    getRequestsFolder(): string {
        return normalizePath(`${this.getReviewsFolder()}/requests`);
    }

    /** Any JSON file under reviews/, including requests (used to trigger reloads). */
    isReviewFile(path: string): boolean {
        const folder = this.getReviewsFolder();
        return path.startsWith(folder + '/') && path.toLowerCase().endsWith('.json');
    }

    isRequestFile(path: string): boolean {
        return path.startsWith(this.getRequestsFolder() + '/') && path.toLowerCase().endsWith('.json');
    }

    /** Load (or reload) every pass file for the active project. */
    async load(force = false): Promise<void> {
        const folder = this.getReviewsFolder();
        if (!force && this.loadedFolder === folder) return;
        if (this.loading) return this.loading;
        this.loading = (async () => {
            const files = this.app.vault.getFiles().filter(f => this.isReviewFile(f.path));
            const passes: ReviewPass[] = [];
            const requests: ReviewRequest[] = [];
            for (const file of files) {
                if (this.isRequestFile(file.path)) {
                    try {
                        const req = JSON.parse(await this.app.vault.read(file)) as ReviewRequest;
                        if (req && req.status === 'pending') {
                            req.filePath = file.path;
                            requests.push(req);
                        }
                    } catch (e) {
                        console.warn(`StoryLine: could not read review request ${file.path}`, e);
                    }
                    continue;
                }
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
            requests.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
            this.passes = passes;
            this.requests = requests;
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

    /** Whether passes have been loaded for the active project. */
    isLoaded(): boolean {
        return this.loadedFolder === this.getReviewsFolder();
    }

    /**
     * Open (not closed) issues and fixes for one scene, for badges. Keeps are
     * not counted. Returns zeros until passes are loaded; callers refresh on
     * REVIEWS_CHANGED_EVENT.
     */
    getOpenCounts(sceneId: string | undefined): { issues: number; fixes: number } {
        const counts = { issues: 0, fixes: 0 };
        this.ensureLoadedSoon();
        if (!sceneId || !this.isLoaded()) return counts;
        for (const pass of this.passes) {
            for (const issue of pass.issues) {
                if (issue.sceneId !== sceneId || issue.status === 'closed') continue;
                if (issue.kind === 'issue') counts.issues++;
                else if (issue.kind === 'fix') counts.fixes++;
            }
        }
        return counts;
    }

    /** Requests not yet run by the review skill. */
    getPendingRequests(): ReviewRequest[] {
        return this.requests;
    }

    // ── Requests ──────────────────────────────────────────

    /** Write a new pending request. Returns its vault path. */
    async createRequest(req: Omit<ReviewRequest, 'schemaVersion' | 'id' | 'created' | 'status'>): Promise<string> {
        const folder = this.getRequestsFolder();
        await this.ensureFolder(folder);
        const now = new Date();
        const stamp = `${today(now).replace(/-/g, '')}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        let id = `req-${stamp}`;
        let k = 2;
        while (this.app.vault.getAbstractFileByPath(`${folder}/${id}.json`)) id = `req-${stamp}-${k++}`;
        const data: ReviewRequest = {
            schemaVersion: 1,
            id,
            created: `${today(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
            status: 'pending',
            ...req,
        };
        const path = `${folder}/${id}.json`;
        await this.app.vault.create(path, JSON.stringify(data, null, 2) + '\n');
        await this.load(true);
        return path;
    }

    /** Cancel a pending request (moves the file to the trash). */
    async cancelRequest(req: ReviewRequest): Promise<void> {
        if (!req.filePath) return;
        const file = this.app.vault.getAbstractFileByPath(req.filePath);
        if (file instanceof TFile) await this.app.fileManager.trashFile(file);
        await this.load(true);
    }

    /** The text to paste into Claude to run a request. */
    requestCommand(path: string): string {
        return `/storyline-review ${path}`;
    }

    // ── Lenses ────────────────────────────────────────────

    /** Every note tagged `storyline/lens`, sorted by name. `lens-type` comes from frontmatter. */
    findLenses(): LensInfo[] {
        const lenses: LensInfo[] = [];
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (/(^|\/)archive\//i.test(file.path)) continue;
            const cache = this.app.metadataCache.getFileCache(file);
            if (!cache) continue;
            const tags = (getAllTags(cache) ?? []).map(t => t.replace(/^#/, '').toLowerCase());
            if (!tags.includes('storyline/lens')) continue;
            const fm = cache.frontmatter ?? {};
            const raw = String(fm['lens-type'] ?? '').toLowerCase() as LensType;
            const description = typeof fm.description === 'string' ? fm.description : undefined;
            lenses.push({ path: file.path, name: file.basename, type: LENS_TYPES.includes(raw) ? raw : null, description });
        }
        return lenses.sort((a, b) => a.name.localeCompare(b.name));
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
     * Set or clear the writer's note on their response ("deliberate hook").
     * Stored on the issue and on the latest response in its history, so the
     * review skill can see why something was dismissed.
     */
    async setStatusNote(entry: ReviewEntry, note: string): Promise<void> {
        const { pass, issue } = entry;
        const text = note.trim();
        if ((issue.statusNote ?? '') === text) return;
        if (text) issue.statusNote = text; else delete issue.statusNote;
        const history = issue.statusHistory ?? [];
        for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].status === 'agree' || history[i].status === 'disagree' || history[i].status === 'ignore') {
                if (text) history[i].note = text; else delete history[i].note;
                break;
            }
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

    private async ensureFolder(path: string): Promise<void> {
        const parts = path.split('/');
        let cur = '';
        for (const part of parts) {
            cur = cur ? `${cur}/${part}` : part;
            if (!this.app.vault.getAbstractFileByPath(cur)) await this.app.vault.createFolder(cur);
        }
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

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

function today(d = new Date()): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
