import type { Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { scanReviewAnchorTags } from '../utils/reviewAnchors';

/**
 * StoryLineReview — hides review anchor tags in the editor.
 *
 * Obsidian's Live Preview shows raw inline HTML whenever the cursor touches
 * it, so each anchor tag is replaced with nothing and made atomic: the cursor
 * steps over it as a single unit and typing never lands inside the tag.
 * Same approach as CommentEditorExtension's hidden comment markup.
 */
function buildAnchorDecorations(view: EditorView): DecorationSet {
    const source = view.state.doc.toString();
    const tags = scanReviewAnchorTags(source);
    if (tags.length === 0) return Decoration.none;
    return Decoration.set(tags.map(tag => Decoration.replace({}).range(tag.from, tag.to)), true);
}

class ReviewAnchorDecorations {
    decorations: DecorationSet;

    constructor(view: EditorView) {
        this.decorations = buildAnchorDecorations(view);
    }

    update(update: ViewUpdate): void {
        if (update.docChanged) this.decorations = buildAnchorDecorations(update.view);
    }
}

export function createReviewAnchorExtension(): Extension {
    const plugin = ViewPlugin.fromClass(ReviewAnchorDecorations, {
        decorations: plugin => plugin.decorations,
        provide: p => EditorView.atomicRanges.of(view => view.plugin(p)?.decorations ?? Decoration.none),
    });
    return plugin as unknown as Extension;
}
