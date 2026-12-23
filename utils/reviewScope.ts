import type { Scene } from '../models/Scene';
import type { SceneManager } from '../services/SceneManager';
import { compareActChapter, getActDisplayLabel, getChapterDisplayLabel } from './actChapter';

export type ReviewScope = 'scene' | 'chapter' | 'novel';

/** Scenes in manuscript order (act, chapter, sequence). */
export function orderedScenes(sceneManager: SceneManager): Scene[] {
    return [...sceneManager.getAllScenes()].sort((a, b) => {
        const act = compareActChapter(a.act, b.act);
        if (act !== 0) return act;
        const ch = compareActChapter(a.chapter, b.chapter);
        if (ch !== 0) return ch;
        return (a.sequence ?? 9999) - (b.sequence ?? 9999);
    });
}

/**
 * The scenes a scope covers, given the current scene. Chapter = same act and
 * chapter; scenes without a chapter fall back to their act.
 * `current` is required for scene and chapter scopes.
 */
export function scenesInScope(
    sceneManager: SceneManager, scope: ReviewScope, current: Scene | undefined,
): { scenes: Scene[]; label: string } {
    const all = orderedScenes(sceneManager);
    if (scope === 'novel') {
        return { scenes: all, label: sceneManager.activeProject?.title ?? 'Whole novel' };
    }
    if (!current) return { scenes: [], label: 'Open a scene to see its reviews.' };
    if (scope === 'scene') return { scenes: [current], label: current.title || 'Untitled scene' };
    const sameAct = (s: Scene) => String(s.act ?? '') === String(current.act ?? '');
    const hasChapter = current.chapter !== undefined && current.chapter !== '';
    const scenes = hasChapter
        ? all.filter(s => sameAct(s) && String(s.chapter ?? '') === String(current.chapter))
        : all.filter(s => sameAct(s));
    const count = `${scenes.length} scene${scenes.length === 1 ? '' : 's'}`;
    const label = hasChapter
        ? `${getActDisplayLabel(current.act)} · ${getChapterDisplayLabel(current.chapter)} · ${count}`
        : `${getActDisplayLabel(current.act)} · ${count}`;
    return { scenes, label };
}
