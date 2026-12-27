import type { Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { scanReviewAnchorTags, stripReviewAnchors } from '../utils/reviewAnchors';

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
    // Copy and cut from the editor leave the anchors behind, so pasting
    // elsewhere never brings the span markup with it.
    const clipboard = EditorView.clipboardOutputFilter.of(text => stripReviewAnchors(text));
    return [plugin, clipboard] as unknown as Extension;
}

/**
 * Other plugins (e.g. "Content Copy") read the note's Markdown directly and
 * write it with navigator.clipboard.writeText, bypassing the editor. Strip
 * anchors there too. Only the exact anchor tags are removed; any other text
 * passes through unchanged. Returns a function that restores the original.
 */
export function patchClipboardWriteText(): () => void {
    const clip = mainWindowClipboard();
    if (!clip || typeof clip.writeText !== 'function') return () => {};
    const original = clip.writeText;
    const patched = function (this: Clipboard, data: string): Promise<void> {
        return original.call(this, typeof data === 'string' ? stripReviewAnchors(data) : data);
    };
    clip.writeText = patched;
    return () => {
        if (clip.writeText === patched) clip.writeText = original;
    };
}

/**
 * Obsidian replaces navigator.clipboard with a getter: in the main window it
 * returns a shared shim, in a pop-out it returns that window's clipboard with
 * the shim's readText/writeText copied on. Patching the shim therefore covers
 * every window, but it is only returned while the main window is active, so
 * make it active for the moment it takes to read the property.
 */
function mainWindowClipboard(): Clipboard | undefined {
    const host = window as unknown as { activeWindow?: Window };
    const previous = host.activeWindow;
    try {
        if (previous !== undefined) host.activeWindow = window;
        return window.navigator.clipboard;
    } finally {
        if (previous !== undefined) host.activeWindow = previous;
    }
}
