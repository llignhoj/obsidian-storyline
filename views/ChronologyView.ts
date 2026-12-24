/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/no-misused-promises -- floating promises are intentional in DOM/event handlers */
import { App, FuzzySuggestModal, ItemView, Menu, Notice, TFile, WorkspaceLeaf, setIcon, setTooltip } from 'obsidian';
import type SceneCardsPlugin from '../main';
import type { SceneManager } from '../services/SceneManager';
import type { Scene } from '../models/Scene';
import { CHRONOLOGY_VIEW_TYPE } from '../constants';
import { renderViewSwitcher } from '../components/ViewSwitcher';
import { applyMobileClass } from '../components/MobileAdapter';
import { resolveImagePath } from '../components/ImagePicker';
import { orderedScenes } from '../utils/reviewScope';
import {
    CHRONOLOGY_CHANGED_EVENT, ChronologyData, ChronologyEntry, ChronologyPlace, PlaceRel, compactEntry,
    emptyChronology, entryId, entryNote, entryPlace,
} from '../services/ChronologyManifest';
import { PlaceRule, layoutChronology, orderCrossings, outOfOrder } from '../utils/chronologyLayout';

const REL_LABEL: Record<PlaceRel, string> = { before: 'Happened before', after: 'Happened after', with: 'Happened together with' };

const COL_W = 240;
const COL_GAP = 72;
const ROW_H = 58;
const CARD_H = 46;
const PAD = 16;
const DRAG_MIME = 'application/x-storyline-chronology';

interface DragPayload { id: string; person?: string; from: 'card' | 'tray' }

/** Show wikilinks as their display text: [[a|b]] -> b, [[a]] -> a. */
export function plainText(text: string | undefined): string {
    return (text ?? '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
}

export function sceneLabel(scene: Scene): string {
    const base = scene.filePath.split('/').pop() ?? scene.title;
    return base.replace(/\.md$/i, '') || scene.title || 'Untitled scene';
}

export class ChronologyView extends ItemView {
    private data: ChronologyData | null = null;
    private scenesById = new Map<string, Scene>();
    private openTrays = new Set<string>();
    private unplacedOpen = false;
    private checksOpen = false;
    /** Set while a card or suggestion is being dragged: the columns open up drop slots. */
    private dragging: DragPayload | null = null;
    private dragCleanup: (() => void) | null = null;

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
        await this.sceneManager.initialize();
        await this.refresh();
    }

    async refresh(): Promise<void> {
        this.data = await this.plugin.chronology.load();
        this.render();
    }

    // ── Data helpers ───────────────────────────────────

    private ids(person: string): string[] {
        return (this.data?.timelines[person] ?? []).map(entryId);
    }

    private isOffpage(scene: Scene): boolean {
        const fm = this.app.metadataCache.getCache(scene.filePath)?.frontmatter as Record<string, unknown> | undefined;
        return fm?.offpage === true || fm?.offpage === 'true';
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
        list.splice(index, 1);
        await this.save();
    }

    private async dismiss(person: string, id: string): Promise<void> {
        if (!this.data) return;
        const d = this.data.dismissed ?? (this.data.dismissed = {});
        (d[person] ?? (d[person] = [])).push(id);
        await this.save();
    }

    /** A character name as StoryLine knows it, so aliases match the column name. */
    private canonical(name: string): string {
        return this.plugin.characterManager?.findByName(name)?.name ?? name;
    }

    private hasCharacter(scene: Scene, person: string): boolean {
        const target = this.canonical(person);
        return (scene.characters ?? []).some(c => this.canonical(c) === target);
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

    private showPeopleMenu(e: MouseEvent, people: string[]): void {
        const hidden = this.getHidden();
        const menu = new Menu();
        menu.addItem(i => i.setTitle('Show everyone').setIcon('eye').onClick(() => this.setHidden(new Set())));
        menu.addSeparator();
        for (const p of people) {
            menu.addItem(i => i.setTitle(p).setChecked(!hidden.has(p)).onClick(() => {
                const next = this.getHidden();
                if (next.has(p)) next.delete(p); else next.add(p);
                this.setHidden(next);
            }));
        }
        menu.showAtMouseEvent(e);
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
        container.empty();
        container.addClass('sl-chrono-container');
        applyMobileClass(container);

        const toolbar = container.createDiv('story-line-toolbar');
        const titleRow = toolbar.createDiv('story-line-title-row');
        titleRow.createEl('h3', { cls: 'story-line-view-title', text: 'StoryLine' });
        renderViewSwitcher(toolbar, CHRONOLOGY_VIEW_TYPE, this.plugin, this.leaf);

        this.scenesById.clear();
        for (const s of this.sceneManager.getAllScenes()) if (s.id) this.scenesById.set(s.id, s);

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
        setIcon(addPerson.createSpan({ cls: 'sl-chrono-btn-icon' }), 'user-plus');
        addPerson.createSpan({ text: 'Add person' });
        addPerson.addEventListener('click', () => this.pickPerson());
        const hidden = this.getHidden();
        const visible = people.filter(p => !hidden.has(p));
        if (people.length) {
            const peopleBtn = head.createEl('button', { cls: 'sl-chrono-btn' });
            setIcon(peopleBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), hidden.size ? 'eye-off' : 'users');
            peopleBtn.createSpan({ text: hidden.size ? `People ${visible.length}/${people.length}` : 'People' });
            setTooltip(peopleBtn, 'Show or hide people');
            peopleBtn.addEventListener('click', (e) => this.showPeopleMenu(e, people));
        }
        const unplaced = this.unplaced();
        const unplacedBtn = head.createEl('button', { cls: `sl-chrono-btn${this.unplacedOpen ? ' is-open' : ''}` });
        setIcon(unplacedBtn.createSpan({ cls: 'sl-chrono-btn-icon' }), 'inbox');
        unplacedBtn.createSpan({ text: `Unplaced ${unplaced.length}` });
        setTooltip(unplacedBtn, 'Scenes in no one\'s timeline');
        unplacedBtn.addEventListener('click', () => { this.unplacedOpen = !this.unplacedOpen; this.render(); });

        const rules = this.rules().filter(r => !hidden.has(r.person) && !hidden.has(r.otherPerson));
        const layout = layoutChronology(visible.map(p => ({ person: p, ids: this.ids(p) })), rules);
        this.renderChecks(head, people, layout.rejected);
        if (this.unplacedOpen) this.renderUnplaced(container, unplaced, visible);

        if (people.length === 0) {
            container.createDiv({ cls: 'sl-chrono-empty', text: 'Add a person to start their timeline.' });
            return;
        }
        if (visible.length === 0) {
            container.createDiv({ cls: 'sl-chrono-empty', text: 'Everyone is hidden. Use People to show them again.' });
            return;
        }

        const newScroll = container.createDiv('sl-chrono-scroll');
        const width = PAD * 2 + layout.columns.length * COL_W + (layout.columns.length - 1) * COL_GAP;
        const colX = (c: number) => PAD + c * (COL_W + COL_GAP);
        const rowY = (r: number) => PAD + r * ROW_H;

        // Column headers (sticky) with suggestion trays.
        const headers = newScroll.createDiv('sl-chrono-headers');
        headers.style.width = `${width}px`;
        layout.columns.forEach((person, c) => {
            const h = headers.createDiv('sl-chrono-colhead');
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
                menu.addItem(i => i.setTitle(`Hide ${person}`).setIcon('eye-off').onClick(() => {
                    const next = this.getHidden(); next.add(person); this.setHidden(next);
                }));
                menu.showAtMouseEvent(e);
            });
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
        for (const j of layout.joins) {
            const x1 = colX(j.fromCol) + COL_W, y1 = rowY(j.fromRow) + CARD_H / 2;
            const x2 = colX(j.toCol), y2 = rowY(j.toRow) + CARD_H / 2;
            const mid = (x1 + x2) / 2;
            const path = document.createElementNS(svgNS, 'path');
            path.setAttribute('d', `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`);
            path.setAttribute('class', `sl-chrono-join${j.fromRow === j.toRow ? '' : ' is-diagonal'}`);
            svg.appendChild(path);
        }
        const rowOf = new Map<string, number>(); // `${person}\u0000${id}` -> row
        for (const cell of layout.cells) rowOf.set(`${cell.person}\u0000${cell.id}`, cell.row);
        for (const link of this.data.links) {
            layout.columns.forEach((person, c) => {
                const a = rowOf.get(`${person}\u0000${link.from}`), b = rowOf.get(`${person}\u0000${link.to}`);
                if (a === undefined || b === undefined) return;
                const yTop = rowY(Math.min(a, b)) + CARD_H / 2, yBot = rowY(Math.max(a, b)) + CARD_H / 2;
                const x = colX(c) - 8;
                const br = document.createElementNS(svgNS, 'path');
                br.setAttribute('d', `M ${x + 6} ${yTop} H ${x} V ${yBot} H ${x + 6}`);
                br.setAttribute('class', 'sl-chrono-bracket');
                const t = document.createElementNS(svgNS, 'title');
                t.textContent = link.type || 'link';
                br.appendChild(t);
                svg.appendChild(br);
            });
        }

        // Cards and add-gaps.
        layout.columns.forEach((person, c) => {
            const list = this.data!.timelines[person];
            const cells = layout.cells.filter(x => x.person === person).sort((a, b) => a.index - b.index);
            // Gap before each card and one after the last.
            const gapRows: { row: number; index: number }[] = cells.map((cell, k) => ({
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
                empty.addEventListener('click', () => this.pickScene(person, 0));
                this.makeDropTarget(empty, person, 0);
                return;
            }
            if (this.dragging) {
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
            } else {
                for (const g of gapRows) this.renderGap(canvas, person, g.index, colX(c), rowY(g.row) - (ROW_H - CARD_H) / 2 - 1);
            }

            for (const cell of cells) {
                const listIndex = this.indexInList(list, cell.id, cell.index);
                this.renderCard(canvas, person, list[listIndex], listIndex, colX(c), rowY(cell.row));
            }
        });

        if (keep) { newScroll.scrollTop = keep.top; newScroll.scrollLeft = keep.left; }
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
        const char = this.plugin.characterManager?.findByName(person);
        const el = parent.createDiv('sl-chrono-avatar');
        const initials = () => {
            el.empty();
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
        if (char?.filePath) {
            el.addClass('is-link');
            setTooltip(el, `Open ${char.name} in the Codex`);
            el.addEventListener('click', () => {
                const file = this.app.vault.getAbstractFileByPath(char.filePath);
                if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file);
            });
        }
    }

    private renderCard(canvas: HTMLElement, person: string, entry: ChronologyEntry, index: number, x: number, y: number): void {
        const id = entryId(entry);
        const scene = this.scenesById.get(id);
        const card = canvas.createDiv('sl-chrono-card');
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
            card.createDiv({ cls: 'sl-chrono-card-title', text: sceneLabel(scene) });
            card.createDiv({ cls: 'sl-chrono-card-sub', text: plainText(note ?? scene.synopsis) });
            const tip = [plainText(scene.synopsis), note ? `${person}: ${note}` : '', scene.pov ? `POV: ${scene.pov}` : '']
                .filter(Boolean).join('\n\n');
            if (tip) setTooltip(card, tip, { placement: 'right' });
            card.addEventListener('click', (e) => {
                const file = this.app.vault.getAbstractFileByPath(scene.filePath);
                if (file instanceof TFile) void this.app.workspace.getLeaf(e.metaKey || e.ctrlKey ? 'split' : 'tab').openFile(file);
            });
        }
        if (note) card.addClass('has-note');
        if (this.dragging?.from === 'card' && this.dragging.person === person && this.dragging.id === id) card.addClass('is-drag-source');
        const place = entryPlace(entry);
        if (place.length) {
            const pin = card.createSpan({ cls: 'sl-chrono-pin' });
            setIcon(pin, 'pin');
            setTooltip(pin, place.map(pl => this.placeText(pl)).join('\n'));
        }

        const grip = card.createSpan({ cls: 'sl-chrono-grip' });
        setIcon(grip, 'grip-vertical');
        setTooltip(grip, 'Drag to reorder');
        const remove = card.createSpan({ cls: 'sl-chrono-remove' });
        setIcon(remove, 'x');
        setTooltip(remove, `Remove from ${person}'s timeline (the scene itself is kept)`);
        remove.addEventListener('click', (e) => { e.stopPropagation(); void this.removeAt(person, index); });

        card.draggable = true;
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
            menu.addItem(i => i.setTitle('Add scene after…').setIcon('plus')
                .onClick(() => this.pickScene(person, index + 1)));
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
        btn.addEventListener('click', () => this.pickScene(person, index));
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
        const errors: { text: string; fix?: () => Promise<void> }[] = [];
        const notes: string[] = [];
        const label = (id: string) => { const s = this.scenesById.get(id); return s ? sceneLabel(s) : id; };

        const missing = new Set<string>();
        for (const p of people) for (const id of this.ids(p)) if (!this.scenesById.has(id)) missing.add(id);
        for (const id of missing) errors.push({
            text: `No scene with id ${id} (deleted?).`,
            fix: async () => {
                for (const p of people) data.timelines[p] = data.timelines[p].filter(e => entryId(e) !== id);
                data.links = data.links.filter(l => l.from !== id && l.to !== id);
                await this.save();
            },
        });
        for (const p of people) {
            const seen = new Set<string>();
            for (const id of this.ids(p)) {
                if (seen.has(id)) errors.push({ text: `${label(id)} is in ${p}'s timeline twice.` });
                seen.add(id);
            }
        }
        for (const l of data.links) {
            for (const id of [l.from, l.to]) {
                if (!this.scenesById.has(id) && !missing.has(id)) errors.push({ text: `A ${l.type || ''} link points at a missing scene ${id}.` });
            }
        }

        for (const { rule, reason } of rejected) {
            errors.push({
                text: `Can't place ${label(rule.scene)} in ${rule.person}'s timeline: ${REL_LABEL[rule.rel].toLowerCase()} ${rule.otherPerson} · ${label(rule.otherScene)}, because ${reason}.`,
                fix: () => this.setPlace(rule.person, rule.scene, ps => ps.filter(p => !(p.rel === rule.rel && p.person === rule.otherPerson && p.scene === rule.otherScene))),
            });
        }
        for (let a = 0; a < people.length; a++) {
            for (let b = a + 1; b < people.length; b++) {
                const pairs = orderCrossings(this.ids(people[a]), this.ids(people[b]));
                if (pairs.length) notes.push(`Crossing: ${people[a]} and ${people[b]} live ${pairs.length} pair${pairs.length === 1 ? '' : 's'} of shared scenes in opposite orders, e.g. ${label(pairs[0][0])} / ${label(pairs[0][1])}.`);
            }
        }
        for (const p of people) {
            for (const id of this.ids(p)) {
                const s = this.scenesById.get(id);
                if (s && !this.hasCharacter(s, p)) notes.push(`${p} isn't in the characters of ${label(id)}.`);
            }
        }
        const placed = new Set(people.flatMap(p => this.ids(p)));
        const ordered = orderedScenes(this.sceneManager).filter(s => s.id && !s.corkboardNote);
        const unplaced = ordered.filter(s => !placed.has(s.id!));
        if (unplaced.length) notes.push(`In no one's timeline (${unplaced.length}): ${unplaced.map(sceneLabel).join(', ')}.`);
        const longest = people.slice().sort((x, y) => this.ids(y).length - this.ids(x).length)[0];
        if (longest) {
            const off = outOfOrder(this.ids(longest), ordered.map(s => s.id!));
            if (off.length) notes.push(`${longest} vs reading order: ${off.map(label).join(', ')} ${off.length === 1 ? 'is' : 'are'} out of reading order.`);
        }

        const box = head.createDiv('sl-chrono-checks');
        const summary = box.createEl('button', {
            cls: `sl-chrono-checks-summary${errors.length ? ' has-errors' : ''}`,
            text: `${errors.length} error${errors.length === 1 ? '' : 's'} · ${notes.length} note${notes.length === 1 ? '' : 's'}`,
        });
        summary.addEventListener('click', () => { this.checksOpen = !this.checksOpen; this.render(); });
        if (!this.checksOpen) return;
        const listEl = box.createDiv('sl-chrono-checks-list');
        for (const err of errors) {
            const row = listEl.createDiv('sl-chrono-check is-error');
            row.createSpan({ text: err.text });
            if (err.fix) {
                const b = row.createEl('button', { cls: 'sl-chrono-btn', text: 'Remove' });
                b.addEventListener('click', () => { void err.fix!(); });
            }
        }
        for (const n of notes) listEl.createDiv({ cls: 'sl-chrono-check', text: n });
        if (!errors.length && !notes.length) listEl.createDiv({ cls: 'sl-chrono-check', text: 'Nothing to report.' });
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

    pickScene(person: string, index: number): void {
        const inList = new Set(this.ids(person));
        const scenes = orderedScenes(this.sceneManager).filter(s => s.id && !s.corkboardNote && !inList.has(s.id));
        new ScenePickModal(this.app, scenes, `Add to ${person}'s timeline…`, (s) => {
            void this.insertScene(person, s.id!, index);
        }).open();
    }

    private pickPerson(): void {
        if (!this.data) return;
        const existing = new Set(Object.keys(this.data.timelines));
        const names = new Set<string>();
        for (const s of this.sceneManager.getAllScenes()) {
            if (s.pov) names.add(this.canonical(s.pov));
            for (const c of s.characters ?? []) if (c) names.add(this.canonical(c));
        }
        const options = [...names].filter(n => !existing.has(n)).sort((a, b) => a.localeCompare(b));
        new StringPickModal(this.app, options, 'Add a person…', async (name) => {
            this.data!.timelines[name] = [];
            await this.save();
        }).open();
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
