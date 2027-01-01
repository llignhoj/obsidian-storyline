/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/no-misused-promises -- floating promises are intentional in DOM/event handlers */
import { App, FuzzySuggestModal, ItemView, Menu, Modal, Notice, TFile, WorkspaceLeaf, setIcon, setTooltip } from 'obsidian';
import type SceneCardsPlugin from '../main';
import type { SceneManager } from '../services/SceneManager';
import type { Scene, SceneFilter } from '../models/Scene';
import { FiltersComponent, cloneSceneFilter } from '../components/Filters';
import { CHRONOLOGY_VIEW_TYPE } from '../constants';
import { renderViewSwitcher } from '../components/ViewSwitcher';
import { applyMobileClass } from '../components/MobileAdapter';
import { resolveImagePath } from '../components/ImagePicker';
import { orderedScenes } from '../utils/reviewScope';
import {
    CHRONOLOGY_CHANGED_EVENT, ChronologyData, ChronologyEntry, ChronologyLink, ChronologyPlace, PlaceRel, compactEntry,
    emptyChronology, entryId, entryNote, entryPlace, renameColumn,
} from '../services/ChronologyManifest';
import { ChronologyLayout, PlaceRule, layoutChronology, orderCrossings, outOfOrder } from '../utils/chronologyLayout';
import { LinkSpan, linkSpansFor, overlappingSpans } from '../utils/chronologyLinks';

const REL_LABEL: Record<PlaceRel, string> = { before: 'Happened before', after: 'Happened after', with: 'Happened together with' };

/**
 * The Reader: a read-only column holding the book's reading order (StoryLine's
 * act, chapter and sequence), minus inactive scenes, which the reader never sees.
 * It isn't stored in chronology.json.
 */
export const READER = 'The Reader';

const COL_W = 240;
/** Space left of the Reader for its act and chapter bars. */
const READER_GUTTER = 40;
const COL_GAP = 72;
const ROW_H = 58;
const CARD_H = 46;
const PAD = 16;
const DRAG_MIME = 'application/x-storyline-chronology';
/**
 * Beat kinds the view knows: icon and colour class. Any other `kind` gets a
 * tag and the "other" colour; an `icon:` property on the scene overrides the
 * icon for any kind (any Lucide icon name).
 */
const KINDS: Record<string, { icon: string; style: string }> = {
    offpage: { icon: 'eye-off', style: 'offpage' },
    reveal: { icon: 'eye', style: 'reveal' },
    outcome: { icon: 'flag', style: 'outcome' },
    handover: { icon: 'hand', style: 'handover' },
    handoff: { icon: 'hand', style: 'handover' },
    death: { icon: 'skull', style: 'death' },
    revised: { icon: 'eraser', style: 'revised' },
    birth: { icon: 'baby', style: 'birth' },
    arrival: { icon: 'log-in', style: 'arrival' },
    departure: { icon: 'log-out', style: 'departure' },
};
/** Fallback icons for columns that aren't characters, by Codex category. */
const ENTITY_ICONS: Record<string, string> = { items: 'package', organizations: 'building-2', location: 'map-pin', lore: 'book-open', systems: 'cog', culture: 'globe' };

/** Something that can have a column: a character, a Codex entry or a location. */
interface ChronoEntity {
    name: string;
    /** 'character', 'location', or the Codex category (items, organizations, …). */
    category: string;
    image?: string;
    filePath?: string;
}

/** Horizontal step between nested link brackets. */
const TRACK_W = 7;
/** Prefix for the placeholder rows that stand in for a collapsed run of scenes. */
const STUB = '\u0000stub:';

interface DragPayload { id: string; person?: string; from: 'card' | 'tray' }

/** Show wikilinks as their display text: [[a|b]] -> b, [[a]] -> a. */
export function plainText(text: string | undefined): string {
    return (text ?? '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
}

export function sceneLabel(scene: Scene): string {
    const base = scene.filePath.split('/').pop() ?? scene.title;
    return base.replace(/\.md$/i, '') || scene.title || 'Untitled scene';
}

interface CheckItem {
    text: string;
    fix?: () => Promise<void>;
    /** Scene IDs named in the text, shown as links. */
    scenes: string[];
}

export class ChronologyView extends ItemView {
    private data: ChronologyData | null = null;
    private scenesById = new Map<string, Scene>();
    private openTrays = new Set<string>();
    private unplacedOpen = false;
    private checksOpen = false;
    private showDismissed = false;
    /** Collapsed runs the user has opened in Connections only, as `${person}\u0000${first hidden id}`. */
    private expandedRuns = new Set<string>();
    /** The focused column for the render in progress (see `focus`). */
    private focusCol: string | null = null;
    /** Whether the scene filter narrows anything, and the scenes it lets through (set once per render). */
    private filtering = false;
    private filteredIds = new Set<string>();
    /** StoryLine's filter bar and panel. Its host survives re-renders so the panel and search keep their state. */
    private filtersComp: FiltersComponent | null = null;
    private filterHost: HTMLElement | null = null;
    /** Columns showing in this render, and every column each scene is in: for the hidden-links badge. */
    private shownNow = new Set<string>();
    private ownersAll = new Map<string, Set<string>>();
    /** A card to scroll to and highlight after the next render (a column was just revealed). */
    /** Line groups touching each card (`person\u0000id`), for lighting a card's lines on hover. */
    private linesByCard = new Map<string, SVGGElement[]>();
    /** What each line's invisible hit path belongs to. */
    private lineInfo = new WeakMap<Element, { g: SVGGElement; a: string; b: string }>();
    /** The one current hover highlight: its key, a top layer of copied lines, and ringed cards. */
    private lit: { key: string | null; top: SVGGElement | null; cards: HTMLElement[] } = { key: null, top: null, cards: [] };
    private pendingReveal: { from: { person: string; id: string }; targets: Map<string, string> } | null = null;
    /** Per column: the scene IDs inside each placeholder row, for its label and tooltip. */
    private stubRuns = new Map<string, string[]>();
    /** Set while a card or suggestion is being dragged: the columns open up drop slots. */
    private dragging: DragPayload | null = null;
    private dragCleanup: (() => void) | null = null;
    /** Set while choosing the end scene of a link: clicks in that person's column finish it. */
    private linking: { person: string; from: string; finish?: number } | null = null;
    /** While the checks are being built: scenes their text names. */
    private namedScenes: Set<string> | null = null;

    constructor(leaf: WorkspaceLeaf, private plugin: SceneCardsPlugin, private sceneManager: SceneManager) {
        super(leaf);
    }

    getViewType(): string { return CHRONOLOGY_VIEW_TYPE; }
    getDisplayText(): string {
        const title = this.sceneManager?.activeProject?.title;
        return title ? `Chronology - ${title}` : 'Chronology';
    }
    getIcon(): string { return 'git-compare-arrows'; }

    async onOpen(): Promise<void> {
        this.plugin.storyLeaf = this.leaf;
        this.registerEvent(this.app.workspace.on(CHRONOLOGY_CHANGED_EVENT as 'quit', () => { void this.refresh(); }));
        this.registerDomEvent(this.containerEl.ownerDocument, 'keydown', (e: KeyboardEvent) => {
            if (e.key === 'Escape' && this.linking) { this.linking = null; this.render(); }
        });
        await this.sceneManager.initialize();
        await this.refresh();
    }

    async refresh(): Promise<void> {
        this.data = await this.plugin.chronology.load();
        this.render();
    }

    // ── Data helpers ───────────────────────────────────

    private ids(person: string): string[] {
        if (person === READER) return this.readerIds;
        return (this.data?.timelines[person] ?? []).map(entryId);
    }

    /** A column's entries: the stored list, or the reading order for the Reader. */
    private entriesOf(person: string): ChronologyEntry[] {
        return person === READER ? this.readerIds : this.data?.timelines[person] ?? [];
    }

    /** The reading order, active scenes only. Refreshed each render. */
    private readerIds: string[] = [];

    private isOffpage(scene: Scene): boolean {
        const fm = this.app.metadataCache.getCache(scene.filePath)?.frontmatter as Record<string, unknown> | undefined;
        return fm?.offpage === true || fm?.offpage === 'true' || this.sceneKind(scene) === 'offpage';
    }

    /** The scene's `kind` (offpage, reveal, outcome, handoff or anything else), lower-cased; `offpage: true` counts as offpage. */
    private sceneKind(scene: Scene): string | undefined {
        const fm: Record<string, unknown> | undefined = this.app.metadataCache.getCache(scene.filePath)?.frontmatter;
        const kind = typeof fm?.kind === 'string' ? fm.kind.trim().toLowerCase() : '';
        if (kind) return kind;
        return fm?.offpage === true || fm?.offpage === 'true' ? 'offpage' : undefined;
    }

    /** The scene's `icon:` property (a Lucide icon name), if any. */
    private sceneIcon(scene: Scene): string | undefined {
        const fm: Record<string, unknown> | undefined = this.app.metadataCache.getCache(scene.filePath)?.frontmatter;
        return typeof fm?.icon === 'string' && fm.icon.trim() ? fm.icon.trim() : undefined;
    }

    /** A scene named in setup_scenes / payoff_scenes, which StoryLine stores by title (sometimes as a link). */
    private sceneByRef(ref: string): Scene | undefined {
        const name = ref.replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim();
        const base = name.split('/').pop()!.replace(/\.md$/, '');
        for (const s of this.scenesById.values()) {
            if (s.title === name || s.title === base || s.filePath.split('/').pop()!.replace(/\.md$/, '') === base) return s;
        }
        return undefined;
    }

    private async save(): Promise<void> {
        if (!this.data) return;
        await this.plugin.chronology.save(this.data);
        this.render();
    }

    async insertScene(person: string, id: string, index: number, removeFrom?: number): Promise<void> {
        if (!this.data) return;
        const list = this.data.timelines[person] ?? (this.data.timelines[person] = []);
        let entry: ChronologyEntry = id;
        if (removeFrom !== undefined) {
            entry = list[removeFrom];
            list.splice(removeFrom, 1);
            if (removeFrom < index) index--;
        } else if (list.some(e => entryId(e) === id)) {
            new Notice(`Already in ${person}'s timeline.`);
            return;
        }
        list.splice(Math.max(0, Math.min(index, list.length)), 0, entry);
        const d = this.data.dismissed?.[person];
        if (d) this.data.dismissed![person] = d.filter(x => x !== id);
        await this.save();
    }

    private async removeAt(person: string, index: number): Promise<void> {
        const list = this.data?.timelines[person];
        if (!list) return;
        const id = entryId(list[index]);
        list.splice(index, 1);
        // Links for this person that used the scene no longer apply to them.
        if (!list.some(e => entryId(e) === id)) this.dropPersonFromLinks(person, l => l.from === id || l.to === id);
        await this.save();
    }

    private async dismiss(person: string, id: string): Promise<void> {
        if (!this.data) return;
        const d = this.data.dismissed ?? (this.data.dismissed = {});
        (d[person] ?? (d[person] = [])).push(id);
        await this.save();
    }

    // ── Links ──────────────────────────────────────────

    private dropPersonFromLinks(person: string, match: (l: ChronologyLink) => boolean): void {
        if (!this.data) return;
        this.data.links = this.data.links.flatMap(l => {
            if (!match(l) || !l.people.includes(person)) return [l];
            const people = l.people.filter(p => p !== person);
            return people.length ? [{ ...l, people }] : [];
        });
    }

    private linkTypes(): string[] {
        const types = new Set<string>();
        for (const l of this.data?.links ?? []) if (l.type) types.add(l.type);
        return [...types].sort();
    }

    private linkText(l: ChronologyLink): string {
        const label = (id: string) => { const s = this.scenesById.get(id); if (s) this.namedScenes?.add(id); return s ? sceneLabel(s) : id; };
        return `${l.type || 'link'}: ${label(l.from)} → ${l.to ? label(l.to) : (l.open ? 'open' : 'unfinished')}`;
    }

    private startLink(person: string, from: string, finish?: number): void {
        this.linking = { person, from, finish };
        this.render();
    }

    /** Called with the end scene, or undefined for "leave open". */
    private finishLink(to: string | undefined): void {
        const linking = this.linking;
        if (!linking || !this.data) return;
        this.linking = null;
        if (linking.finish !== undefined) {
            const l = this.data.links[linking.finish];
            if (l) { l.to = to; if (to) delete l.open; else l.open = true; }
            void this.save();
            return;
        }
        const types = this.linkTypes();
        new LinkTypeModal(this.app, types, types[0] ?? 'revision', (type) => {
            if (!this.data) return;
            const link: ChronologyLink = { from: linking.from, type, people: [linking.person] };
            if (to) link.to = to; else link.open = true;
            this.data.links.push(link);
            void this.save();
        }, () => this.render()).open();
    }

    private showLinkMenu(e: MouseEvent, linkIndex: number): void {
        const data = this.data;
        const link = data?.links[linkIndex];
        if (!data || !link) return;
        const menu = new Menu();
        menu.addItem(i => i.setTitle(this.linkText(link)).setIcon('brackets').setDisabled(true));
        menu.addSeparator();
        menu.addItem(i => i.setTitle('Change type…').setIcon('pencil').onClick(() => {
            new LinkTypeModal(this.app, this.linkTypes(), link.type, (type) => { link.type = type; void this.save(); }).open();
        }));
        const person = link.people.find(p => this.ids(p).includes(link.from));
        if (person) {
            menu.addItem(i => i.setTitle(link.to ? 'Move the end…' : 'Finish at a scene…').setIcon('corner-down-right')
                .onClick(() => this.startLink(person, link.from, linkIndex)));
        }
        if (!link.to) {
            menu.addItem(i => i.setTitle(link.open ? 'Report as unfinished' : 'Leave open on purpose').setIcon(link.open ? 'circle-dashed' : 'circle-check')
                .onClick(() => { if (link.open) delete link.open; else link.open = true; void this.save(); }));
        } else {
            menu.addItem(i => i.setTitle('Make it open (remove the end)').setIcon('unlink')
                .onClick(() => { delete link.to; link.open = true; void this.save(); }));
        }
        menu.addSeparator();
        const candidates = Object.keys(data.timelines).filter(p => this.ids(p).includes(link.from) || link.people.includes(p));
        for (const p of candidates) {
            const on = link.people.includes(p);
            menu.addItem(i => i.setTitle(`Show for ${p}`).setChecked(on).onClick(() => {
                if (on && link.people.length === 1) { new Notice('A link needs at least one person. Delete it instead.'); return; }
                link.people = on ? link.people.filter(x => x !== p) : [...link.people, p];
                void this.save();
            }));
        }
        menu.addSeparator();
        menu.addItem(i => i.setTitle('Delete link').setIcon('trash').onClick(() => {
            data.links.splice(linkIndex, 1);
            void this.save();
        }));
        menu.showAtMouseEvent(e);
    }

    /** A character name as StoryLine knows it, so aliases match the column name. */
    private canonical(name: string): string {
        const clean = name.replace(/^\[\[|\]\]$/g, '').split('|')[0].split('/').pop()!.trim();
        return this.entity(clean)?.name ?? this.plugin.characterManager?.findByName(name)?.name ?? clean;
    }

    /** Resolve a column name: characters first, then Codex entries (by name or alias), then locations. */
    private entity(name: string): ChronoEntity | undefined {
        const char = this.plugin.characterManager?.findByName(name);
        if (char) return { name: char.name, category: 'character', image: char.image, filePath: char.filePath };
        const lower = name.toLowerCase();
        for (const e of this.plugin.codexManager?.getAllEntries() ?? []) {
            const aliases: unknown[] = Array.isArray(e.aliases) ? e.aliases : [];
            if (e.name.toLowerCase() === lower || aliases.some(x => typeof x === 'string' && x.toLowerCase() === lower)) {
                return { name: e.name, category: e.type, image: e.image, filePath: e.filePath };
            }
        }
        for (const l of this.plugin.locationManager?.getAllLocations() ?? []) {
            if (l.name.toLowerCase() === lower) return { name: l.name, category: 'location', image: l.image, filePath: l.filePath };
        }
        return undefined;
    }

    /** What a column is, for menus: Person, Place, Item, Organisation, … */
    private kindLabel(person: string): string {
        if (person === READER) return 'Reading order';
        const cat = (this.entity(person)?.category ?? 'character').toLowerCase();
        if (cat === 'character' || cat === 'characters') return 'Person';
        if (cat === 'location' || cat === 'locations') return 'Place';
        if (cat === 'organizations' || cat === 'organisations' || cat === 'organization') return 'Organisation';
        const one = cat.replace(/s$/, '');
        return one.charAt(0).toUpperCase() + one.slice(1);
    }

    private isCharacterColumn(person: string): boolean {
        const e = this.entity(person);
        return !e || e.category === 'character';
    }

    private hasCharacter(scene: Scene, person: string): boolean {
        const target = this.canonical(person);
        if ((scene.characters ?? []).some(c => this.canonical(c) === target)) return true;
        // Items, organisations and places: the scene links to their note.
        if (this.isCharacterColumn(person)) return false;
        const ent = this.entity(person);
        if (!ent) return false;
        const listed = Object.values(scene.codexLinks ?? {}).flat().some(n => this.canonical(n) === ent.name);
        return listed || (!!ent.filePath && !!this.app.metadataCache.resolvedLinks[scene.filePath]?.[ent.filePath]);
    }

    // ── Hidden people (a view setting, kept per project in local storage) ──

    private hiddenKey(): string {
        return `storyline-chronology-hidden:${this.sceneManager.activeProject?.filePath ?? ''}`;
    }

    private getHidden(): Set<string> {
        const raw = this.app.loadLocalStorage(this.hiddenKey()) as unknown;
        return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
    }

    private setHidden(hidden: Set<string>): void {
        this.app.saveLocalStorage(this.hiddenKey(), [...hidden]);
        this.render();
    }

    private focusKey(): string {
        return `storyline-chronology-focus:${this.sceneManager.activeProject?.filePath ?? ''}`;
    }

    /** The column in focus, if any. Remembered per project on this device. */
    private get focus(): string | null {
        const raw = this.app.loadLocalStorage(this.focusKey()) as unknown;
        return typeof raw === 'string' && this.data && (raw in this.data.timelines || raw === READER) ? raw : null;
    }

    /** Columns added by hand while Focus is on (from a hidden-links badge). Cleared with Focus. */
    private get focusExtras(): Set<string> {
        const raw = this.app.loadLocalStorage(`storyline-chronology-focus-extra:${this.sceneManager.activeProject?.filePath ?? ''}`) as unknown;
        return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
    }

    private setFocusExtras(cols: Set<string>): void {
        this.app.saveLocalStorage(`storyline-chronology-focus-extra:${this.sceneManager.activeProject?.filePath ?? ''}`, [...cols]);
    }

    /**
     * Show hidden columns, keeping the card they were revealed from (`from`)
     * centred and marking what's new: `targets` maps each column to the
     * scene in it that ties back. Under Focus they join the focus as extras.
     */
    private revealColumns(cols: string[], from: { person: string; id: string }, targets: Map<string, string>): void {
        if (!cols.length) return;
        // Say so if a column still can't show (another filter keeps it out), rather than doing nothing.
        window.setTimeout(() => {
            const missing = cols.filter(c => !this.shownNow.has(c));
            if (missing.length) new Notice(`${missing.join(' and ')} can't show with the current filters (the scene filter, Connections only or Focus).`);
        }, 0);
        this.pendingReveal = { from, targets: new Map(cols.map(c => [c, targets.get(c) ?? from.id])) };
        if (this.focus) {
            const extra = this.focusExtras;
            for (const c of cols) extra.add(c);
            this.setFocusExtras(extra);
            this.render();
        } else {
            const hidden = this.getHidden();
            for (const c of cols) hidden.delete(c);
            this.setHidden(hidden);
        }
    }

    private setFocus(person: string | null): void {
        this.setFocusExtras(new Set());
        this.app.saveLocalStorage(this.focusKey(), person);
        this.expandedRuns.clear();
        this.render();
    }

    /** How Focus treats the other columns' unrelated scenes: leave them out, or fold them into stubs. */
    private get focusMode(): 'hide' | 'fold' {
        return this.app.loadLocalStorage(`storyline-chronology-focus-mode:${this.sceneManager.activeProject?.filePath ?? ''}`) === 'fold' ? 'fold' : 'hide';
    }

    private setFocusMode(mode: 'hide' | 'fold'): void {
        this.app.saveLocalStorage(`storyline-chronology-focus-mode:${this.sceneManager.activeProject?.filePath ?? ''}`, mode);
        this.expandedRuns.clear();
        this.render();
    }

    private filterKey(): string {
        return `storyline-chronology-filter:${this.sceneManager.activeProject?.filePath ?? ''}`;
    }

    /**
     * The scene filter (StoryLine's: act, chapter, status, POV, characters, location, tags, Kind…).
     * Remembered per project on this device. Defaults to showing inactive scenes too, since
     * off-page beats are inactive. An old Acts-menu setting is turned into act and chapter lists once.
     */
    private getFilter(): SceneFilter {
        const raw = this.app.loadLocalStorage(this.filterKey()) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) return cloneSceneFilter(raw);
        const filter: SceneFilter = { activeState: 'all' };
        const oldKey = `storyline-chronology-scope:${this.sceneManager.activeProject?.filePath ?? ''}`;
        const old = this.app.loadLocalStorage(oldKey) as unknown;
        if (Array.isArray(old) && old.length) {
            const hidden = new Set(old.filter((x): x is string => typeof x === 'string'));
            const tree = this.actsAndChapters();
            const acts = [...tree.keys()].filter(a => !hidden.has(`a:${a}`));
            const chapters = [...new Set([...tree.values()].flat())].filter(c => !hidden.has(`c:${c}`));
            if (acts.length < tree.size) filter.act = acts;
            if (chapters.some(c => hidden.has(`c:${c}`)) || [...hidden].some(h => h.startsWith('c:'))) filter.chapter = chapters;
        }
        this.app.saveLocalStorage(this.filterKey(), filter);
        this.app.saveLocalStorage(oldKey, null);
        return filter;
    }

    /** Save the filter and redraw. From the bars or arrows, also update the filter panel's chips. */
    private setFilter(filter: SceneFilter, fromPanel = false): void {
        this.app.saveLocalStorage(this.filterKey(), cloneSceneFilter(filter));
        this.expandedRuns.clear();
        if (!fromPanel) this.filtersComp?.setFilter(filter);
        this.render();
    }

    /** Whether a scene passes the filter. Unknown IDs always do. */
    private inScope(id: string): boolean {
        if (!this.filtering || !this.scenesById.has(id)) return true;
        return this.filteredIds.has(id);
    }

    /** A column's IDs before the other filters: in Hide mode, without the out-of-scope ones. */
    private scopedIds(p: string): string[] {
        return this.filtering && this.focusMode === 'hide' ? this.ids(p).filter(id => this.inScope(id)) : this.ids(p);
    }

    /** Columns tied to this one: a shared scene, a link shown for both, or a placement rule between them. */
    private connectedTo(person: string): Set<string> {
        const out = new Set<string>([person]);
        if (!this.data) return out;
        const mine = new Set(this.ids(person));
        for (const p of Object.keys(this.data.timelines)) {
            if (p !== person && this.ids(p).some(id => mine.has(id))) out.add(p);
        }
        for (const l of this.data.links) if (l.people.includes(person)) for (const p of l.people) if (p in this.data.timelines) out.add(p);
        for (const r of this.rules()) {
            if (r.person === person) out.add(r.otherPerson);
            if (r.otherPerson === person) out.add(r.person);
        }
        return out;
    }

    private connectionsKey(): string {
        return `storyline-chronology-connections:${this.sceneManager.activeProject?.filePath ?? ''}`;
    }

    /** Connections only is on (hiding or folding). Remembered per project on this device. */
    private get connectionsOnly(): boolean {
        return this.connectionsMode !== 'off';
    }

    /** Connections only: off, fold the unconnected scenes into stubs, or hide them. `true` is the old setting, which folded. */
    private get connectionsMode(): 'off' | 'fold' | 'hide' {
        const raw = this.app.loadLocalStorage(this.connectionsKey()) as unknown;
        return raw === 'hide' ? 'hide' : raw === 'fold' || raw === true ? 'fold' : 'off';
    }

    private setConnectionsMode(mode: 'off' | 'fold' | 'hide'): void {
        this.app.saveLocalStorage(this.connectionsKey(), mode);
        this.expandedRuns.clear();
        this.render();
    }

    /**
     * The IDs each visible column shows. Normally the whole list. In
     * Connections only, a scene stays if it's shared with another visible
     * column, is the end of a link shown for this person, or has (or is the
     * target of) a placement rule. The others are hidden, or each run of them
     * becomes one placeholder ID unless the user has opened it.
     */
    private displayIds(visible: string[]): Map<string, string[]> {
        const out = this.baseDisplayIds(visible);
        // Focus: the other columns show only what relates to the focused one,
        // scenes it shares and scenes in a placement rule with it.
        const focus = this.focusCol;
        if (focus && this.data) {
            const mine = new Set(this.ids(focus));
            const ruled = new Set<string>();
            for (const r of this.rules()) {
                if (r.person === focus) ruled.add(`${r.otherPerson}\u0000${r.otherScene}`);
                if (r.otherPerson === focus) ruled.add(`${r.person}\u0000${r.scene}`);
            }
            const fold = this.focusMode === 'fold';
            const extras = this.focusExtras;
            const linkedCols = this.connectedTo(focus);
            for (const p of visible) {
                if (p === focus) continue;
                // A column added by hand also keeps what it shares with any other showing column.
                const extra = extras.has(p) && !linkedCols.has(p);
                const related = (id: string) => (mine.has(id) || ruled.has(`${p}\u0000${id}`)
                    || (extra && visible.some(q => q !== p && this.ids(q).includes(id)))) && this.inScope(id);
                out.set(p, fold ? this.foldRuns(p, related, this.scopedIds(p)) : this.scopedIds(p).filter(related));
            }
        }
        return out;
    }

    /** Whether a column shows only some of its cards, so reordering and gaps are off. */
    private isPartial(person: string): boolean {
        return person === READER || this.connectionsOnly || this.filtering || (!!this.focusCol && person !== this.focusCol);
    }

    private baseDisplayIds(visible: string[]): Map<string, string[]> {
        const out = new Map<string, string[]>();
        this.stubRuns.clear();
        if (!this.connectionsOnly || !this.data) {
            const fold = this.filtering && this.focusMode === 'fold';
            for (const p of visible) out.set(p, fold ? this.foldRuns(p, id => this.inScope(id)) : this.scopedIds(p));
            return out;
        }
        const owners = new Map<string, Set<string>>();
        // The Reader has every active scene, so it doesn't make a scene connected; its own cards
        // stay when they're in any other showing column.
        for (const p of visible) if (p !== READER) for (const id of this.ids(p)) (owners.get(id) ?? owners.set(id, new Set()).get(id)!).add(p);
        const linkEnds = new Set<string>();
        for (const l of this.data.links) for (const p of l.people) { linkEnds.add(`${p}\u0000${l.from}`); if (l.to) linkEnds.add(`${p}\u0000${l.to}`); }
        const ruled = new Set<string>();
        // Only rules between two showing columns: a rule to a hidden column connects to nothing you can see.
        const shown = new Set(visible);
        for (const r of this.rules()) {
            if (!shown.has(r.person) || !shown.has(r.otherPerson)) continue;
            ruled.add(`${r.person}\u0000${r.scene}`);
            ruled.add(`${r.otherPerson}\u0000${r.otherScene}`);
        }
        for (const p of visible) {
            // Connected: shared with another visible column, the end of a link, or in a placement rule.
            const keep = (id: string) => this.inScope(id) && ((owners.get(id)?.size ?? 0) > (p === READER ? 0 : 1)
                || linkEnds.has(`${p}\u0000${id}`) || ruled.has(`${p}\u0000${id}`));
            out.set(p, this.connectionsMode === 'hide' ? this.scopedIds(p).filter(keep) : this.foldRuns(p, keep, this.scopedIds(p)));
        }
        return out;
    }

    /** A column's cards with each run of the ones `keep` rejects folded into a stub (unless the user opened it). */
    private foldRuns(p: string, keep: (id: string) => boolean, source = this.ids(p)): string[] {
        const shown: string[] = [];
        let run: string[] = [];
        const flush = () => {
            if (!run.length) return;
            const key = `${p}\u0000${run[0]}`;
            if (this.expandedRuns.has(key)) shown.push(...run);
            else { const stub = `${STUB}${key}`; shown.push(stub); this.stubRuns.set(stub, run); }
            run = [];
        };
        for (const id of source) {
            if (keep(id)) { flush(); shown.push(id); } else run.push(id);
        }
        flush();
        return shown;
    }

    private renderStub(canvas: HTMLElement, stub: string, x: number, y: number): void {
        const ids = this.stubRuns.get(stub) ?? [];
        const el = canvas.createDiv('sl-chrono-stub');
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.width = `${COL_W}px`;
        el.style.height = `${CARD_H}px`;
        el.createSpan({ text: `· ${ids.length} scene${ids.length === 1 ? '' : 's'} ·` });
        const names = ids.map(id => { const sc = this.scenesById.get(id); return sc ? sceneLabel(sc) : id; });
        setTooltip(el, `${names.slice(0, 12).join('\n')}${names.length > 12 ? `\n… and ${names.length - 12} more` : ''}\n\nClick to show them.`);
        el.addEventListener('click', () => { this.expandedRuns.add(stub.slice(STUB.length)); this.render(); });
    }

    private showColumnsMenu(e: MouseEvent, columns: string[]): void {
        const hidden = this.getHidden();
        const kinds = new Map<string, string[]>();
        for (const c of columns) {
            const k = this.kindLabel(c);
            kinds.set(k, [...(kinds.get(k) ?? []), c]);
        }
        const order = ['Person', 'Place', 'Item', 'Organisation'];
        const kindNames = [...kinds.keys()].sort((a, b) => {
            const ia = order.indexOf(a), ib = order.indexOf(b);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
        });
        const plural = (k: string) => k === 'Person' ? 'people' : `${k.toLowerCase()}s`;
        const menu = new Menu();
        menu.addItem(i => i.setTitle('Show all').setIcon('eye').onClick(() => this.setHidden(new Set())));
        if (kindNames.length > 1) {
            for (const k of kindNames) {
                menu.addItem(i => i.setTitle(`Only ${plural(k)}`).setIcon('filter').onClick(() => {
                    this.setHidden(new Set(columns.filter(c => this.kindLabel(c) !== k)));
                }));
            }
        }
        for (const k of kindNames) {
            menu.addSeparator();
            for (const c of kinds.get(k)!) {
                menu.addItem(i => i.setTitle(`${k}: ${c}`).setChecked(!hidden.has(c)).onClick(() => {
                    const next = this.getHidden();
                    if (next.has(c)) next.delete(c); else next.add(c);
                    this.setHidden(next);
                }));
            }
        }
        menu.showAtMouseEvent(e);
    }

    private showFocusMenu(e: MouseEvent, columns: string[]): void {
        const focus = this.focus;
        const mode = this.focusMode;
        const menu = new Menu();
        if (focus) {
            menu.addItem(i => i.setTitle('Clear focus').setIcon('x').onClick(() => this.setFocus(null)));
            menu.addSeparator();
        }
        menu.addItem(i => i.setTitle('Hide other scenes').setChecked(mode === 'hide').onClick(() => this.setFocusMode('hide')));
        menu.addItem(i => i.setTitle('Fold other scenes').setChecked(mode === 'fold').onClick(() => this.setFocusMode('fold')));
        menu.addSeparator();
        for (const c of columns) {
            menu.addItem(i => i.setTitle(`${this.kindLabel(c)}: ${c}`).setChecked(c === focus).onClick(() => this.setFocus(c === focus ? null : c)));
        }
        menu.showAtMouseEvent(e);
    }

    /** Acts, each with its chapters, among the scenes in any timeline. */
    private actsAndChapters(): Map<string, string[]> {
        const acts = new Map<string, Set<string>>();
        for (const p of [...Object.keys(this.data?.timelines ?? {}), READER]) {
            for (const id of this.ids(p)) {
                const s = this.scenesById.get(id);
                if (!s) continue;
                const a = actKey(s);
                (acts.get(a) ?? acts.set(a, new Set()).get(a)!).add(chapterKey(s));
            }
        }
        const byNum = (x: string, y: string) => (x === '' ? 1 : 0) - (y === '' ? 1 : 0) || (Number(x) - Number(y)) || x.localeCompare(y);
        return new Map([...acts.keys()].sort(byNum).map(a => [a, [...acts.get(a)!].sort(byNum)]));
    }

    private actName(a: string): string {
        if (a === '') return 'No act';
        const label = this.sceneManager.activeProject?.actLabels?.[Number(a)];
        return label ? `Act ${a} · ${label}` : `Act ${a}`;
    }

    private chapterName(c: string): string {
        if (c === '') return 'No chapter';
        const label = this.sceneManager.activeProject?.chapterLabels?.[Number(c)];
        return label ? `Chapter ${c} · ${label}` : `Chapter ${c}`;
    }

    /** The current filter narrowed to act `a` (and chapter `c`, if given); its other settings are kept. */
    private scopeOnly(a: string, c?: string): SceneFilter {
        const f = this.getFilter();
        return { ...f, act: [a], chapter: c === undefined ? undefined : [c] };
    }

    /** The current filter without its act and chapter choices. */
    private scopeAll(): SceneFilter {
        return { ...this.getFilter(), act: undefined, chapter: undefined };
    }

    /**
     * For the ▲ / ▼ arrows on the Reader's bars. When the filter's acts and chapters allow exactly one
     * chapter: that chapter and its neighbours in reading order (act, then chapter).
     * Otherwise, when it shows one act (all or some of its chapters): that act and its neighbours.
     * Each neighbour is [act, chapter], with chapter undefined for a whole act.
     */
    private scopeStep(): ScopeStep | null {
        const f = this.getFilter();
        const actSel = f.act?.map(String) ?? [], chSel = f.chapter?.map(String) ?? [];
        if (!actSel.length && !chSel.length) return null;
        const actOk = (a: string) => !actSel.length || actSel.includes(a);
        const chOk = (c: string) => !chSel.length || chSel.includes(c);
        const tree = this.actsAndChapters();
        const pairs: [string, string][] = [];
        for (const [a, cs] of tree) for (const c of cs) if (c !== '') pairs.push([a, c]);
        const shown = pairs.filter(([a, c]) => actOk(a) && chOk(c));
        if (shown.length === 1) {
            const i = pairs.findIndex(([a, c]) => a === shown[0][0] && c === shown[0][1]);
            return { kind: 'chapter', a: shown[0][0], c: shown[0][1], prev: pairs[i - 1] ?? null, next: pairs[i + 1] ?? null };
        }
        const acts = [...tree.keys()].filter(a => a !== '');
        const shownActs = acts.filter(a => actOk(a) && (tree.get(a) ?? []).some(chOk));
        if (shownActs.length !== 1) return null;
        const i = acts.indexOf(shownActs[0]);
        const nb = (a: string | undefined): [string, string | undefined] | null => (a === undefined ? null : [a, undefined]);
        return { kind: 'act', a: shownActs[0], c: undefined, prev: nb(acts[i - 1]), next: nb(acts[i + 1]) };
    }

    /**
     * Act and chapter bars down the Reader's left edge: an outer bar per act and
     * an inner bar per chapter, over the Reader cards showing. Click one to show
     * only that act or chapter; click again to show everything.
     */
    private renderReaderBars(canvas: HTMLElement, layout: ChronologyLayout, x0: number, rowY: (r: number) => number,
        step: ScopeStep | null = null): void {
        const cells = layout.cells.filter(c => c.person === READER).sort((a, b) => a.row - b.row);
        // Each card's act and chapter; a folded stub counts only if its scenes share one.
        const keyOf = (id: string): { a: string; c: string } | null => {
            const ids = id.startsWith(STUB) ? this.stubRuns.get(id) ?? [] : [id];
            const ks = ids.map(i => this.scenesById.get(i)).filter((x): x is Scene => !!x).map(s => ({ a: actKey(s), c: chapterKey(s) }));
            if (!ks.length) return null;
            return { a: ks.every(k => k.a === ks[0].a) ? ks[0].a : '\u0000', c: ks.every(k => k.a === ks[0].a && k.c === ks[0].c) ? ks[0].c : '\u0000' };
        };
        type Run = { key: string; from: number; to: number; n: number };
        const runs = (pick: (k: { a: string; c: string }) => string): Run[] => {
            const out: Run[] = [];
            for (const cell of cells) {
                const k = keyOf(cell.id);
                const key = k ? pick(k) : '\u0000';
                const last = out[out.length - 1];
                if (last && last.key === key) { last.to = cell.row; last.n++; } else out.push({ key, from: cell.row, to: cell.row, n: 1 });
            }
            return out.filter(r => !r.key.includes('\u0000'));
        };
        const cur = this.getFilter();
        const list = (v?: (string | number)[]) => (v ?? []).map(String).sort().join('|');
        const same = (s: SceneFilter) => list(s.act) === list(cur.act) && list(s.chapter) === list(cur.chapter);
        const bar = (cls: string, x: number, r: Run, label: string, tip: string, only: SceneFilter) => {
            const top = rowY(r.from), bottom = rowY(r.to) + CARD_H;
            const el = canvas.createDiv(`sl-chrono-rbar ${cls}`);
            el.style.left = `${x}px`;
            el.style.top = `${top}px`;
            el.style.height = `${bottom - top}px`;
            const lab = canvas.createDiv({ cls: `sl-chrono-rbar-label ${cls}`, text: label });
            if (cls.startsWith('is-act')) {
                // Act number: to the left of its bar, level with the top.
                lab.style.left = `${x - 3}px`;
                lab.style.top = `${top - 1}px`;
            } else {
                // Chapter number: just above its bar.
                lab.style.left = `${x + 1}px`;
                lab.style.top = `${top - 16}px`;
            }
            const active = same(only);
            for (const t of [el, lab]) {
                if (active) t.addClass('is-active');
                setTooltip(t, `${tip}\n${r.n} card${r.n === 1 ? '' : 's'} here.\n\nClick to ${active ? 'show every act again' : 'show only this'}.`, { placement: 'right' });
                t.addEventListener('click', () => this.setFilter(active ? this.scopeAll() : only));
            }
        };
        const acts = runs(k => k.a);
        let stepRun: Run | null = null;
        acts.forEach((r, i) => {
            if (r.key === '') return;
            if (step?.kind === 'act' && r.key === step.a && !stepRun) stepRun = r;
            bar(`is-act${i % 2 ? ' is-alt' : ''}`, x0 - 30, r, r.key, this.actName(r.key), this.scopeOnly(r.key));
        });
        let alt = 0;
        for (const r of runs(k => `${k.a}\u0001${k.c}`)) {
            const [a, c] = r.key.split('\u0001');
            if (c === '') continue;
            if (step?.kind === 'chapter' && a === step.a && c === step.c && !stepRun) stepRun = r;
            bar(`is-chapter${alt++ % 2 ? ' is-alt' : ''}`, x0 - 14, r, c, `${this.actName(a)} › ${this.chapterName(c)}`, this.scopeOnly(a, c));
        }
        // One chapter (or one act) showing: ▲ above it for the previous one, ▼ below its bar for the next.
        if (step) {
            const isAct = step.kind === 'act';
            const run: Run | null = stepRun;
            const top = run ? rowY(run.from) : rowY(0);
            const bottom = run ? rowY(run.to) + CARD_H : rowY(0) + CARD_H;
            const what = isAct ? 'act' : 'chapter';
            const arrow = (to: [string, string | undefined] | null, up: boolean, y: number) => {
                const el = canvas.createDiv({ cls: `sl-chrono-rstep${to ? '' : ' is-disabled'}` });
                setIcon(el, up ? 'chevron-up' : 'chevron-down');
                el.style.left = `${isAct ? x0 - 28 : x0 - 13}px`;
                el.style.top = `${y}px`;
                if (!to) { setTooltip(el, `This is the ${up ? 'first' : 'last'} ${what}.`, { placement: 'right' }); return; }
                const name = to[1] === undefined ? this.actName(to[0]) : `${this.actName(to[0])} › ${this.chapterName(to[1])}`;
                setTooltip(el, `${up ? 'Previous' : 'Next'} ${what}: ${name}`, { placement: 'right' });
                el.addEventListener('click', () => this.setFilter(this.scopeOnly(to[0], to[1])));
            };
            arrow(step.prev, true, isAct ? top - 22 : top - 36);
            arrow(step.next, false, bottom + 3);
        }
    }

    /**
     * StoryLine's own filter bar (search, Active/All/Inactive, and the filter panel with status,
     * act, chapter, POV, characters, location, tags, Kind and presets), under the Chronology's
     * toolbar. Built once per project and kept across renders. A Hide / Fold switch is added to
     * its bar: what happens to scenes the filter leaves out (shared with Focus).
     */
    private renderFilterBar(container: HTMLElement, head: HTMLElement, filter: SceneFilter, show: boolean): void {
        const project = this.sceneManager.activeProject?.filePath ?? '';
        if (!this.filterHost || this.filterHost.dataset.project !== project) {
            this.filterHost?.remove();
            this.filterHost = container.createDiv('sl-chrono-filters');
            this.filterHost.dataset.project = project;
            const comp = new FiltersComponent(this.filterHost, this.sceneManager,
                (f) => this.setFilter(f, true), this.plugin, undefined, filter);
            comp.clearTo = { activeState: 'all' };
            comp.onRender = (bar) => {
                const sw = bar.createDiv('story-line-active-filter sl-chrono-filter-mode');
                setTooltip(sw, 'Scenes the filter leaves out: hide them, or fold them into a "… more" stub. Shared with Focus.');
                for (const [mode, label] of [['hide', 'Hide'], ['fold', 'Fold']] as const) {
                    const b = sw.createEl('button', { cls: `story-line-active-filter-btn${this.focusMode === mode ? ' is-active' : ''}`, text: label });
                    b.addEventListener('click', () => {
                        sw.querySelectorAll('button').forEach(x => x.removeClass('is-active'));
                        b.addClass('is-active');
                        this.setFocusMode(mode);
                    });
                }
            };
            comp.render();
            this.filtersComp = comp;
        }
        if (this.filterHost.parentElement !== container) head.after(this.filterHost);
        else if (head.nextElementSibling !== this.filterHost) container.insertBefore(head, this.filterHost);
        this.filterHost.toggle(show);
        this.filterHost.querySelectorAll('.sl-chrono-filter-mode button').forEach((b, i) => b.toggleClass('is-active', (i === 0) === (this.focusMode === 'hide')));
    }

    /** Scenes in no one's timeline, in reading order. */
    private unplaced(): Scene[] {
        const placed = new Set(Object.keys(this.data?.timelines ?? {}).flatMap(p => this.ids(p)));
        return orderedScenes(this.sceneManager).filter(s => !!s.id && !s.corkboardNote && !placed.has(s.id));
    }

    private suggestions(person: string): Scene[] {
        const inList = new Set(this.ids(person));
        const dismissed = new Set(this.data?.dismissed?.[person] ?? []);
        return orderedScenes(this.sceneManager).filter(s =>
            !!s.id && !s.corkboardNote && !inList.has(s.id) && !dismissed.has(s.id)
            && (this.hasCharacter(s, person) || (!!s.pov && this.canonical(s.pov) === this.canonical(person))));
    }

    private rules(): PlaceRule[] {
        const out: PlaceRule[] = [];
        for (const [person, list] of Object.entries(this.data?.timelines ?? {})) {
            for (const e of list) {
                for (const pl of entryPlace(e)) {
                    out.push({ person, scene: entryId(e), rel: pl.rel, otherPerson: pl.person, otherScene: pl.scene });
                }
            }
        }
        return out;
    }

    private async setPlace(person: string, id: string, update: (place: ChronologyPlace[]) => ChronologyPlace[]): Promise<void> {
        const list = this.data?.timelines[person];
        if (!list) return;
        const i = list.findIndex(e => entryId(e) === id);
        if (i < 0) return;
        const e = list[i];
        const obj = typeof e === 'string' ? { scene: e } : { ...e };
        list[i] = compactEntry({ ...obj, place: update(entryPlace(e).slice()) });
        await this.save();
    }

    private pickPlace(person: string, id: string, rel: PlaceRel): void {
        const options: { label: string; person: string; scene: string }[] = [];
        for (const other of Object.keys(this.data?.timelines ?? {})) {
            if (other === person) continue;
            for (const oid of this.ids(other)) {
                const s = this.scenesById.get(oid);
                options.push({ label: `${other} · ${s ? sceneLabel(s) : oid}`, person: other, scene: oid });
            }
        }
        const labels = options.map(o => o.label);
        const s = this.scenesById.get(id);
        new StringPickModal(this.app, labels, `${s ? sceneLabel(s) : id}: ${REL_LABEL[rel].toLowerCase()}…`, (label) => {
            const o = options[labels.indexOf(label)];
            void this.setPlace(person, id, place => [
                ...place.filter(p => !(p.person === o.person && p.scene === o.scene)),
                { rel, person: o.person, scene: o.scene },
            ]);
        }).open();
    }

    private placeText(pl: ChronologyPlace): string {
        const s = this.scenesById.get(pl.scene);
        return `${REL_LABEL[pl.rel]} ${pl.person} · ${s ? sceneLabel(s) : pl.scene}`;
    }

    // ── Render ─────────────────────────────────────────

    private render(): void {
        const container = this.containerEl.children[1] as HTMLElement;
        const scroll = container.querySelector('.sl-chrono-scroll');
        const keep = scroll ? { top: scroll.scrollTop, left: scroll.scrollLeft } : null;
        // Keep the filter bar's element (it holds the open panel and the search box's focus).
        for (const ch of Array.from(container.children)) if (ch !== this.filterHost) ch.remove();
        container.addClass('sl-chrono-container');
        applyMobileClass(container);

        const toolbar = container.createDiv('story-line-toolbar');
        if (this.filterHost?.parentElement === container) container.insertBefore(toolbar, this.filterHost);
        this.filterHost?.hide();
        const titleRow = toolbar.createDiv('story-line-title-row');
        titleRow.createEl('h3', { cls: 'story-line-view-title', text: 'StoryLine' });
        renderViewSwitcher(toolbar, CHRONOLOGY_VIEW_TYPE, this.plugin, this.leaf);

        this.scenesById.clear();
        for (const s of this.sceneManager.getAllScenes()) if (s.id) this.scenesById.set(s.id, s);
        this.readerIds = orderedScenes(this.sceneManager).filter(s => !!s.id && !s.inactive && !s.corkboardNote).map(s => s.id!);

        const error = this.plugin.chronology.getLoadError();
        if (error) {
            container.createDiv({ cls: 'sl-chrono-empty', text: error });
            return;
        }
        if (!this.data) {
            const empty = container.createDiv('sl-chrono-empty');
            empty.createEl('p', { text: `No chronology yet. It lives in ${this.plugin.chronology.getPath()}.` });
            const btn = empty.createEl('button', { cls: 'mod-cta', text: 'Start a chronology' });
            btn.addEventListener('click', async () => {
                this.data = emptyChronology();
                await this.save();
                this.pickPerson();
            });
            return;
        }

        const people = Object.keys(this.data.timelines);
        const head = container.createDiv('sl-chrono-head');
        const addPerson = head.createEl('button', { cls: 'sl-chrono-btn' });
        setIcon(addPerson.createSpan({ cls: 'sl-chrono-btn-icon' }), 'plus');
        addPerson.createSpan({ text: 'Add column' });
        setTooltip(addPerson, 'Add a character, item, organisation or place');
        addPerson.addEventListener('click', () => this.pickPerson());
        const hidden = this.getHidden();
        const focus = this.focus;
        this.focusCol = focus;
        const linked = focus ? this.connectedTo(focus) : null;
        // Focus decides on its own: the focused column and everything it connects to, hidden or not.
        const extras = focus ? this.focusExtras : new Set<string>();
        // Every column, the Reader last. Focus brings the Reader along unless it's hidden in Columns.
        const columns = people.length ? [...people, READER] : people;
        const allVisible = columns.filter(p => linked ? linked.has(p) || extras.has(p) || (p === READER && !hidden.has(p)) : !hidden.has(p));
        if (people.length) {
            const shown = columns.filter(p => !hidden.has(p)).length;
            const colsBtn = head.createEl('button', { cls: 'sl-chrono-btn' });
            setIcon(colsBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), hidden.size ? 'eye-off' : 'eye');
            colsBtn.createSpan({ text: hidden.size ? `Columns ${shown}/${columns.length}` : 'Columns' });
            setTooltip(colsBtn, focus ? 'Show or hide columns. Focus is on, so it decides what shows until you clear it.' : 'Show or hide columns: people, places, items…');
            colsBtn.addEventListener('click', (e) => this.showColumnsMenu(e, columns));

            const focusBtn = head.createEl('button', { cls: `sl-chrono-btn${focus ? ' is-open' : ''}` });
            setIcon(focusBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), 'focus');
            focusBtn.createSpan({ text: focus ? `Focus: ${focus}` : 'Focus' });
            setTooltip(focusBtn, focus
                ? `Showing ${focus}, and in the ${allVisible.length - 1} column${allVisible.length === 2 ? '' : 's'} it connects to, only the scenes that relate to it; the rest are ${this.focusMode === 'fold' ? 'folded' : 'left out'}. Click to change or clear.`
                : 'Pick a column to see only it and what relates to it in other columns.');
            focusBtn.addEventListener('click', (e) => this.showFocusMenu(e, columns));
        }
        const filter = this.getFilter();
        this.filtering = isFiltering(filter);
        this.filteredIds = new Set(this.filtering
            ? this.sceneManager.queryService.getFilteredScenes(filter).map(sc => sc.id).filter((x): x is string => !!x) : []);
        const connBtn = head.createEl('button', { cls: `sl-chrono-btn${this.connectionsOnly ? ' is-open' : ''}` });
        setIcon(connBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), 'spline');
        const cmode = this.connectionsMode;
        connBtn.createSpan({ text: cmode === 'fold' ? 'Connections only (folded)' : 'Connections only' });
        setTooltip(connBtn, cmode === 'off'
            ? 'Show only scenes that connect to another column (a shared scene, a link end or a placement rule).'
            : `Showing only connected scenes; the rest are ${cmode === 'hide' ? 'hidden' : 'folded'}. Click to change.`);
        connBtn.addEventListener('click', (e) => {
            const menu = new Menu();
            menu.addItem(i => i.setTitle('Show every scene').setChecked(cmode === 'off').onClick(() => this.setConnectionsMode('off')));
            menu.addItem(i => i.setTitle('Hide unconnected scenes').setChecked(cmode === 'hide').onClick(() => this.setConnectionsMode('hide')));
            menu.addItem(i => i.setTitle('Fold unconnected scenes').setChecked(cmode === 'fold').onClick(() => this.setConnectionsMode('fold')));
            menu.showAtMouseEvent(e);
        });
        const unplaced = this.unplaced();
        const unplacedBtn = head.createEl('button', { cls: `sl-chrono-btn${this.unplacedOpen ? ' is-open' : ''}` });
        setIcon(unplacedBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), 'inbox');
        unplacedBtn.createSpan({ text: `Unplaced ${unplaced.length}` });
        setTooltip(unplacedBtn, 'Scenes in no one\'s timeline');
        unplacedBtn.addEventListener('click', () => { this.unplacedOpen = !this.unplacedOpen; this.render(); });

        this.renderFilterBar(container, head, filter, !!people.length);

        const shownIds = this.displayIds(allVisible);
        // Hiding scenes (Acts in Hide mode, or Connections only: hide): a column left with nothing drops out.
        const visible = (this.filtering && this.focusMode === 'hide') || this.connectionsMode === 'hide'
            ? allVisible.filter(p => p === focus || (shownIds.get(p)?.length ?? 0) > 0) : allVisible;
        const shownCols = new Set(visible);
        this.shownNow = shownCols;
        this.ownersAll.clear();
        for (const p of people) for (const id of this.ids(p)) (this.ownersAll.get(id) ?? this.ownersAll.set(id, new Set()).get(id)!).add(p);
        const rules = this.rules().filter(r => shownCols.has(r.person) && shownCols.has(r.otherPerson)
            && (shownIds.get(r.person)?.includes(r.scene) ?? false) && (shownIds.get(r.otherPerson)?.includes(r.otherScene) ?? false));
        const layout = layoutChronology(visible.map(p => ({ person: p, ids: shownIds.get(p) ?? [] })), rules, READER);
        this.renderChecks(head, people, layout.rejected);
        if (this.linking) {
            const l = this.linking;
            const from = this.scenesById.get(l.from);
            const bar = container.createDiv('sl-chrono-linkbar');
            bar.createSpan({ text: `Linking from ${from ? sceneLabel(from) : l.from}: click the scene where it ends in ${l.person}'s column.` });
            const open = bar.createEl('button', { cls: 'sl-chrono-btn', text: 'Leave open' });
            open.addEventListener('click', () => this.finishLink(undefined));
            const cancel = bar.createEl('button', { cls: 'sl-chrono-btn', text: 'Cancel' });
            cancel.addEventListener('click', () => { this.linking = null; this.render(); });
        }
        if (this.unplacedOpen) this.renderUnplaced(container, unplaced, visible);

        if (people.length === 0) {
            container.createDiv({ cls: 'sl-chrono-empty', text: 'Add a person to start their timeline.' });
            return;
        }
        if (visible.length === 0) {
            container.createDiv({ cls: 'sl-chrono-empty', text: this.filtering && allVisible.length
                ? 'Nothing in these columns matches the filter. Change or clear it (the filter button) to show more.'
                : 'Every column is hidden. Use Columns to show them again.' });
            return;
        }

        const newScroll = container.createDiv('sl-chrono-scroll');
        // Link brackets sit to the left of each column; nested ones need more room.
        const spansByPerson = new Map<string, LinkSpan[]>();
        for (const p of layout.columns) spansByPerson.set(p, linkSpansFor(p, this.ids(p), this.data.links).spans);
        const maxTrack = Math.max(-1, ...[...spansByPerson.values()].flat().map(sp => sp.track));
        const brRoom = maxTrack < 0 ? 0 : 10 + maxTrack * TRACK_W;
        const gap = COL_GAP + Math.max(0, brRoom - 24);
        // Room on the left: link brackets, or the Reader's act and chapter bars.
        const lead = Math.max(brRoom, layout.columns[0] === READER ? READER_GUTTER : 0);
        const width = PAD * 2 + lead + layout.columns.length * COL_W + (layout.columns.length - 1) * gap;
        const colX = (c: number) => PAD + lead + c * (COL_W + gap);
        // Scoped to one chapter with the Reader showing: leave room above for the ▲ arrow.
        const step = layout.columns[0] === READER ? this.scopeStep() : null;
        const top0 = PAD + (step ? 22 : 0);
        const rowY = (r: number) => top0 + r * ROW_H;

        // Column headers (sticky) with suggestion trays.
        const headers = newScroll.createDiv('sl-chrono-headers');
        headers.style.width = `${width}px`;
        layout.columns.forEach((person, c) => {
            const h = headers.createDiv(`sl-chrono-colhead${person === focus ? ' is-focus' : ''}`);
            h.setAttr('data-person', person);
            h.style.left = `${colX(c)}px`;
            h.style.width = `${COL_W}px`;
            const top = h.createDiv('sl-chrono-colhead-top');
            this.renderAvatar(top, person);
            top.createSpan({ cls: 'sl-chrono-person', text: person });
            top.createSpan({ cls: 'sl-chrono-count', text: String(this.ids(person).length) });
            if (person === layout.anchor) setTooltip(top, 'Longest timeline: the other columns line up against it.');
            top.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                const menu = new Menu();
                menu.addItem(i => person === focus
                    ? i.setTitle('Clear focus').setIcon('x').onClick(() => this.setFocus(null))
                    : i.setTitle(`Focus on ${person}`).setIcon('focus').onClick(() => this.setFocus(person)));
                if (person !== READER) menu.addItem(i => i.setTitle('Rename column…').setIcon('pencil').onClick(() => this.pickRename(person)));
                menu.addItem(i => i.setTitle(`Hide ${person}`).setIcon('eye-off').onClick(() => {
                    if (this.focus && this.focusExtras.has(person)) {
                        const extra = this.focusExtras; extra.delete(person); this.setFocusExtras(extra); this.render(); return;
                    }
                    const next = this.getHidden(); next.add(person); this.setHidden(next);
                }));
                menu.showAtMouseEvent(e);
            });
            if (person === READER) {
                setTooltip(top, 'The Reader: the book\'s reading order from StoryLine, without inactive scenes. Read-only here; reorder scenes in StoryLine.');
                return;
            }
            const add = top.createEl('button', { cls: 'sl-chrono-add-btn' });
            setIcon(add, 'plus');
            setTooltip(add, `Add a scene to ${person}'s timeline`);
            add.addEventListener('click', () => {
                const inList = new Set(this.ids(person));
                const scenes = orderedScenes(this.sceneManager).filter(s => s.id && !s.corkboardNote && !inList.has(s.id));
                new ScenePickModal(this.app, scenes, `Add to ${person}'s timeline…`, (s) => this.placeSuggestion(person, s)).open();
            });
            const sugg = this.suggestions(person);
            const toggle = top.createEl('button', { cls: 'sl-chrono-tray-toggle' });
            setIcon(toggle.createSpan({ cls: 'sl-chrono-btn-icon' }), 'lightbulb');
            toggle.createSpan({ text: String(sugg.length) });
            toggle.toggleClass('is-open', this.openTrays.has(person));
            toggle.toggleClass('is-empty', sugg.length === 0);
            setTooltip(toggle, `Suggestions: ${sugg.length} scene${sugg.length === 1 ? '' : 's'} that list ${person} in characters but aren't in this timeline. Click one to add it, or drag it into place.`);
            toggle.addEventListener('click', () => {
                if (this.openTrays.has(person)) this.openTrays.delete(person); else this.openTrays.add(person);
                this.render();
            });
            if (this.openTrays.has(person) && !this.dragging) {
                const tray = h.createDiv('sl-chrono-tray');
                if (sugg.length === 0) tray.createDiv({ cls: 'sl-chrono-tray-empty', text: 'No suggestions.' });
                for (const s of sugg) {
                    const chip = tray.createDiv('sl-chrono-chip');
                    chip.draggable = true;
                    const plus = chip.createSpan({ cls: 'sl-chrono-chip-add' });
                    setIcon(plus, 'plus');
                    setTooltip(plus, `Add to ${person}'s timeline`);
                    plus.addEventListener('click', (e) => { e.stopPropagation(); this.placeSuggestion(person, s); });
                    const label = chip.createSpan({ cls: 'sl-chrono-chip-label', text: sceneLabel(s) });
                    setTooltip(label, `${plainText(s.synopsis) || sceneLabel(s)}\n\nDrag into the column to place it.`);
                    chip.addEventListener('dragstart', (e) => this.startDrag(e, { id: s.id!, from: 'tray' }));
                    const x = chip.createSpan({ cls: 'sl-chrono-chip-x' });
                    setIcon(x, 'x');
                    setTooltip(x, 'Dismiss');
                    x.addEventListener('click', (e) => { e.stopPropagation(); void this.dismiss(person, s.id!); });
                }
            }
        });

        const canvas = newScroll.createDiv('sl-chrono-canvas');
        canvas.style.width = `${width}px`;
        canvas.style.height = `${rowY(Math.max(1, layout.rowCount)) + ROW_H + PAD}px`;

        // Join lines and link brackets underneath the cards.
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('class', 'sl-chrono-svg');
        svg.setAttribute('width', String(width));
        svg.setAttribute('height', canvas.style.height.replace('px', ''));
        canvas.appendChild(svg);
        // A line between two cards. Next-door columns get a straight line or a curve.
        // A line that would pass behind other cards runs along the empty gap between
        // rows instead, so it never looks attached to a card it isn't about.
        const occupied = new Set(layout.cells.map(x => `${layout.columns.indexOf(x.person)}:${x.row}`));
        const gapH = ROW_H - CARD_H;
        const connector = (colA: number, rowA: number, colB: number, rowB: number): string => {
            const [c1, r1, c2, r2] = colA <= colB ? [colA, rowA, colB, rowB] : [colB, rowB, colA, rowA];
            const x1 = colX(c1) + COL_W, y1 = rowY(r1) + CARD_H / 2;
            const x2 = colX(c2), y2 = rowY(r2) + CARD_H / 2;
            let blocked = false;
            for (let c = c1 + 1; c < c2 && !blocked; c++) {
                for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) if (occupied.has(`${c}:${r}`)) { blocked = true; break; }
            }
            if (!blocked) {
                if (r1 === r2) return `M ${x1} ${y1} H ${x2}`;
                const mid = (x1 + x2) / 2;
                return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
            }
            const yGap = r2 < r1 ? rowY(r1) - gapH / 2 : rowY(r1) + CARD_H + gapH / 2;
            const xa = x1 + 10, xb = x2 - brRoom - 6;
            return roundedPath([[x1, y1], [xa, y1], [xa, yGap], [xb, yGap], [xb, y2], [x2, y2]], 5);
        };
        // Each line sits in a group with a wide invisible copy to catch the mouse. Hover a line to
        // bring it forward, thicken it and ring the cards at its ends; hover a card to light its lines.
        this.linesByCard.clear();
        this.lit = { key: null, top: null, cards: [] };
        canvas.addEventListener('mousemove', e => this.hoverAt(canvas, svg, e.target));
        canvas.addEventListener('mouseleave', () => this.hoverAt(canvas, svg, null));
        const label = (id: string) => { const sc = this.scenesById.get(id); return sc ? sceneLabel(sc) : id; };
        const addLine = (path: SVGPathElement, a: string, b: string, tip: string) => {
            const g = document.createElementNS(svgNS, 'g');
            g.setAttribute('class', 'sl-chrono-line');
            const hit = document.createElementNS(svgNS, 'path');
            hit.setAttribute('d', path.getAttribute('d') ?? '');
            hit.setAttribute('class', 'sl-chrono-line-hit');
            const t = document.createElementNS(svgNS, 'title');
            t.textContent = tip;
            hit.appendChild(t);
            g.append(path, hit);
            svg.appendChild(g);
            this.lineInfo.set(hit, { g, a, b });
            for (const k of [a, b]) this.linesByCard.set(k, [...(this.linesByCard.get(k) ?? []), g]);
        };
        for (const j of layout.joins) {
            const path = document.createElementNS(svgNS, 'path');
            path.setAttribute('d', connector(j.fromCol, j.fromRow, j.toCol, j.toRow));
            path.setAttribute('class', `sl-chrono-join${j.fromRow === j.toRow ? '' : ' is-diagonal'}`);
            const pa = layout.columns[j.fromCol], pb = layout.columns[j.toCol];
            addLine(path, `${pa}\u0000${j.id}`, `${pb}\u0000${j.id}`, `${label(j.id)}\n${pa} ↔ ${pb}: the same scene`);
        }
        // Placement rules: dotted, so "related by a rule" never looks like "the same scene".
        // Before/after get an arrow pointing to the later card.
        const marker = document.createElementNS(svgNS, 'marker');
        marker.setAttribute('id', 'sl-chrono-rule-arrow');
        marker.setAttribute('viewBox', '0 0 8 8');
        marker.setAttribute('refX', '7');
        marker.setAttribute('refY', '4');
        marker.setAttribute('markerWidth', '7');
        marker.setAttribute('markerHeight', '7');
        marker.setAttribute('orient', 'auto-start-reverse');
        const tip = document.createElementNS(svgNS, 'path');
        tip.setAttribute('d', 'M 0 0 L 8 4 L 0 8 z');
        tip.setAttribute('class', 'sl-chrono-rule-tip');
        marker.appendChild(tip);
        const defs = document.createElementNS(svgNS, 'defs');
        defs.appendChild(marker);
        svg.appendChild(defs);
        const cellRow = new Map(layout.cells.map(x => [`${x.person}\u0000${x.id}`, x.row] as const));
        for (const r of rules) {
            const ra = cellRow.get(`${r.person}\u0000${r.scene}`), rb = cellRow.get(`${r.otherPerson}\u0000${r.otherScene}`);
            const ca = layout.columns.indexOf(r.person), cb = layout.columns.indexOf(r.otherPerson);
            if (ra === undefined || rb === undefined || ca < 0 || cb < 0 || ca === cb) continue;
            const path = document.createElementNS(svgNS, 'path');
            path.setAttribute('d', connector(ca, ra, cb, rb));
            path.setAttribute('class', 'sl-chrono-rule');
            if (r.rel !== 'with') {
                // The path runs left to right. Arrow at the end that happened later.
                const thisIsLeft = ca < cb;
                const laterIsOther = r.rel === 'before';
                const arrowAtEnd = thisIsLeft === laterIsOther;
                path.setAttribute(arrowAtEnd ? 'marker-end' : 'marker-start', 'url(#sl-chrono-rule-arrow)');
            }
            addLine(path, `${r.person}\u0000${r.scene}`, `${r.otherPerson}\u0000${r.otherScene}`,
                `${r.person} · ${label(r.scene)}\n${REL_LABEL[r.rel].toLowerCase()}\n${r.otherPerson} · ${label(r.otherScene)}`);
        }
        const rowOf = new Map<string, number>(); // `${person}\u0000${id}` -> row
        for (const cell of layout.cells) rowOf.set(`${cell.person}\u0000${cell.id}`, cell.row);
        layout.columns.forEach((person, c) => {
            const rowById = new Map(layout.cells.filter(x => x.person === person).map(x => [x.id, x.row] as const));
            const ids = this.ids(person);
            for (const sp of spansByPerson.get(person) ?? []) {
                const r0 = rowById.get(ids[sp.start]), r1 = rowById.get(ids[sp.end]);
                if (r0 === undefined || r1 === undefined) continue;
                const yTop = rowY(r0) + CARD_H / 2;
                const yBot = sp.open ? rowY(r1) + CARD_H + 10 : rowY(r1) + CARD_H / 2;
                const tick = colX(c) - 2, x = colX(c) - 8 - sp.track * TRACK_W;
                const d = sp.open ? `M ${tick} ${yTop} H ${x} V ${yBot}` : `M ${tick} ${yTop} H ${x} V ${yBot} H ${tick}`;
                const g = document.createElementNS(svgNS, 'g');
                const br = document.createElementNS(svgNS, 'path');
                br.setAttribute('d', d);
                br.setAttribute('class', `sl-chrono-bracket${sp.open ? (sp.link.open ? ' is-open' : ' is-unfinished') : ''}`);
                const hit = document.createElementNS(svgNS, 'path');
                hit.setAttribute('d', d);
                hit.setAttribute('class', 'sl-chrono-bracket-hit');
                const t = document.createElementNS(svgNS, 'title');
                t.textContent = `${this.linkText(sp.link)}\nClick to edit.`;
                hit.appendChild(t);
                hit.addEventListener('click', (e) => this.showLinkMenu(e, sp.linkIndex));
                hit.addEventListener('contextmenu', (e) => { e.preventDefault(); this.showLinkMenu(e, sp.linkIndex); });
                g.append(br, hit);
                svg.appendChild(g);
            }
        });

        // Cards and add-gaps.
        layout.columns.forEach((person, c) => {
            const list = this.entriesOf(person);
            const cells = layout.cells.filter(x => x.person === person).sort((a, b) => a.index - b.index);
            // Gap before each card and one after the last.
            const gapRows: { row: number; index: number }[] = cells.filter(cell => !cell.id.startsWith(STUB)).map((cell, k) => ({
                row: cell.row, index: this.indexInList(list, cell.id, k),
            }));
            const last = cells.length ? cells[cells.length - 1].row + 1 : 0;
            gapRows.push({ row: last, index: list.length });
            if (cells.length === 0 && this.dragging) {
                for (let r = 0; r < Math.max(1, layout.rowCount); r++) this.renderSlot(canvas, person, 0, colX(c), rowY(r));
                return;
            }
            if (cells.length === 0) {
                const empty = canvas.createDiv('sl-chrono-empty-col');
                empty.style.left = `${colX(c)}px`;
                empty.style.top = `${rowY(0)}px`;
                empty.style.width = `${COL_W}px`;
                empty.style.height = `${CARD_H}px`;
                setIcon(empty.createSpan({ cls: 'sl-chrono-btn-icon' }), 'plus');
                empty.createSpan({ text: 'Add scene' });
                empty.addEventListener('click', (e) => this.showAddMenu(e, person, 0));
                this.makeDropTarget(empty, person, 0);
                return;
            }
            if (this.dragging && person !== READER) {
                // Slots only where this column has no card, so nothing moves.
                // A slot inserts after the column's cards above it.
                const taken = new Set(cells.map(x => x.row));
                const lastRow = Math.max(layout.rowCount - 1, cells[cells.length - 1].row + 1);
                for (let r = 0; r <= lastRow; r++) {
                    if (taken.has(r)) continue;
                    const above = cells.filter(x => x.row < r);
                    const index = above.length
                        ? this.indexInList(list, above[above.length - 1].id, above[above.length - 1].index) + 1
                        : 0;
                    this.renderSlot(canvas, person, index, colX(c), rowY(r));
                }
            } else if (!this.isPartial(person)) {
                for (const g of gapRows) this.renderGap(canvas, person, g.index, colX(c), rowY(g.row) - (ROW_H - CARD_H) / 2 - 1);
            }

            for (const cell of cells) {
                if (cell.id.startsWith(STUB)) { this.renderStub(canvas, cell.id, colX(c), rowY(cell.row)); continue; }
                const listIndex = this.indexInList(list, cell.id, cell.index);
                this.renderCard(canvas, person, list[listIndex], listIndex, colX(c), rowY(cell.row));
            }
        });

        if (layout.columns[0] === READER) this.renderReaderBars(canvas, layout, colX(0), rowY, step);
        if (keep) { newScroll.scrollTop = keep.top; newScroll.scrollLeft = keep.left; }
        const reveal = this.pendingReveal;
        this.pendingReveal = null;
        if (reveal) this.showReveal(newScroll, canvas, headers, reveal, colX, layout.columns);
    }

    /**
     * Hover highlighting, driven from one canvas-wide mousemove so there is only ever one
     * highlight and it can't get stuck. Over a line: copy it onto a top layer (bold, in front)
     * and ring its end cards. Over a card: copy all its lines. Anywhere else: clear.
     * Copies are drawn on their own layer so nothing under the mouse is moved in the DOM.
     */
    private hoverAt(canvas: HTMLElement, svg: SVGSVGElement, target: EventTarget | null): void {
        const el = target instanceof Element ? target : null;
        const hit = el?.closest('.sl-chrono-line-hit') ?? null;
        const card = hit ? null : el?.closest<HTMLElement>('.sl-chrono-card') ?? null;
        let key: string | null = null, lines: SVGGElement[] = [], endKeys: string[] = [];
        const info = hit ? this.lineInfo.get(hit) : undefined;
        if (info) { key = `l:${info.a}\u0001${info.b}`; lines = [info.g]; endKeys = [info.a, info.b]; }
        else if (card) {
            const k = `${card.getAttr('data-person') ?? ''}\u0000${card.getAttr('data-id') ?? ''}`;
            lines = this.linesByCard.get(k) ?? [];
            if (lines.length) key = `c:${k}`;
        }
        if (key === this.lit.key) return;
        this.lit.top?.remove();
        for (const c of this.lit.cards) c.removeClass('is-line-end');
        this.lit = { key, top: null, cards: [] };
        if (!key) return;
        const top = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        top.setAttribute('class', 'sl-chrono-line is-hover sl-chrono-line-top');
        for (const g of lines) { const p = g.firstElementChild; if (p) top.appendChild(p.cloneNode(true)); }
        svg.appendChild(top);
        const cards = Array.from(canvas.querySelectorAll<HTMLElement>('.sl-chrono-card'))
            .filter(c => endKeys.includes(`${c.getAttr('data-person') ?? ''}\u0000${c.getAttr('data-id') ?? ''}`));
        for (const c of cards) c.addClass('is-line-end');
        this.lit = { key, top, cards };
    }

    /**
     * After revealing columns: centre the card we came from (and, if they fit,
     * the new cards with it), and briefly highlight it, the new cards and the
     * new columns, so you can see what arrived and where you were.
     */
    private showReveal(scroll: HTMLElement, canvas: HTMLElement, headers: HTMLElement,
        reveal: { from: { person: string; id: string }; targets: Map<string, string> },
        colX: (c: number) => number, columns: string[]): void {
        const cards = Array.from(canvas.querySelectorAll<HTMLElement>('.sl-chrono-card'));
        const find = (person: string, id: string) => cards.find(c => c.getAttr('data-person') === person && c.getAttr('data-id') === id);
        const origin = find(reveal.from.person, reveal.from.id);
        const arrived = [...reveal.targets].map(([p, id]) => find(p, id)).filter((x): x is HTMLElement => !!x);
        const flash = (el: HTMLElement, cls: string) => {
            el.addClass(cls);
            window.setTimeout(() => el.removeClass(cls), 2400);
        };
        // Centre on the card we came from; widen to include the new cards when they fit on screen.
        const anchor = origin ?? arrived[0];
        if (anchor) {
            const view = scroll.getBoundingClientRect();
            const boxes = [anchor, ...arrived].map(el => el.getBoundingClientRect());
            const left = Math.min(...boxes.map(b => b.left)), right = Math.max(...boxes.map(b => b.right));
            const a = anchor.getBoundingClientRect();
            const midX = right - left <= view.width - 40 ? (left + right) / 2 : (a.left + a.right) / 2;
            scroll.scrollLeft += midX - (view.left + view.width / 2);
            scroll.scrollTop += (a.top + a.bottom) / 2 - (view.top + view.height / 2);
        }
        if (origin) flash(origin, 'is-reveal-origin');
        for (const el of arrived) flash(el, 'is-revealed');
        // Too far apart to show both: say where the new card is, with a link to jump there and back.
        const view = scroll.getBoundingClientRect();
        const offscreen = arrived.filter(el => {
            const b = el.getBoundingClientRect();
            return b.right < view.left || b.left > view.right || b.bottom < view.top || b.top > view.bottom;
        });
        if (offscreen.length && origin) {
            const frag = createFragment();
            const names = offscreen.map(el => el.getAttr('data-person') ?? '');
            frag.appendText(`Showing ${names.join(' and ')}, off screen. `);
            const go = frag.createEl('a', { text: 'Jump to it', href: '#' });
            frag.appendText(' · ');
            const back = frag.createEl('a', { text: 'Back', href: '#' });
            const jump = (el: HTMLElement, cls: string) => (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation(); // keep the notice open, so you can go there and back
                el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
                el.removeClass(cls);
                window.setTimeout(() => flash(el, cls), 50);
            };
            go.addEventListener('click', jump(offscreen[0], 'is-revealed'));
            back.addEventListener('click', jump(origin, 'is-reveal-origin'));
            new Notice(frag, 8000);
        }
        for (const person of reveal.targets.keys()) {
            const c = columns.indexOf(person);
            if (c < 0) continue;
            const band = canvas.createDiv('sl-chrono-col-flash');
            band.style.left = `${colX(c) - 6}px`;
            band.style.width = `${COL_W + 12}px`;
            window.setTimeout(() => band.remove(), 2400);
            const head = Array.from(headers.querySelectorAll<HTMLElement>('.sl-chrono-colhead')).find(h => h.getAttr('data-person') === person);
            if (head) flash(head, 'is-revealed');
        }
    }

    /**
     * A faint badge on a card that ties into columns that aren't showing: the
     * same scene in a hidden column, or a placement rule with one. Hover says
     * who; click to show them.
     */
    private renderHiddenLinks(card: HTMLElement, person: string, id: string, hasPin: boolean): void {
        const why = new Map<string, string[]>();
        const target = new Map<string, string>(); // column -> the scene in it that ties back
        const add = (col: string, reason: string, scene: string) => {
            // Only ties you could see by showing the column: not to scenes the filter hides.
            if (this.shownNow.has(col) || !this.inScope(scene)) return;
            why.set(col, [...(why.get(col) ?? []), reason]);
            if (!target.has(col) || scene === id) target.set(col, scene);
        };
        for (const p of this.ownersAll.get(id) ?? []) if (p !== person) add(p, 'same scene', id);
        for (const r of this.rules()) {
            if (r.person === person && r.scene === id) {
                const s = this.scenesById.get(r.otherScene);
                add(r.otherPerson, `${REL_LABEL[r.rel].toLowerCase()} ${s ? sceneLabel(s) : r.otherScene}`, r.otherScene);
            } else if (r.otherPerson === person && r.otherScene === id) {
                const s = this.scenesById.get(r.scene);
                add(r.person, `${s ? sceneLabel(s) : r.scene} ${REL_LABEL[r.rel].toLowerCase()} this`, r.scene);
            }
        }
        if (!why.size) return;
        const cols = [...why.keys()];
        const badge = card.createSpan({ cls: `sl-chrono-hidden-links${hasPin ? ' has-pin' : ''}` });
        setIcon(badge.createSpan({ cls: 'sl-chrono-hidden-links-icon' }), 'eye-off');
        badge.createSpan({ text: String(cols.length) });
        setTooltip(badge, `Also tied to ${cols.length === 1 ? 'a hidden column' : `${cols.length} hidden columns`}:\n`
            + cols.map(c => `${c} (${why.get(c)!.join('; ')})`).join('\n') + '\n\nClick to show.', { placement: 'top' });
        badge.addEventListener('click', (e) => {
            e.stopPropagation();
            const menu = new Menu();
            const from = { person, id };
            for (const c of cols) menu.addItem(i => i.setTitle(`Show ${this.kindLabel(c).toLowerCase()}: ${c}`).setIcon('eye').onClick(() => this.revealColumns([c], from, target)));
            if (cols.length > 1) {
                menu.addSeparator();
                menu.addItem(i => i.setTitle(`Show all ${cols.length}`).setIcon('eye').onClick(() => this.revealColumns(cols, from, target)));
            }
            menu.showAtMouseEvent(e);
        });
    }

    /** A drop slot, shown only while dragging. */
    private renderSlot(canvas: HTMLElement, person: string, index: number, x: number, y: number): void {
        const slot = canvas.createDiv('sl-chrono-slot');
        slot.style.left = `${x}px`;
        slot.style.top = `${y}px`;
        slot.style.width = `${COL_W}px`;
        slot.style.height = `${CARD_H}px`;
        slot.setText('Drop here');
        this.makeDropTarget(slot, person, index);
    }

    /** Position in the raw list of the k-th unique entry (duplicates are skipped by the layout). */
    private indexInList(list: ChronologyEntry[], id: string, fallback: number): number {
        const i = list.findIndex(e => entryId(e) === id);
        return i >= 0 ? i : fallback;
    }

    /** Codex portrait for a column header, or the person's initials when there isn't one. */
    private renderAvatar(parent: HTMLElement, person: string): void {
        const char = this.entity(person);
        const el = parent.createDiv('sl-chrono-avatar');
        if (person === READER) { el.addClass('is-thing', 'is-icon'); setIcon(el, 'book-open'); return; }
        if (char && char.category !== 'character') el.addClass('is-thing');
        const initials = () => {
            el.empty();
            const icon = char ? ENTITY_ICONS[char.category] : undefined;
            if (icon) { el.addClass('is-icon'); setIcon(el, icon); return; }
            el.addClass('is-initials');
            el.setText(person.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join(''));
        };
        const src = char?.image ? resolveImagePath(this.app, char.image, this.sceneManager.getSceneFolder()) : '';
        if (src) {
            const img = el.createEl('img', { attr: { src, alt: person } });
            img.onerror = initials;
        } else {
            initials();
        }
        const charPath = char?.filePath;
        if (char && charPath) {
            el.addClass('is-link');
            setTooltip(el, `Open ${char.name}${char.category === 'character' ? ' in the Codex' : ` (${char.category})`}`);
            el.addEventListener('click', () => {
                const file = this.app.vault.getAbstractFileByPath(charPath);
                if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file);
            });
        }
    }

    private renderCard(canvas: HTMLElement, person: string, entry: ChronologyEntry, index: number, x: number, y: number): void {
        const id = entryId(entry);
        const scene = this.scenesById.get(id);
        const card = canvas.createDiv('sl-chrono-card');
        card.setAttr('data-person', person);
        card.setAttr('data-id', id);
        card.style.left = `${x}px`;
        card.style.top = `${y}px`;
        card.style.width = `${COL_W}px`;
        card.style.height = `${CARD_H}px`;
        const note = entryNote(entry);
        if (!scene) {
            card.addClass('is-missing');
            card.createDiv({ cls: 'sl-chrono-card-title', text: 'Missing scene' });
            card.createDiv({ cls: 'sl-chrono-card-sub', text: id });
        } else {
            if (scene.pov && this.canonical(scene.pov) === this.canonical(person)) card.addClass('is-pov');
            if (this.isOffpage(scene)) card.addClass('is-offpage');
            if (scene.inactive) card.addClass('is-inactive');
            const kind = this.sceneKind(scene);
            const titleEl = card.createDiv({ cls: 'sl-chrono-card-title' });
            if (kind) {
                const known = KINDS[kind];
                card.addClass('is-beat', `is-kind-${known?.style ?? 'other'}`);
                const k = titleEl.createSpan({ cls: 'sl-chrono-kind' });
                setIcon(k, this.sceneIcon(scene) ?? known?.icon ?? 'tag');
                if (!k.querySelector('svg')) setIcon(k, known?.icon ?? 'tag');
                if (!known) titleEl.createSpan({ cls: 'sl-chrono-kind-label', text: kind });
            }
            titleEl.appendText(sceneLabel(scene));
            card.createDiv({ cls: 'sl-chrono-card-sub', text: plainText(note ?? scene.synopsis) });
            const tip = [kind ? `${kind[0].toUpperCase()}${kind.slice(1)}` : '', plainText(scene.synopsis), note ? `${person}: ${note}` : '', scene.pov ? `POV: ${scene.pov}` : '']
                .filter(Boolean).join('\n\n');
            if (tip) setTooltip(card, tip, { placement: 'right' });
            card.addEventListener('click', (e) => {
                if (this.linking) {
                    if (this.linking.person !== person) { new Notice(`Pick the end in ${this.linking.person}'s column. A link's ends are in the same timeline.`); return; }
                    if (id === this.linking.from) { new Notice('Pick a different scene for the end, or choose to leave it open.'); return; }
                    this.finishLink(id);
                    return;
                }
                const file = this.app.vault.getAbstractFileByPath(scene.filePath);
                if (file instanceof TFile) void this.app.workspace.getLeaf(e.metaKey || e.ctrlKey ? 'split' : 'tab').openFile(file);
            });
        }
        if (note) card.addClass('has-note');
        if (this.linking) card.addClass(this.linking.person === person ? (id === this.linking.from ? 'is-link-source' : 'is-link-target') : 'is-link-dim');
        if (this.dragging?.from === 'card' && this.dragging.person === person && this.dragging.id === id) card.addClass('is-drag-source');
        const place = entryPlace(entry);
        if (place.length) {
            const pin = card.createSpan({ cls: 'sl-chrono-pin' });
            setIcon(pin, 'pin');
            setTooltip(pin, place.map(pl => this.placeText(pl)).join('\n'));
        }
        this.renderHiddenLinks(card, person, id, place.length > 0);

        const grip = card.createSpan({ cls: 'sl-chrono-grip' });
        setIcon(grip, 'grip-vertical');
        setTooltip(grip, 'Drag to reorder');
        if (person === READER) {
            // Read-only: the order comes from StoryLine.
            grip.hide();
            card.draggable = false;
            card.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                if (!scene) return;
                const menu = new Menu();
                menu.addItem(i => i.setTitle('Open scene').setIcon('file-text').onClick(() => {
                    const file = this.app.vault.getAbstractFileByPath(scene.filePath);
                    if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file);
                }));
                menu.showAtMouseEvent(e);
            });
            return;
        }
        const remove = card.createSpan({ cls: 'sl-chrono-remove' });
        setIcon(remove, 'x');
        setTooltip(remove, `Remove from ${person}'s timeline (the scene itself is kept)`);
        remove.addEventListener('click', (e) => { e.stopPropagation(); void this.removeAt(person, index); });

        // Reordering needs every card in place, so dragging is off in Connections only,
        // and in the other columns while one is in focus.
        const partial = this.isPartial(person);
        card.draggable = !partial;
        if (partial) grip.hide();
        card.addEventListener('dragstart', (e) => this.startDrag(e, { id, person, from: 'card' }));
        this.makeDropTarget(card, person, index, true);
        card.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const menu = new Menu();
            if (scene) menu.addItem(i => i.setTitle('Open scene').setIcon('file-text').onClick(() => {
                const file = this.app.vault.getAbstractFileByPath(scene.filePath);
                if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file);
            }));
            const list = this.data!.timelines[person];
            if (index > 0) menu.addItem(i => i.setTitle('Move up').setIcon('arrow-up')
                .onClick(() => this.insertScene(person, id, index - 1, index)));
            if (index < list.length - 1) menu.addItem(i => i.setTitle('Move down').setIcon('arrow-down')
                .onClick(() => this.insertScene(person, id, index + 2, index)));
            menu.addItem(i => i.setTitle('Add existing scene after…').setIcon('plus')
                .onClick(() => this.pickScene(person, index + 1)));
            menu.addItem(i => i.setTitle('New scene after…').setIcon('file-plus')
                .onClick(() => this.newSceneAt(person, index + 1, false)));
            menu.addItem(i => i.setTitle('New beat after…').setIcon('sparkles')
                .onClick(() => this.newSceneAt(person, index + 1, true)));
            menu.addSeparator();
            menu.addItem(i => i.setTitle('Start link here…').setIcon('brackets')
                .onClick(() => this.startLink(person, id)));
            menu.addSeparator();
            if (Object.keys(this.data!.timelines).length > 1) {
                for (const rel of ['before', 'after', 'with'] as PlaceRel[]) {
                    menu.addItem(i => i.setTitle(`${REL_LABEL[rel]}…`).setIcon(rel === 'before' ? 'arrow-up-to-line' : rel === 'after' ? 'arrow-down-to-line' : 'equal')
                        .onClick(() => this.pickPlace(person, id, rel)));
                }
            }
            for (const pl of place) {
                menu.addItem(i => i.setTitle(`Clear: ${this.placeText(pl)}`).setIcon('pin-off')
                    .onClick(() => this.setPlace(person, id, ps => ps.filter(p => p !== pl && !(p.rel === pl.rel && p.person === pl.person && p.scene === pl.scene)))));
            }
            menu.addSeparator();
            menu.addItem(i => i.setTitle(`Remove from ${person}'s timeline`).setIcon('trash')
                .onClick(() => this.removeAt(person, index)));
            menu.showAtMouseEvent(e);
        });
    }

    private renderGap(canvas: HTMLElement, person: string, index: number, x: number, y: number): void {
        const gap = canvas.createDiv('sl-chrono-gap');
        gap.style.left = `${x}px`;
        gap.style.top = `${y - 7}px`;
        gap.style.width = `${COL_W}px`;
        const btn = gap.createEl('button', { cls: 'sl-chrono-gap-btn' });
        setIcon(btn, 'plus');
        setTooltip(btn, `Add a scene to ${person}'s timeline here`);
        btn.addEventListener('click', (e) => this.showAddMenu(e, person, index));
        this.makeDropTarget(gap, person, index);
    }

    private startDrag(e: DragEvent, payload: DragPayload): void {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
        e.dataTransfer.effectAllowed = 'move';
        this.dragging = payload;
        // Re-render after the drag has started (doing it inside dragstart cancels the drag).
        window.setTimeout(() => { if (this.dragging === payload) this.render(); }, 0);
        const doc = activeDocument;
        const started = Date.now();
        const end = () => this.endDrag();
        // Ignore stray moves right at the start of the drag.
        const onMove = () => { if (Date.now() - started > 400) end(); };
        const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') end(); };
        // The source element may be re-rendered away, so dragend may not arrive;
        // the first mouse move after the drag ends closes the slots as a fallback.
        doc.addEventListener('dragend', end, true);
        doc.addEventListener('mousemove', onMove, true);
        doc.addEventListener('keydown', onKey, true);
        this.dragCleanup = () => {
            doc.removeEventListener('dragend', end, true);
            doc.removeEventListener('mousemove', onMove, true);
            doc.removeEventListener('keydown', onKey, true);
        };
    }

    /** Close the drop slots. With `rerender` false the caller renders (e.g. after saving). */
    private endDrag(rerender = true): void {
        if (!this.dragging) return;
        this.dragging = null;
        this.dragCleanup?.();
        this.dragCleanup = null;
        if (rerender) this.render();
    }

    /**
     * Dropping inserts before `index` in `person`'s list. On a card, the
     * lower half means after it instead.
     */
    private makeDropTarget(el: HTMLElement, person: string, index: number, isCard = false): void {
        const lowerHalf = (e: DragEvent) => {
            if (!isCard) return false;
            const r = el.getBoundingClientRect();
            return e.clientY > r.top + r.height / 2;
        };
        el.addEventListener('dragover', (e) => {
            if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
            e.preventDefault();
            const after = lowerHalf(e);
            el.toggleClass('is-drop-before', !after);
            el.toggleClass('is-drop-after', after);
        });
        const clear = () => { el.removeClass('is-drop-before'); el.removeClass('is-drop-after'); };
        el.addEventListener('dragleave', clear);
        el.addEventListener('drop', (e) => {
            clear();
            const raw = e.dataTransfer?.getData(DRAG_MIME);
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            const at = index + (lowerHalf(e) ? 1 : 0);
            const p = JSON.parse(raw) as DragPayload;
            if (p.from === 'card' && p.person === person) {
                const from = this.ids(person).indexOf(p.id);
                if (from === at || from + 1 === at) { this.endDrag(); return; }
                this.endDrag(false);
                void this.insertScene(person, p.id, at, from);
            } else if (this.ids(person).includes(p.id)) {
                this.endDrag();
                new Notice(`Already in ${person}'s timeline.`);
            } else {
                this.endDrag(false);
                void this.insertScene(person, p.id, at);
            }
        });
    }

    // ── Checks ─────────────────────────────────────────

    private renderChecks(head: HTMLElement, people: string[], rejected: { rule: PlaceRule; reason: string }[]): void {
        const data = this.data!;
        // Scenes named while building a check's text, so the row can link to them.
        const named = new Set<string>();
        this.namedScenes = named;
        const take = () => { const ids = [...named]; named.clear(); return ids; };
        const errors: CheckItem[] = [];
        const notes: CheckItem[] = [];
        const err = (text: string, fix?: () => Promise<void>) => errors.push({ text, fix, scenes: take() });
        const note = (text: string) => notes.push({ text, scenes: take() });
        const label = (id: string) => { const s = this.scenesById.get(id); if (s) named.add(id); return s ? sceneLabel(s) : id; };

        const missing = new Set<string>();
        for (const p of people) for (const id of this.ids(p)) if (!this.scenesById.has(id)) missing.add(id);
        for (const id of missing) err(`No scene with id ${id} (deleted?).`, async () => {
                for (const p of people) data.timelines[p] = data.timelines[p].filter(e => entryId(e) !== id);
                data.links = data.links.filter(l => l.from !== id && l.to !== id);
                await this.save();
            });
        for (const p of people) {
            const seen = new Set<string>();
            for (const id of this.ids(p)) {
                if (seen.has(id)) err(`${label(id)} is in ${p}'s timeline twice.`);
                seen.add(id);
            }
        }
        data.links.forEach((l, li) => {
            for (const id of [l.from, l.to]) {
                if (id && !this.scenesById.has(id) && !missing.has(id)) err(`A ${l.type || ''} link points at a missing scene ${id}.`, async () => { data.links.splice(li, 1); await this.save(); });
            }
            if (!l.people.length) err(`${this.linkText(l)} isn't shown for anyone.`, async () => { data.links.splice(li, 1); await this.save(); });
        });
        const direction = new Map<number, { forward: string[]; back: string[] }>();
        for (const p of people) {
            const { spans, problems } = linkSpansFor(p, this.ids(p), data.links);
            for (const sp of spans) {
                if (sp.open) continue;
                const d = direction.get(sp.linkIndex) ?? { forward: [], back: [] };
                (sp.reversed ? d.back : d.forward).push(p);
                direction.set(sp.linkIndex, d);
            }
            for (const pr of problems) {
                const which = pr.kind === 'missing-start' ? pr.link.from : pr.link.to!;
                if (missing.has(which)) continue;
                err(`${this.linkText(pr.link)} is shown for ${p}, but ${label(which)} isn't in ${p}'s timeline.`, async () => {
                        const l = data.links[pr.linkIndex];
                        if (l) { l.people = l.people.filter(x => x !== p); if (!l.people.length) data.links.splice(pr.linkIndex, 1); }
                        await this.save();
                    });
            }
            for (const sp of spans) if (sp.open && !sp.link.open) note(`Unfinished in ${p}'s timeline: ${this.linkText(sp.link)} has no end scene.`);
            for (const [a, b] of overlappingSpans(spans)) note(`Overlap in ${p}'s timeline: ${this.linkText(a.link)} and ${this.linkText(b.link)}.`);
        }
        for (const [li, d] of direction) {
            if (d.forward.length && d.back.length) {
                note(`Opposite orders: ${d.forward.join(', ')} and ${d.back.join(', ')} live the two ends of ${this.linkText(data.links[li])} the other way round.`);
            }
        }

        for (const { rule, reason } of rejected) {
            err(`Can't place ${label(rule.scene)} in ${rule.person}'s timeline: ${REL_LABEL[rule.rel].toLowerCase()} ${rule.otherPerson} · ${label(rule.otherScene)}, because ${reason}.`, () => this.setPlace(rule.person, rule.scene, ps => ps.filter(p => !(p.rel === rule.rel && p.person === rule.otherPerson && p.scene === rule.otherScene))));
        }
        for (let a = 0; a < people.length; a++) {
            for (let b = a + 1; b < people.length; b++) {
                const pairs = orderCrossings(this.ids(people[a]), this.ids(people[b]));
                if (pairs.length) note(`Crossing: ${people[a]} and ${people[b]} live ${pairs.length} pair${pairs.length === 1 ? '' : 's'} of shared scenes in opposite orders, e.g. ${label(pairs[0][0])} / ${label(pairs[0][1])}.`);
            }
        }
        for (const p of people) {
            for (const id of this.ids(p)) {
                const s = this.scenesById.get(id);
                if (!s || this.hasCharacter(s, p)) continue;
                if (this.isCharacterColumn(p)) note(`${p} isn't in the characters of ${label(id)}.`);
                else note(`${label(id)} doesn't link to ${p}.`);
            }
        }
        // Reveals: where the reader learns it (payoff_scenes) and what sets it up (setup_scenes).
        const readingPos = new Map(orderedScenes(this.sceneManager).map((s, i) => [s.id, i] as const));
        const revealIds = new Set(people.flatMap(p => this.ids(p)).filter(id => {
            const s = this.scenesById.get(id); return !!s && this.sceneKind(s) === 'reveal';
        }));
        for (const id of revealIds) {
            const r = this.scenesById.get(id)!;
            const payoffs = (r.payoff_scenes ?? []).map(ref => ({ ref, s: this.sceneByRef(ref) }));
            const setups = (r.setup_scenes ?? []).map(ref => ({ ref, s: this.sceneByRef(ref) }));
            for (const x of [...payoffs, ...setups]) if (!x.s) note(`Reveal ${label(id)} names "${x.ref}" in setup or payoff, but there's no such scene.`);
            const found = payoffs.filter(x => x.s).map(x => x.s!);
            if (!found.length) { note(`Reveal ${label(id)} has no payoff scene: where does the reader learn it?`); continue; }
            const first = found.reduce((a, b) => (readingPos.get(a.id) ?? Infinity) <= (readingPos.get(b.id) ?? Infinity) ? a : b);
            const at = readingPos.get(first.id) ?? Infinity;
            for (const x of setups) {
                if (x.s && (readingPos.get(x.s.id) ?? -1) > at) note(`Reveal ${label(id)}: the setup ${label(x.s.id!)} comes after the reader learns it in ${label(first.id!)}.`);
            }
        }

        const placed = new Set(people.flatMap(p => this.ids(p)));
        const ordered = orderedScenes(this.sceneManager).filter(s => s.id && !s.corkboardNote);
        const unplaced = ordered.filter(s => !placed.has(s.id!));
        if (unplaced.length) note(`In no one's timeline (${unplaced.length}): ${unplaced.map(s => label(s.id!)).join(', ')}.`);
        const longest = people.slice().sort((x, y) => this.ids(y).length - this.ids(x).length)[0];
        if (longest) {
            const off = outOfOrder(this.ids(longest), ordered.map(s => s.id!));
            if (off.length) note(`${longest} vs reading order: ${off.map(label).join(', ')} ${off.length === 1 ? 'is' : 'are'} out of reading order.`);
        }

        this.namedScenes = null;
        const dismissedKeys = new Set(Array.isArray(data.dismissedNotes) ? data.dismissedNotes : []);
        const shown = notes.filter(n => !dismissedKeys.has(this.noteKey(n)));
        const hidden = notes.filter(n => dismissedKeys.has(this.noteKey(n)));
        const box = head.createDiv('sl-chrono-checks');
        const summary = box.createEl('button', {
            cls: `sl-chrono-checks-summary${errors.length ? ' has-errors' : ''}`,
            text: `${errors.length} error${errors.length === 1 ? '' : 's'} · ${shown.length} note${shown.length === 1 ? '' : 's'}`
                + (hidden.length ? ` · ${hidden.length} dismissed` : ''),
        });
        summary.addEventListener('click', () => { this.checksOpen = !this.checksOpen; this.render(); });
        if (!this.checksOpen) return;
        const listEl = box.createDiv('sl-chrono-checks-list');
        for (const e of errors) {
            const row = listEl.createDiv('sl-chrono-check is-error');
            this.renderCheckText(row.createSpan(), e);
            if (e.fix) {
                const b = row.createEl('button', { cls: 'sl-chrono-btn', text: 'Remove' });
                b.addEventListener('click', () => { void e.fix!(); });
            }
        }
        const setDismissed = async (n: CheckItem, dismiss: boolean) => {
            const key = this.noteKey(n);
            const list = (Array.isArray(data.dismissedNotes) ? data.dismissedNotes : []).filter(k => k !== key);
            if (dismiss) list.push(key);
            data.dismissedNotes = list;
            await this.save();
        };
        for (const n of shown) {
            const row = listEl.createDiv('sl-chrono-check');
            this.renderCheckText(row.createSpan(), n);
            const b = row.createEl('button', { cls: 'sl-chrono-check-dismiss' });
            setIcon(b, 'x');
            setTooltip(b, 'Dismiss: it\'s intended. It comes back if the situation changes.');
            b.addEventListener('click', () => { void setDismissed(n, true); });
        }
        if (hidden.length) {
            const toggle = listEl.createEl('button', {
                cls: 'sl-chrono-check-toggle',
                text: this.showDismissed ? `Hide ${hidden.length} dismissed` : `Show ${hidden.length} dismissed`,
            });
            toggle.addEventListener('click', () => { this.showDismissed = !this.showDismissed; this.render(); });
            if (this.showDismissed) {
                for (const n of hidden) {
                    const row = listEl.createDiv('sl-chrono-check is-dismissed');
                    this.renderCheckText(row.createSpan(), n);
                    const b = row.createEl('button', { cls: 'sl-chrono-btn', text: 'Restore' });
                    b.addEventListener('click', () => { void setDismissed(n, false); });
                }
            }
        }
        if (!errors.length && !shown.length) listEl.createDiv({ cls: 'sl-chrono-check', text: hidden.length ? 'Nothing else to report.' : 'Nothing to report.' });
    }

    /**
     * A note's identity for dismissing: its text with scene names swapped for
     * scene IDs, so renaming a scene keeps it dismissed but any change in what
     * the note says (e.g. a crossing count) brings it back.
     */
    private noteKey(n: CheckItem): string {
        let key = n.text;
        const pairs = n.scenes.map(id => { const s = this.scenesById.get(id); return [s ? sceneLabel(s) : id, id] as const; })
            .sort((a, b) => b[0].length - a[0].length);
        for (const [label, id] of pairs) key = key.split(label).join(`{${id}}`);
        return key;
    }

    /** The check's text, with each scene it names as a link that opens the scene. */
    private renderCheckText(el: HTMLElement, item: CheckItem): void {
        const byLabel = new Map<string, Scene>();
        for (const id of item.scenes) { const s = this.scenesById.get(id); if (s) byLabel.set(sceneLabel(s), s); }
        if (!byLabel.size) { el.setText(item.text); return; }
        const labels = [...byLabel.keys()].sort((x, y) => y.length - x.length)
            .map(l => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        for (const part of item.text.split(new RegExp(`(${labels.join('|')})`))) {
            const scene = byLabel.get(part);
            if (!scene) { if (part) el.appendText(part); continue; }
            const a = el.createEl('a', { cls: 'sl-chrono-check-scene', text: part, href: '#' });
            setTooltip(a, `Open ${part}`);
            a.addEventListener('click', (e) => {
                e.preventDefault();
                const file = this.app.vault.getAbstractFileByPath(scene.filePath);
                if (file instanceof TFile) void this.app.workspace.getLeaf(e.metaKey || e.ctrlKey ? 'split' : 'tab').openFile(file);
            });
        }
    }

    // ── Pickers ────────────────────────────────────────

    private renderUnplaced(container: HTMLElement, scenes: Scene[], visible: string[]): void {
        const panel = container.createDiv('sl-chrono-unplaced');
        if (scenes.length === 0) {
            panel.createDiv({ cls: 'sl-chrono-tray-empty', text: 'Every scene is in someone\'s timeline.' });
            return;
        }
        for (const s of scenes) {
            const chip = panel.createDiv('sl-chrono-chip');
            chip.draggable = true;
            const plus = chip.createSpan({ cls: 'sl-chrono-chip-add' });
            setIcon(plus, 'plus');
            setTooltip(plus, 'Add to someone\'s timeline');
            plus.addEventListener('click', (e) => {
                e.stopPropagation();
                if (visible.length === 1) { this.placeSuggestion(visible[0], s); return; }
                new StringPickModal(this.app, visible, `Add ${sceneLabel(s)} to whose timeline?`, (person) => this.placeSuggestion(person, s)).open();
            });
            const label = chip.createSpan({ cls: 'sl-chrono-chip-label', text: sceneLabel(s) });
            const pov = s.pov ? `POV: ${s.pov}\n\n` : '';
            setTooltip(label, `${pov}${plainText(s.synopsis) || sceneLabel(s)}\n\nDrag into a column to place it.`);
            if (s.inactive) chip.addClass('is-inactive');
            chip.addEventListener('dragstart', (e) => this.startDrag(e, { id: s.id!, from: 'tray' }));
        }
    }

    /** Clicked suggestion: add it straight away to an empty timeline, otherwise ask where. */
    private placeSuggestion(person: string, scene: Scene): void {
        const list = this.data?.timelines[person] ?? [];
        if (list.length === 0) { void this.insertScene(person, scene.id!, 0); return; }
        const options = ['At the start', ...list.map(e => {
            const s = this.scenesById.get(entryId(e));
            return `After ${s ? sceneLabel(s) : entryId(e)}`;
        })];
        new StringPickModal(this.app, options, `Place ${sceneLabel(scene)} in ${person}'s timeline…`, (choice) => {
            void this.insertScene(person, scene.id!, options.indexOf(choice));
        }).open();
    }

    /** The + menu: add an existing scene here, or make a new scene or beat and add it. */
    showAddMenu(e: MouseEvent, person: string, index: number): void {
        const menu = new Menu();
        menu.addItem(i => i.setTitle('Existing scene…').setIcon('file-search').onClick(() => this.pickScene(person, index)));
        menu.addItem(i => i.setTitle('New scene…').setIcon('file-plus').onClick(() => this.newSceneAt(person, index, false)));
        menu.addItem(i => i.setTitle('New beat…').setIcon('sparkles').onClick(() => this.newSceneAt(person, index, true)));
        menu.showAtMouseEvent(e);
    }

    /**
     * Create a scene (or an inactive beat with a kind) and put it in this
     * person's timeline at `index`. It takes its act and chapter from the
     * neighbouring card so it lands near it in StoryLine, and records the
     * column's person (characters) or Codex entry (codexLinks).
     */
    private newSceneAt(person: string, index: number, beat: boolean): void {
        const kinds = new Set(Object.keys(KINDS).filter(k => k !== 'handoff'));
        for (const sc of this.scenesById.values()) { const k = this.sceneKind(sc); if (k) kinds.add(k); }
        new NewSceneModal(this.app, beat, [...kinds].sort(), async ({ title, kind, synopsis }) => {
            const ids = this.ids(person);
            const neighbour = this.scenesById.get(ids[index - 1] ?? '') ?? this.scenesById.get(ids[index] ?? '');
            const ent = this.entity(person);
            const data: Partial<Scene> = { title, status: 'idea' };
            if (synopsis) data.synopsis = synopsis;
            if (neighbour?.act !== undefined) data.act = neighbour.act;
            if (neighbour?.chapter !== undefined) data.chapter = neighbour.chapter;
            if (!ent || ent.category === 'character') data.characters = [ent?.name ?? person];
            else data.codexLinks = { [ent.category]: [ent.name] };
            if (beat) data.inactive = true;
            try {
                const file = await this.sceneManager.createScene(data, neighbour);
                if (beat) {
                    // A beat isn't told from anyone's point of view: drop StoryLine's default POV.
                    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
                        if (kind) fm.kind = kind;
                        delete fm.pov;
                    });
                }
                await this.sceneManager.initialize();
                if (!data.id) throw new Error('The new scene has no id.');
                await this.insertScene(person, data.id, index);
                // Open it beside the chronology so its fields (Scene Details) are at hand.
                const other = this.app.workspace.getLeavesOfType('markdown').find(l => l !== this.leaf);
                await (other ?? this.app.workspace.getLeaf('split', 'vertical')).openFile(file, { active: true });
            } catch (err) {
                new Notice(`Couldn't create the scene: ${err instanceof Error ? err.message : String(err)}`);
            }
        }).open();
    }

    pickScene(person: string, index: number): void {
        const inList = new Set(this.ids(person));
        const scenes = orderedScenes(this.sceneManager).filter(s => s.id && !s.corkboardNote && !inList.has(s.id));
        new ScenePickModal(this.app, scenes, `Add to ${person}'s timeline…`, (s) => {
            void this.insertScene(person, s.id!, index);
        }).open();
    }

    /** Point a column at a different character, Codex entry or place, e.g. after renaming its note. */
    private pickRename(person: string): void {
        if (!this.data) return;
        const options = this.columnOptions();
        const labels = [...options.keys()].sort((a, b) => a.localeCompare(b));
        new StringPickModal(this.app, labels, `Rename ${person} to…`, async (label) => {
            const to = options.get(label)!;
            if (!this.data || !renameColumn(this.data, person, to)) { new Notice(`${to} already has a column.`); return; }
            renameColumnPrefs(this.app, this.sceneManager.activeProject?.filePath ?? '', person, to);
            await this.save();
        }).open();
    }

    private pickPerson(): void {
        if (!this.data) return;
        const options = this.columnOptions();
        const labels = [...options.keys()].sort((a, b) => a.localeCompare(b));
        new StringPickModal(this.app, labels, 'Add a column: a character, item, organisation or place…', async (label) => {
            this.data!.timelines[options.get(label)!] = [];
            await this.save();
        }).open();
    }

    /** Everything that could have a column and doesn't yet, as "Kind: Name" -> name. */
    private columnOptions(): Map<string, string> {
        const existing = new Set(Object.keys(this.data?.timelines ?? {}));
        const options = new Map<string, string>(); // label -> name
        const add = (name: string, what: string) => { if (name && !existing.has(name)) options.set(`${what}: ${name}`, name); };
        for (const s of this.sceneManager.getAllScenes()) {
            if (s.pov) add(this.canonical(s.pov), 'Person');
            for (const c of s.characters ?? []) if (c) add(this.canonical(c), 'Person');
        }
        for (const c of this.plugin.characterManager?.getAllCharacters() ?? []) add(c.name, 'Person');
        for (const e of this.plugin.codexManager?.getAllEntries() ?? []) add(e.name, this.kindLabel(e.name));
        for (const l of this.plugin.locationManager?.getAllLocations() ?? []) add(l.name, 'Place');
        return options;
    }
}

export class ScenePickModal extends FuzzySuggestModal<Scene> {
    constructor(app: App, private scenes: Scene[], placeholder: string, private onPick: (s: Scene) => void) {
        super(app);
        this.setPlaceholder(placeholder);
    }
    getItems(): Scene[] { return this.scenes; }
    getItemText(s: Scene): string { return sceneLabel(s); }
    onChooseItem(s: Scene): void { this.onPick(s); }
}

/** Title (and, for a beat, its kind) for a scene made from the chronology view. */
export class NewSceneModal extends Modal {
    constructor(app: App, private beat: boolean, private kinds: string[], private onSubmit: (v: { title: string; kind: string; synopsis: string }) => void | Promise<void>) {
        super(app);
    }
    onOpen(): void {
        this.titleEl.setText(this.beat ? 'New beat' : 'New scene');
        const title = this.contentEl.createEl('input', { type: 'text', cls: 'sl-chrono-type-input' });
        title.placeholder = this.beat ? 'What happens, e.g. NuBio revised' : 'Scene title';
        let kind: HTMLInputElement | null = null;
        if (this.beat) {
            const listId = `sl-chrono-kinds-${Date.now()}`;
            kind = this.contentEl.createEl('input', { type: 'text', cls: 'sl-chrono-type-input sl-chrono-kind-input', value: 'reveal' });
            kind.placeholder = 'Kind: reveal, outcome, handover, death…';
            kind.setAttribute('list', listId);
            const list = this.contentEl.createEl('datalist');
            list.id = listId;
            for (const k of this.kinds) list.createEl('option', { value: k });
        }
        const synopsis = this.contentEl.createEl('textarea', { cls: 'sl-chrono-type-input sl-chrono-synopsis-input' });
        synopsis.placeholder = this.beat ? 'What it is, in a line or two (the synopsis)' : 'Synopsis (optional)';
        synopsis.rows = 3;
        if (this.beat) this.contentEl.createDiv({ cls: 'setting-item-description', text: 'Beats are inactive scenes: hidden from the manuscript and exports.' });
        const row = this.contentEl.createDiv('modal-button-container');
        const ok = row.createEl('button', { cls: 'mod-cta', text: 'Create' });
        const submit = () => {
            const t = title.value.trim();
            if (!t) { title.focus(); return; }
            this.close();
            void this.onSubmit({ title: t, kind: kind?.value.trim() ?? '', synopsis: synopsis.value.trim() });
        };
        ok.addEventListener('click', submit);
        for (const el of [title, kind]) el?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        window.setTimeout(() => title.focus(), 0);
    }
    onClose(): void { this.contentEl.empty(); }
}

/** Free-text link type, with existing types offered as suggestions. */
export class LinkTypeModal extends Modal {
    private done = false;
    constructor(app: App, private types: string[], private initial: string, private onSubmit: (type: string) => void, private onCancel?: () => void) {
        super(app);
    }
    onOpen(): void {
        this.titleEl.setText('Link type');
        const listId = `sl-chrono-types-${Date.now()}`;
        const input = this.contentEl.createEl('input', { type: 'text', cls: 'sl-chrono-type-input', value: this.initial });
        input.setAttribute('list', listId);
        input.placeholder = 'For example: revision';
        const list = this.contentEl.createEl('datalist');
        list.id = listId;
        for (const t of this.types) list.createEl('option', { value: t });
        const row = this.contentEl.createDiv('modal-button-container');
        const ok = row.createEl('button', { cls: 'mod-cta', text: 'Save' });
        const submit = () => { this.done = true; this.close(); this.onSubmit(input.value.trim()); };
        ok.addEventListener('click', submit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        window.setTimeout(() => { input.focus(); input.select(); }, 0);
    }
    onClose(): void {
        this.contentEl.empty();
        if (!this.done) this.onCancel?.();
    }
}

/** A scene's act and chapter as filter keys; '' when unset. */
/** The single act or chapter the Acts filter shows, with its neighbours (see scopeStep). */
type ScopeStep = {
    kind: 'act' | 'chapter';
    a: string;
    c: string | undefined;
    prev: [string, string | undefined] | null;
    next: [string, string | undefined] | null;
};

/** Whether a scene filter leaves anything out ("All" active states and no other choices doesn't). */
function isFiltering(f: SceneFilter): boolean {
    if ((f.activeState ?? 'active') !== 'all') return true;
    if (f.searchText) return true;
    if (f.arcAnchorFilter && f.arcAnchorFilter !== 'all') return true;
    if (Object.values(f.customFields ?? {}).some(v => v.length)) return true;
    return [f.status, f.act, f.chapter, f.pov, f.characters, f.locations, f.tags].some(v => !!v?.length);
}

function actKey(s: Scene): string { return s.act === undefined || s.act === null || s.act === '' ? '' : String(s.act); }
function chapterKey(s: Scene): string { return s.chapter === undefined || s.chapter === null || s.chapter === '' ? '' : String(s.chapter); }

/** An SVG path through `points` with rounded corners of radius `r`. */
function roundedPath(points: [number, number][], r: number): string {
    let d = `M ${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
        const [px, py] = points[i - 1], [x, y] = points[i], [nx, ny] = points[i + 1];
        const inLen = Math.hypot(x - px, y - py), outLen = Math.hypot(nx - x, ny - y);
        const k = Math.min(r, inLen / 2, outLen / 2);
        if (k <= 0) { d += ` L ${x} ${y}`; continue; }
        const ax = x - ((x - px) / inLen) * k, ay = y - ((y - py) / inLen) * k;
        const bx = x + ((nx - x) / outLen) * k, by = y + ((ny - y) / outLen) * k;
        d += ` L ${ax} ${ay} Q ${x} ${y} ${bx} ${by}`;
    }
    const last = points[points.length - 1];
    return `${d} L ${last[0]} ${last[1]}`;
}

/** Carry a column's per-device view settings (hidden, focus) across a rename. */
export function renameColumnPrefs(app: App, projectPath: string, from: string, to: string): void {
    const hiddenKey = `storyline-chronology-hidden:${projectPath}`;
    const hidden = app.loadLocalStorage(hiddenKey) as unknown;
    if (Array.isArray(hidden)) {
        const names = hidden.filter((x): x is string => typeof x === 'string');
        if (names.includes(from)) app.saveLocalStorage(hiddenKey, names.map(x => x === from ? to : x));
    }
    const focusKey = `storyline-chronology-focus:${projectPath}`;
    if (app.loadLocalStorage(focusKey) === from) app.saveLocalStorage(focusKey, to);
}

export class StringPickModal extends FuzzySuggestModal<string> {
    constructor(app: App, private items: string[], placeholder: string, private onPick: (s: string) => void) {
        super(app);
        this.setPlaceholder(placeholder);
    }
    getItems(): string[] { return this.items; }
    getItemText(s: string): string { return s; }
    onChooseItem(s: string): void { this.onPick(s); }
}

/**
 * Command flow: add a scene to a person's timeline, choosing the person and
 * then the scene it follows. Works without the view open.
 */
export async function addSceneToTimelineFlow(plugin: SceneCardsPlugin, scene: Scene): Promise<void> {
    if (!scene.id) { new Notice('This scene has no id yet, so it can\'t go in a timeline.'); return; }
    const manifest = plugin.chronology;
    const data = (await manifest.load()) ?? (manifest.getLoadError() ? null : emptyChronology());
    if (!data) { new Notice(manifest.getLoadError() ?? 'Could not load the chronology.'); return; }
    const people = Object.keys(data.timelines).filter(p => !data.timelines[p].some(e => entryId(e) === scene.id));
    if (people.length === 0) { new Notice(Object.keys(data.timelines).length ? 'Already in every timeline.' : 'Open the Chronology view and add a person first.'); return; }
    new StringPickModal(plugin.app, people, `Add ${sceneLabel(scene)} to whose timeline?`, (person) => {
        const list = data.timelines[person];
        const byId = new Map(plugin.sceneManager.getAllScenes().filter(s => s.id).map(s => [s.id!, s]));
        const options = ['At the start', ...list.map(e => {
            const s = byId.get(entryId(e));
            return `After ${s ? sceneLabel(s) : entryId(e)}`;
        })];
        new StringPickModal(plugin.app, options, 'Place it…', async (choice) => {
            const index = options.indexOf(choice);
            list.splice(index, 0, scene.id!);
            await manifest.save(data);
            plugin.app.workspace.trigger(CHRONOLOGY_CHANGED_EVENT);
            new Notice(`Added to ${person}'s timeline.`);
        }).open();
    }).open();
}
