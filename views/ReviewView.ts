/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/no-misused-promises -- floating promises are intentional in DOM/event handlers */
import { EventRef, ItemView, MarkdownView, Notice, TFile, WorkspaceLeaf, setIcon } from 'obsidian';
import { copyText } from '../components/ReviewRequestModal';
import type SceneCardsPlugin from '../main';
import type { Scene } from '../models/Scene';
import { SceneManager } from '../services/SceneManager';
import { ManuscriptView } from './ManuscriptView';
import { MANUSCRIPT_VIEW_TYPE, REVIEW_VIEW_TYPE } from '../constants';
import { ReviewScope, scenesInScope } from '../utils/reviewScope';
import { REVIEWS_CHANGED_EVENT, ReviewEntry } from '../services/ReviewManager';
import { ReviewStatus, passLensLabel } from '../models/Review';

type StatusFilter = 'open' | 'all' | 'closed';

const KIND_ORDER = { issue: 0, fix: 1, keep: 2 } as const;
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;
const KIND_LABEL = { issue: 'Issue', fix: 'Fix', keep: 'Keep' } as const;
const STATUS_LABEL: Record<ReviewStatus, string> = {
    open: 'Open', agree: 'Agreed', disagree: 'Disagreed', ignore: 'Ignored', closed: 'Closed',
};

/**
 * StoryLineReview — sidebar listing review issues for the current scene,
 * its chapter, or the whole novel. Click an issue to jump to its passage;
 * respond with agree / disagree / ignore, then close it. Fixes can be
 * applied or rejected in one click.
 */
export class ReviewView extends ItemView {
    private plugin: SceneCardsPlugin;
    private sceneManager: SceneManager;
    private reviewScope: ReviewScope = 'scene';
    private statusFilter: StatusFilter = 'open';
    private currentScenePath: string | null = null;
    private bodyEl: HTMLElement | null = null;
    private contextEl: HTMLElement | null = null;
    private scopeButtons = new Map<ReviewScope, HTMLElement>();
    private renderToken = 0;
    private refreshTimer: number | null = null;

    constructor(leaf: WorkspaceLeaf, plugin: SceneCardsPlugin, sceneManager: SceneManager) {
        super(leaf);
        this.plugin = plugin;
        this.sceneManager = sceneManager;
    }

    getViewType(): string { return REVIEW_VIEW_TYPE; }
    getDisplayText(): string { return 'Reviews'; }
    getIcon(): string { return 'clipboard-check'; }

    getState(): Record<string, unknown> {
        return { ...super.getState(), scope: this.reviewScope, statusFilter: this.statusFilter };
    }

    async setState(state: unknown, result: Parameters<ItemView['setState']>[1]): Promise<void> {
        const s = (state ?? {}) as { scope?: ReviewScope; statusFilter?: StatusFilter };
        if (s.scope === 'scene' || s.scope === 'chapter' || s.scope === 'novel') this.reviewScope = s.scope;
        if (s.statusFilter === 'open' || s.statusFilter === 'all' || s.statusFilter === 'closed') this.statusFilter = s.statusFilter;
        await super.setState(state, result);
        this.syncControls();
        this.scheduleRender(0);
    }

    async onOpen(): Promise<void> {
        const root = this.containerEl.children[1] as HTMLElement;
        root.empty();
        root.addClass('sl-review-view');

        const header = root.createDiv('sl-review-header');
        const titleRow = header.createDiv('sl-review-title-row');
        titleRow.createDiv({ cls: 'sl-review-title', text: 'Reviews' });
        const newBtn = titleRow.createEl('button', {
            cls: 'clickable-icon', attr: { 'aria-label': 'New review…', title: 'New review…' },
        });
        setIcon(newBtn, 'plus');
        newBtn.addEventListener('click', () => this.plugin.openReviewRequest(this.reviewScope, this.currentScenePath ?? undefined));
        const refreshBtn = titleRow.createEl('button', {
            cls: 'clickable-icon', attr: { 'aria-label': 'Reload review files', title: 'Reload review files' },
        });
        setIcon(refreshBtn, 'refresh-cw');
        refreshBtn.addEventListener('click', async () => {
            await this.plugin.reviewManager.load(true);
            this.scheduleRender(0);
        });

        const scopeRow = header.createDiv('sl-review-scope');
        for (const [value, label] of [['scene', 'Scene'], ['chapter', 'Chapter'], ['novel', 'Novel']] as const) {
            const btn = scopeRow.createEl('button', { cls: 'sl-review-scope-btn', text: label });
            btn.addEventListener('click', () => {
                this.reviewScope = value;
                this.syncControls();
                this.app.workspace.requestSaveLayout();
                this.scheduleRender(0);
            });
            this.scopeButtons.set(value, btn);
        }

        const filterRow = header.createDiv('sl-review-filter');
        const select = filterRow.createEl('select', { cls: 'dropdown' });
        for (const [value, label] of [['open', 'Not closed'], ['all', 'All'], ['closed', 'Closed']] as const) {
            select.createEl('option', { value, text: label });
        }
        select.value = this.statusFilter;
        select.addEventListener('change', () => {
            this.statusFilter = select.value as StatusFilter;
            this.app.workspace.requestSaveLayout();
            this.scheduleRender(0);
        });
        select.dataset.role = 'status-filter';

        this.contextEl = header.createDiv('sl-review-context');
        this.bodyEl = root.createDiv('sl-review-body');
        this.syncControls();

        const on = (name: string, cb: (arg?: string) => void): EventRef =>
            (this.app.workspace as unknown as { on: (ev: string, cb: (arg?: string) => void) => EventRef }).on(name, cb);

        this.registerEvent(on(REVIEWS_CHANGED_EVENT, () => this.scheduleRender(100)));
        this.registerEvent(on('storyline:scene-focus', (p) => this.followScene(p)));
        this.registerEvent(on('storyline:manuscript-focus', (p) => this.followScene(p)));
        this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
            if (!leaf || leaf === this.leaf) return;
            if (leaf.view instanceof MarkdownView || leaf.view instanceof ManuscriptView) {
                this.resolveCurrentScene();
                if (this.reviewScope !== 'novel') this.scheduleRender(50);
            }
        }));
        // Scene text changed: stale status may change.
        this.registerEvent(this.app.vault.on('modify', (file) => {
            if (this.sceneManager.getScene(file.path)) this.scheduleRender(800);
        }));

        this.resolveCurrentScene();
        await this.plugin.reviewManager.load();
        this.scheduleRender(0);
    }

    async onClose(): Promise<void> {
        if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
        this.bodyEl = null;
        this.contextEl = null;
    }

    // ── Current scene ─────────────────────────────────────

    private followScene(filePath?: string): void {
        if (!filePath || !this.sceneManager.getScene(filePath)) return;
        if (filePath === this.currentScenePath) return;
        this.currentScenePath = filePath;
        if (this.reviewScope !== 'novel') this.scheduleRender(50);
    }

    private resolveCurrentScene(): void {
        const path = this.plugin.findCurrentScenePath();
        if (path) this.currentScenePath = path;
    }

    // ── Rendering ─────────────────────────────────────────

    private syncControls(): void {
        for (const [value, btn] of this.scopeButtons) btn.toggleClass('is-active', value === this.reviewScope);
        const select = this.containerEl.querySelector<HTMLSelectElement>('select[data-role="status-filter"]');
        if (select) select.value = this.statusFilter;
    }

    private scheduleRender(delay: number): void {
        if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
        this.refreshTimer = window.setTimeout(() => {
            this.refreshTimer = null;
            // Don't redraw under the writer while they're typing a note.
            if (this.isTypingNote()) {
                this.scheduleRender(500);
                return;
            }
            void this.render();
        }, delay);
    }

    private isTypingNote(): boolean {
        const active = document.activeElement;
        return active instanceof HTMLElement && active.dataset.role === 'status-note' && this.containerEl.contains(active);
    }

    private currentScope(): { scenes: Scene[]; label: string } {
        // Scenes may not have been loaded when the view opened (e.g. after a reload).
        if (!this.currentScenePath || !this.sceneManager.getScene(this.currentScenePath)) this.resolveCurrentScene();
        const current = this.currentScenePath ? this.sceneManager.getScene(this.currentScenePath) : undefined;
        return scenesInScope(this.sceneManager, this.reviewScope, current);
    }

    /**
     * Every pending request, whatever the scope, so a lost command can always
     * be copied again. Requests outside the current scope are dimmed.
     */
    private renderRequests(body: HTMLElement, ids: Set<string>): void {
        const manager = this.plugin.reviewManager;
        const pending = manager.getPendingRequests();
        if (pending.length === 0) return;
        const list = body.createDiv('sl-review-requests');
        list.createDiv({ cls: 'sl-review-requests-title', text: `Waiting for Claude (${pending.length})` });
        for (const req of pending) {
            const row = list.createDiv('sl-review-request');
            const inScope = this.reviewScope === 'novel' || (req.scope?.sceneIds ?? []).some(id => ids.has(id));
            if (!inScope) row.addClass('is-elsewhere');
            const head = row.createDiv('sl-review-request-head');
            head.createSpan({ cls: 'sl-review-badge sl-review-badge-waiting', text: 'waiting' });
            head.createSpan({ cls: 'sl-review-pass-lenses', text: ` ${passLensLabel({ id: req.id, issues: [], lenses: req.lenses })}` });
            const scopeText = [req.scope?.type, req.scope?.label].filter(Boolean).join(': ');
            row.createDiv({ cls: 'sl-review-pass-meta', text: `${scopeText}${req.created ? ' · ' + req.created.replace('T', ' ').slice(0, 16) : ''}` });
            const actions = row.createDiv('sl-review-actions');
            const copy = actions.createEl('button', { text: 'Copy command' });
            copy.setAttr('title', 'Paste into Claude to run this review');
            copy.addEventListener('click', async () => {
                await copyText(manager.requestCommand(req.filePath ?? ''));
                new Notice('Command copied: paste it into Claude.');
            });
            const cancel = actions.createEl('button', { text: 'Cancel' });
            cancel.addEventListener('click', async () => {
                cancel.disabled = true;
                await manager.cancelRequest(req);
                this.scheduleRender(0);
            });
        }
    }

    private async render(): Promise<void> {
        const body = this.bodyEl;
        if (!body) return;
        const token = ++this.renderToken;
        const manager = this.plugin.reviewManager;
        await manager.load();
        if (token !== this.renderToken) return;

        const { scenes, label } = this.currentScope();
        this.contextEl?.setText(label);

        const ids = new Set(scenes.map(s => s.id).filter((id): id is string => !!id));
        const entries = manager.getEntriesForScenes(ids).filter(e => (
            this.statusFilter === 'all'
            || (this.statusFilter === 'open' ? e.issue.status !== 'closed' : e.issue.status === 'closed')
        ));

        // Read scene text once per scene for stale detection.
        const bySceneId = new Map(scenes.filter(s => s.id).map(s => [s.id as string, s]));
        const texts = new Map<string, string | undefined>();
        for (const id of new Set(entries.map(e => e.issue.sceneId))) {
            const scene = bySceneId.get(id);
            const file = scene ? this.app.vault.getAbstractFileByPath(scene.filePath) : null;
            texts.set(id, file instanceof TFile ? await this.app.vault.cachedRead(file) : undefined);
        }
        if (token !== this.renderToken) return;
        // A render already in flight when the writer started typing: try again later.
        if (this.isTypingNote()) {
            this.scheduleRender(500);
            return;
        }

        body.empty();
        this.renderRequests(body, ids);
        if (manager.getPasses().length === 0) {
            this.renderEmpty(body, 'No review files yet.', 'Use + to request a review.');
            return;
        }
        if (scenes.length === 0) {
            this.renderEmpty(body, label, '');
            return;
        }

        // Passes that touch this scope, with their held-back counts.
        const passes = [...new Set(manager.getEntriesForScenes(ids).map(e => e.pass))];
        if (passes.length > 0) {
            const passList = body.createDiv('sl-review-passes');
            for (const pass of passes) {
                const row = passList.createDiv('sl-review-pass');
                row.createSpan({ cls: 'sl-review-pass-lenses', text: passLensLabel(pass) });
                const meta = [pass.created, pass.reviewer].filter(Boolean).join(' · ');
                if (meta) row.createSpan({ cls: 'sl-review-pass-meta', text: ` · ${meta}` });
                if (pass.heldBack) {
                    row.createDiv({
                        cls: 'sl-review-heldback',
                        text: `${pass.heldBack} more issue${pass.heldBack === 1 ? '' : 's'} held back. Run another pass once these are closed.`,
                    });
                }
            }
        }

        if (entries.length === 0) {
            const what = this.statusFilter === 'closed' ? 'No closed items' : this.statusFilter === 'open' ? 'Nothing left to deal with' : 'No review items';
            this.renderEmpty(body, `${what} here.`, '');
            return;
        }

        const grouped = new Map<string, ReviewEntry[]>();
        for (const e of entries) {
            const list = grouped.get(e.issue.sceneId) ?? [];
            list.push(e);
            grouped.set(e.issue.sceneId, list);
        }

        for (const scene of scenes) {
            const list = scene.id ? grouped.get(scene.id) : undefined;
            if (!list) continue;
            list.sort((a, b) => (
                KIND_ORDER[a.issue.kind] - KIND_ORDER[b.issue.kind]
                || SEVERITY_ORDER[a.issue.severity ?? 'info'] - SEVERITY_ORDER[b.issue.severity ?? 'info']
            ));
            const group = body.createDiv('sl-review-scene');
            if (this.reviewScope !== 'scene') {
                const head = group.createDiv({ cls: 'sl-review-scene-title', text: scene.title || 'Untitled scene' });
                head.addEventListener('click', () => this.plugin.openReviewPassage(scene.filePath, {}));
            }
            for (const entry of list) this.renderCard(group, entry, scene, texts.get(scene.id as string));
        }
    }

    private renderEmpty(body: HTMLElement, title: string, hint: string): void {
        const empty = body.createDiv('sl-review-empty');
        empty.createEl('p', { text: title });
        if (hint) empty.createEl('p', { cls: 'sl-review-hint', text: hint });
    }

    private renderCard(parent: HTMLElement, entry: ReviewEntry, scene: Scene, sceneText: string | undefined): void {
        const { issue, pass } = entry;
        const manager = this.plugin.reviewManager;
        const stale = issue.status !== 'closed' && manager.isStale(issue, sceneText);
        const card = parent.createDiv(`sl-review-card sl-review-kind-${issue.kind} sl-review-status-${issue.status}`);
        if (stale) card.addClass('is-stale');

        const badges = card.createDiv('sl-review-badges');
        badges.createSpan({ cls: `sl-review-badge sl-review-badge-kind`, text: KIND_LABEL[issue.kind] });
        if (issue.severity && issue.kind === 'issue') {
            badges.createSpan({ cls: `sl-review-badge sl-review-sev-${issue.severity}`, text: issue.severity });
        }
        if (issue.category) badges.createSpan({ cls: 'sl-review-badge', text: issue.category });
        if (issue.status !== 'open') badges.createSpan({ cls: 'sl-review-badge sl-review-badge-status', text: STATUS_LABEL[issue.status] });
        if (stale) badges.createSpan({ cls: 'sl-review-badge sl-review-badge-stale', text: 'passage not found' });

        // The passage: click to jump to it.
        if (issue.kind === 'fix' && issue.quote !== undefined) {
            const fix = card.createDiv('sl-review-fix');
            fix.createSpan({ cls: 'sl-review-fix-before', text: issue.quote });
            fix.createSpan({ cls: 'sl-review-fix-arrow', text: ' → ' });
            fix.createSpan({ cls: 'sl-review-fix-after', text: issue.replacement ?? '' });
            fix.addEventListener('click', () => this.plugin.openReviewPassage(scene.filePath, issue));
        } else if (issue.quote) {
            const quote = card.createEl('blockquote', { cls: 'sl-review-quote', text: issue.quote });
            quote.setAttr('title', 'Go to passage');
            quote.addEventListener('click', () => this.plugin.openReviewPassage(scene.filePath, issue));
        } else {
            const whole = card.createDiv({ cls: 'sl-review-quote sl-review-scene-level', text: 'Whole scene' });
            whole.addEventListener('click', () => this.plugin.openReviewPassage(scene.filePath, {}));
        }

        if (issue.note) card.createDiv({ cls: 'sl-review-note', text: issue.note });
        if (issue.suggestion) {
            const sug = card.createDiv('sl-review-suggestion');
            sug.createSpan({ cls: 'sl-review-label', text: 'Approach: ' });
            sug.appendText(issue.suggestion);
        }
        const responded = issue.status === 'agree' || issue.status === 'disagree' || issue.status === 'ignore';
        if (responded && issue.kind !== 'fix') {
            this.renderStatusNoteInput(card, entry);
        } else if (issue.statusNote) {
            card.createDiv({ cls: 'sl-review-status-note', text: issue.statusNote });
        }
        if (this.reviewScope === 'novel' || this.plugin.reviewManager.getPasses().length > 1) {
            card.createDiv({ cls: 'sl-review-card-pass', text: `${passLensLabel(pass)}${pass.created ? ' · ' + pass.created : ''}` });
        }

        this.renderActions(card, entry, scene, stale);
    }

    /** One-line "why" box under a response. Saves on Enter or when focus leaves. */
    private renderStatusNoteInput(card: HTMLElement, entry: ReviewEntry): void {
        const input = card.createEl('input', {
            cls: 'sl-review-status-note-input',
            type: 'text',
            attr: {
                placeholder: entry.issue.status === 'agree' ? 'Note (optional)' : 'Why? (optional, helps later reviews)',
                'data-role': 'status-note',
                'aria-label': 'Note on your response',
            },
        });
        input.value = entry.issue.statusNote ?? '';
        const save = async () => {
            if ((entry.issue.statusNote ?? '') === input.value.trim()) return;
            await this.plugin.reviewManager.setStatusNote(entry, input.value);
            input.addClass('is-saved');
            window.setTimeout(() => input.removeClass('is-saved'), 900);
        };
        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
            if (ev.key === 'Escape') { input.value = entry.issue.statusNote ?? ''; input.blur(); }
        });
        input.addEventListener('blur', () => { void save(); });
        input.addEventListener('click', (ev) => ev.stopPropagation());
    }

    private renderActions(card: HTMLElement, entry: ReviewEntry, scene: Scene, stale: boolean): void {
        const { issue } = entry;
        const manager = this.plugin.reviewManager;
        const actions = card.createDiv('sl-review-actions');
        const button = (text: string, onClick: () => Promise<unknown>, cls = '') => {
            const b = actions.createEl('button', { text, cls });
            b.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                b.disabled = true;
                await onClick();
                this.app.workspace.trigger(REVIEWS_CHANGED_EVENT);
            });
            return b;
        };
        const set = (status: ReviewStatus) => () => manager.setStatus(entry, status, scene.filePath);

        if (issue.status === 'closed') {
            button('Reopen', set('open'));
            return;
        }

        if (issue.kind === 'fix') {
            if (!stale) {
                button('Apply', async () => {
                    const ok = await manager.applyFix(entry, scene.filePath);
                    if (!ok) this.renderEmpty(card, 'Could not find the passage. Nothing was changed.', '');
                }, 'mod-cta');
            }
            button('Reject', async () => {
                await manager.setStatus(entry, 'disagree', scene.filePath);
                await manager.setStatus(entry, 'closed', scene.filePath);
            });
            return;
        }

        for (const [status, label] of [['agree', 'Agree'], ['disagree', 'Disagree'], ['ignore', 'Ignore']] as const) {
            const b = button(label, set(status));
            if (issue.status === status) b.addClass('is-active');
        }
        const close = button('Close', set('closed'));
        if (issue.status === 'open' && !stale) close.setAttr('title', 'Respond first, or close as it is');
        if (issue.status !== 'open') close.addClass('mod-cta');
    }
}
