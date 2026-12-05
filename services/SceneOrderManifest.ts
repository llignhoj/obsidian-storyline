import { App, normalizePath } from 'obsidian';

/**
 * Scene order manifest — `System/scene-order.json`.
 *
 * When the "Store scene order in project file" setting is enabled, the global
 * reading order of scenes lives here as an ordered list of stable scene IDs
 * instead of as a `sequence` number in every scene's frontmatter. Reordering
 * then rewrites this single file rather than many scene files.
 *
 * The file is pretty-printed with one ID per line so sync/git conflicts are
 * easy to resolve by hand. Act and chapter remain in scene frontmatter; the
 * manifest only records relative position (see #118: one global order).
 */
export interface SceneOrderManifestData {
    version: 1;
    order: string[];
}

export const SCENE_ORDER_MANIFEST_FILE = 'scene-order.json';

export class SceneOrderManifest {
    /** Last serialized content, used to skip redundant writes. */
    private lastWritten: string | null = null;

    constructor(
        private app: App,
        private getSystemFolder: () => string,
    ) {}

    getPath(): string {
        return normalizePath(`${this.getSystemFolder()}/${SCENE_ORDER_MANIFEST_FILE}`);
    }

    /**
     * Read the manifest. Returns null when the file does not exist or cannot
     * be parsed (caller then rebuilds it from frontmatter `sequence` values).
     * Non-string entries and duplicate IDs are dropped.
     */
    async load(): Promise<string[] | null> {
        const path = this.getPath();
        const adapter = this.app.vault.adapter;
        this.lastWritten = null;
        if (!await adapter.exists(path)) return null;
        try {
            const raw = await adapter.read(path);
            const parsed = JSON.parse(raw) as unknown;
            const list = Array.isArray(parsed)
                ? parsed
                : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { order?: unknown }).order))
                    ? (parsed as { order: unknown[] }).order
                    : null;
            if (!list) return null;
            const seen = new Set<string>();
            const order: string[] = [];
            for (const value of list) {
                if (typeof value !== 'string') continue;
                const id = value.trim();
                if (!id || seen.has(id)) continue;
                seen.add(id);
                order.push(id);
            }
            this.lastWritten = raw;
            return order;
        } catch {
            return null;
        }
    }

    /** Write the manifest if its content changed. */
    async save(order: string[]): Promise<void> {
        const data: SceneOrderManifestData = { version: 1, order };
        const content = JSON.stringify(data, null, 2) + '\n';
        if (content === this.lastWritten) return;
        const adapter = this.app.vault.adapter;
        const folder = normalizePath(this.getSystemFolder());
        if (!await adapter.exists(folder)) await adapter.mkdir(folder);
        await adapter.write(this.getPath(), content);
        this.lastWritten = content;
    }
}
