import { App, normalizePath } from 'obsidian';
import { defaultLinkPeople } from '../utils/chronologyLinks';

/**
 * Chronology manifest: `System/chronology.json`.
 *
 * Each person's own order of events, as lists of scene IDs. A scene is an
 * event only if it is in at least one list; everything else (title, synopsis,
 * pov, inactive/offpage) is read from the scene itself.
 *
 * Unlike SceneOrderManifest, duplicates are kept on load so the view can
 * report them, and unknown top-level fields are preserved on save.
 */

export type PlaceRel = 'before' | 'after' | 'with';

/** "This happened before/after/together with that scene in that person's timeline." */
export interface ChronologyPlace {
    rel: PlaceRel;
    person: string;
    scene: string;
}

export type ChronologyEntry = string | { scene: string; note?: string; place?: ChronologyPlace[] };

/**
 * Two scenes joined for some people, e.g. the two edits of a revision.
 * Drawn only in the columns of `people`, each using that person's own order.
 * With no `to`, the link is open: it runs to the end of those timelines.
 */
export interface ChronologyLink {
    from: string;
    to?: string;
    type: string;
    people: string[];
    /** An open link that's meant to stay open (so it isn't reported as unfinished). */
    open?: boolean;
}

export interface ChronologyData {
    version: 1;
    timelines: Record<string, ChronologyEntry[]>;
    links: ChronologyLink[];
    /** Suggestions the user dismissed, per person (scene IDs). */
    dismissed?: Record<string, string[]>;
    /** Check notes the user dismissed, by noteKey (the note's text with scene names as IDs). */
    dismissedNotes?: string[];
    [key: string]: unknown;
}

/**
 * Rename a column everywhere it's named: its timeline, placement rules that
 * point at it, links shown for it, and its dismissed suggestions. Returns
 * false (and changes nothing) if there's no such column or the new name is taken.
 */
export function renameColumn(data: ChronologyData, from: string, to: string): boolean {
    if (from === to || !(from in data.timelines) || to in data.timelines) return false;
    const timelines: Record<string, ChronologyEntry[]> = {};
    for (const [k, v] of Object.entries(data.timelines)) timelines[k === from ? to : k] = v;
    data.timelines = timelines;
    for (const list of Object.values(data.timelines)) {
        for (const e of list) {
            if (typeof e !== 'string') for (const pl of e.place ?? []) if (pl.person === from) pl.person = to;
        }
    }
    for (const l of data.links) l.people = l.people.map(x => x === from ? to : x);
    if (data.dismissed && from in data.dismissed) {
        data.dismissed[to] = data.dismissed[from];
        delete data.dismissed[from];
    }
    return true;
}

export const CHRONOLOGY_FILE = 'chronology.json';
export const CHRONOLOGY_CHANGED_EVENT = 'storyline:chronology-changed';

export function entryId(entry: ChronologyEntry): string {
    return typeof entry === 'string' ? entry : entry.scene;
}

export function entryNote(entry: ChronologyEntry): string | undefined {
    return typeof entry === 'string' ? undefined : (entry.note || undefined);
}

export function entryPlace(entry: ChronologyEntry): ChronologyPlace[] {
    return typeof entry === 'string' ? [] : (entry.place ?? []);
}

/** Back to a bare id when there's nothing else on the entry. */
export function compactEntry(entry: ChronologyEntry): ChronologyEntry {
    if (typeof entry === 'string') return entry;
    const out: { scene: string; note?: string; place?: ChronologyPlace[] } = { scene: entry.scene };
    if (entry.note) out.note = entry.note;
    if (entry.place && entry.place.length) out.place = entry.place;
    return out.note || out.place ? out : entry.scene;
}

export function emptyChronology(): ChronologyData {
    return { version: 1, timelines: {}, links: [] };
}

export class ChronologyManifest {
    private lastWritten: string | null = null;
    /** Recent saves, so a late file event for an earlier save isn't taken for an outside edit. */
    private recentWrites: string[] = [];
    private data: ChronologyData | null = null;
    private loadError: string | null = null;

    constructor(
        private app: App,
        private getSystemFolder: () => string,
    ) {}

    getPath(): string {
        return normalizePath(`${this.getSystemFolder()}/${CHRONOLOGY_FILE}`);
    }

    isChronologyFile(path: string): boolean {
        try { return normalizePath(path) === this.getPath(); } catch { return false; }
    }

    /** Cached data from the last load (null when there is no file). */
    get(): ChronologyData | null { return this.data; }

    /** Parse problem from the last load, if the file exists but is unreadable. */
    getLoadError(): string | null { return this.loadError; }

    /** True when the file's current content is one of our recent saves. */
    async isOwnWrite(): Promise<boolean> {
        const adapter = this.app.vault.adapter;
        if (!await adapter.exists(this.getPath())) return false;
        return this.recentWrites.includes(await adapter.read(this.getPath()));
    }

    async load(): Promise<ChronologyData | null> {
        const path = this.getPath();
        const adapter = this.app.vault.adapter;
        this.loadError = null;
        this.data = null;
        if (!await adapter.exists(path)) return null;
        let raw: string;
        try {
            raw = await adapter.read(path);
        } catch (e) {
            this.loadError = `Could not read ${path}: ${String(e)}`;
            return null;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            this.loadError = `${path} is not valid JSON: ${(e as Error).message}`;
            return null;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            this.loadError = `${path} should hold an object with "timelines".`;
            return null;
        }
        const obj = parsed as Record<string, unknown>;
        const timelines: Record<string, ChronologyEntry[]> = {};
        const rawTimelines = obj.timelines;
        if (rawTimelines && typeof rawTimelines === 'object' && !Array.isArray(rawTimelines)) {
            for (const [person, list] of Object.entries(rawTimelines as Record<string, unknown>)) {
                if (!Array.isArray(list)) continue;
                const entries: ChronologyEntry[] = [];
                for (const value of list) {
                    if (typeof value === 'string' && value.trim()) {
                        entries.push(value.trim());
                    } else if (value && typeof value === 'object' && typeof (value as { scene?: unknown }).scene === 'string') {
                        const v = value as { scene: string; note?: unknown; place?: unknown };
                        const place: ChronologyPlace[] = [];
                        if (Array.isArray(v.place)) {
                            for (const pl of v.place) {
                                const r = pl as Record<string, unknown>;
                                if (r && (r.rel === 'before' || r.rel === 'after' || r.rel === 'with')
                                    && typeof r.person === 'string' && typeof r.scene === 'string') {
                                    place.push({ rel: r.rel, person: r.person, scene: r.scene });
                                }
                            }
                        }
                        entries.push(compactEntry({
                            scene: v.scene.trim(),
                            note: typeof v.note === 'string' ? v.note : undefined,
                            place,
                        }));
                    }
                }
                timelines[person] = entries;
            }
        }
        const links: ChronologyLink[] = [];
        if (Array.isArray(obj.links)) {
            const ids: Record<string, string[]> = {};
            for (const [person, list] of Object.entries(timelines)) ids[person] = list.map(entryId);
            for (const l of obj.links) {
                if (!l || typeof l !== 'object') continue;
                const r = l as Record<string, unknown>;
                if (typeof r.from !== 'string' || !r.from.trim()) continue;
                const link: ChronologyLink = {
                    from: r.from.trim(),
                    type: typeof r.type === 'string' ? r.type : '',
                    people: [],
                };
                if (typeof r.to === 'string' && r.to.trim()) link.to = r.to.trim();
                // Links saved before they were per person apply to everyone who has their scenes.
                link.people = Array.isArray(r.people)
                    ? [...new Set(r.people.filter((x): x is string => typeof x === 'string'))]
                    : defaultLinkPeople(link, ids);
                if (r.open === true && !link.to) link.open = true;
                // Keep any fields a later version added.
                for (const [k, v] of Object.entries(r)) if (!(k in link) && !['to', 'open'].includes(k)) (link as unknown as Record<string, unknown>)[k] = v;
                links.push(link);
            }
        }
        const dismissed: Record<string, string[]> = {};
        if (obj.dismissed && typeof obj.dismissed === 'object' && !Array.isArray(obj.dismissed)) {
            for (const [person, list] of Object.entries(obj.dismissed as Record<string, unknown>)) {
                if (Array.isArray(list)) dismissed[person] = list.filter((x): x is string => typeof x === 'string');
            }
        }
        this.data = { ...obj, version: 1, timelines, links, dismissed } as ChronologyData;
        if (Object.keys(dismissed).length === 0) delete this.data.dismissed;
        this.lastWritten = raw;
        return this.data;
    }

    async save(data: ChronologyData): Promise<void> {
        const out: ChronologyData = { ...data };
        if (out.dismissed && Object.values(out.dismissed).every(l => l.length === 0)) delete out.dismissed;
        if (Array.isArray(out.dismissedNotes) && out.dismissedNotes.length === 0) delete out.dismissedNotes;
        const content = JSON.stringify(out, null, 2) + '\n';
        this.data = data;
        if (content === this.lastWritten) return;
        const adapter = this.app.vault.adapter;
        const folder = normalizePath(this.getSystemFolder());
        if (!await adapter.exists(folder)) await adapter.mkdir(folder);
        this.lastWritten = content;
        this.recentWrites.push(content);
        if (this.recentWrites.length > 20) this.recentWrites.shift();
        await adapter.write(this.getPath(), content);
    }
}
