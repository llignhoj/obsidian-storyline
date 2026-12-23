import { App, Modal, Notice, Setting } from 'obsidian';
import type { LensInfo, LensType, ReviewLenses } from '../models/Review';
import type { Scene } from '../models/Scene';
import type { SceneManager } from '../services/SceneManager';
import { REVIEWS_CHANGED_EVENT, ReviewManager } from '../services/ReviewManager';
import { ReviewScope, scenesInScope } from '../utils/reviewScope';

const NOVEL_WARN_SCENES = 12;

interface LastChoice {
    scope?: ReviewScope;
    lenses?: ReviewLenses;
}

/**
 * StoryLineReview — choose a scope and up to three lenses (one review lens,
 * plus optional genre and style lenses), then write a request file and copy
 * the `/storyline-review <path>` command to paste into Claude.
 */
export class ReviewRequestModal extends Modal {
    private reviewScope: ReviewScope;
    private lenses: ReviewLenses = {};
    private summaryEl: HTMLElement | null = null;
    private createBtn: HTMLButtonElement | null = null;

    constructor(
        app: App,
        private manager: ReviewManager,
        private sceneManager: SceneManager,
        private projectFolder: string,
        private current: Scene | undefined,
        initialScope?: ReviewScope,
    ) {
        super(app);
        const last = this.loadLast();
        this.reviewScope = initialScope ?? last.scope ?? 'scene';
        if (!current && this.reviewScope !== 'novel') this.reviewScope = 'novel';
        this.lenses = { ...(last.lenses ?? {}) };
    }

    private storageKey(): string {
        return `storyline-review-last:${this.projectFolder}`;
    }

    private loadLast(): LastChoice {
        const raw = this.app.loadLocalStorage(this.storageKey()) as LastChoice | null;
        return raw && typeof raw === 'object' ? raw : {};
    }

    onOpen(): void {
        const { contentEl } = this;
        this.titleEl.setText('New review');
        contentEl.addClass('sl-review-request-modal');

        const all = this.manager.findLenses();
        const byType = (t: LensType) => all.filter(l => l.type === t);
        const untyped = all.filter(l => !l.type);

        // Drop remembered lenses that no longer exist.
        for (const t of ['review', 'genre', 'style'] as const) {
            if (this.lenses[t] && !all.some(l => l.path === this.lenses[t] && l.type === t)) delete this.lenses[t];
        }
        const reviewLenses = byType('review');
        if (!this.lenses.review && reviewLenses.length > 0) this.lenses.review = reviewLenses[0].path;

        new Setting(contentEl)
            .setName('Scope')
            .addDropdown(dd => {
                if (this.current) {
                    dd.addOption('scene', 'This scene');
                    dd.addOption('chapter', 'This chapter');
                }
                dd.addOption('novel', 'Whole novel');
                dd.setValue(this.reviewScope);
                dd.onChange(v => { this.reviewScope = v as ReviewScope; this.updateSummary(); });
            });

        this.summaryEl = contentEl.createDiv('sl-review-request-summary');

        const lensSetting = (type: LensType, name: string, desc: string, required: boolean, options: LensInfo[]) => {
            new Setting(contentEl)
                .setName(name)
                .setDesc(desc)
                .addDropdown(dd => {
                    if (!required) dd.addOption('', 'None');
                    for (const l of options) dd.addOption(l.path, l.name);
                    dd.setValue(this.lenses[type] ?? '');
                    dd.onChange(v => {
                        if (v) this.lenses[type] = v; else delete this.lenses[type];
                        this.updateSummary();
                    });
                    if (options.length === 0) dd.setDisabled(true);
                });
        };
        lensSetting('review', 'Review lens', 'What kind of feedback (required).', true, reviewLenses);
        lensSetting('genre', 'Genre lens', 'Judge against the genre’s expectations.', false, byType('genre'));
        lensSetting('style', 'Style lens', 'Judge against an author’s style. Style wins over genre.', false, byType('style'));

        if (reviewLenses.length === 0) {
            contentEl.createDiv({
                cls: 'sl-review-request-warning',
                text: 'No review lenses found. Tag a prompt note with storyline/lens and set lens-type: review in its frontmatter.',
            });
        }
        if (untyped.length > 0) {
            contentEl.createDiv({
                cls: 'sl-review-hint',
                text: `Tagged storyline/lens but no lens-type (not listed): ${untyped.map(l => l.name).join(', ')}.`,
            });
        }

        contentEl.createEl('p', {
            cls: 'sl-review-hint',
            text: 'Creates a request and copies a /storyline-review command. Paste it into Claude to run the review. The results appear in this panel.',
        });

        new Setting(contentEl)
            .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
            .addButton(b => {
                b.setButtonText('Create and copy command').setCta().onClick(() => { void this.submit(); });
                this.createBtn = b.buttonEl;
            });

        this.updateSummary();
    }

    private resolveScope(): { scenes: Scene[]; label: string } {
        return scenesInScope(this.sceneManager, this.reviewScope, this.current);
    }

    private updateSummary(): void {
        const { scenes, label } = this.resolveScope();
        const withId = scenes.filter(s => s.id);
        const el = this.summaryEl;
        if (el) {
            el.empty();
            el.createSpan({ text: label });
            if (this.reviewScope === 'novel') el.createSpan({ cls: 'sl-review-hint', text: ` · ${withId.length} scene${withId.length === 1 ? '' : 's'}` });
            if (this.reviewScope === 'novel' && withId.length > NOVEL_WARN_SCENES) {
                el.createDiv({
                    cls: 'sl-review-request-warning',
                    text: 'A whole-novel pass still lists only three issues, so they will be broad, structural ones. For line-level feedback, review chapter by chapter.',
                });
            }
            if (withId.length < scenes.length) {
                el.createDiv({
                    cls: 'sl-review-request-warning',
                    text: `${scenes.length - withId.length} scene(s) have no id in their frontmatter and will be skipped.`,
                });
            }
        }
        if (this.createBtn) this.createBtn.disabled = !this.lenses.review || withId.length === 0;
    }

    private async submit(): Promise<void> {
        const { scenes, label } = this.resolveScope();
        const withId = scenes.filter(s => s.id);
        if (!this.lenses.review || withId.length === 0) return;
        if (this.createBtn) this.createBtn.disabled = true;
        try {
            const path = await this.manager.createRequest({
                project: this.projectFolder,
                scope: {
                    type: this.reviewScope,
                    label,
                    sceneIds: withId.map(s => s.id as string),
                    paths: withId.map(s => s.filePath),
                },
                lenses: {
                    review: this.lenses.review,
                    genre: this.lenses.genre ?? '',
                    style: this.lenses.style ?? '',
                },
            });
            this.app.saveLocalStorage(this.storageKey(), { scope: this.reviewScope, lenses: this.lenses } satisfies LastChoice);
            await copyText(this.manager.requestCommand(path));
            new Notice('Review requested. Command copied: paste it into Claude.');
            this.app.workspace.trigger(REVIEWS_CHANGED_EVENT);
            this.close();
        } catch (e) {
            console.error('StoryLine: could not create review request', e);
            new Notice('Could not create the review request. See the console.');
            if (this.createBtn) this.createBtn.disabled = false;
        }
    }

    onClose(): void {
        this.contentEl.empty();
    }
}

export async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        new Notice(text, 15000);
    }
}
