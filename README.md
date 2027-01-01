# StoryLine — Obsidian Plugin for Writers

 By Jan Sandström

StoryLine transforms your Obsidian vault into a complete book planning and writing tool. Organize scenes, build characters, manage locations, track plotlines, and monitor your progress — all inside Obsidian.

---

## About this fork

This is a personal fork of [StoryLine](https://github.com/PixeroJan/obsidian-storyline) by Jan Sandström, maintained at [llignhoj/obsidian-storyline](https://github.com/llignhoj/obsidian-storyline). Everything below this section describes Jan's plugin and still applies. This section lists only what the fork adds or changes. The fork installs as a separate plugin (`storyline-dev`) so it can sit alongside the original.

### Scene order manifest *(opt-in)*

Setting: **Store scene order in project file** (off by default).

- Reading order lives in `System/scene-order.json` as a list of stable scene IDs, one per line. Reordering writes that one file instead of renumbering `sequence` in every scene, so diffs and sync stay quiet.
- Act and chapter stay in scene frontmatter. Moving a scene between acts never moves or renames its file.
- Missing scene IDs are assigned once. Duplicates (copied files) are resolved by letting the oldest file keep the ID.
- Turning it on migrates from the current `sequence` values; turning it off writes the order back into them.
- In this mode new scenes are named by title only, and the filename sync command strips old `01-05 ` style prefixes.
- Commands: **Remove sequence fields from scene files** and **Write scene order into scene files (sequence)**.
- Archive and restore keep a scene's position in the order.

### Board

- **Move chapters** by dragging a chapter column by its header (drop on the left or right half of another column), or with **Move chapter left/right** in the column header menu. Scenes, labels, descriptions and word goals move with the chapter.
- A card dropped into a chapter column also joins that chapter's act, so it lands in the right place in the reading order.
- **Review badges** on scene cards show open review issues and fixes. Click one to open the Reviews sidebar on that scene.
- Fix: long columns (40+ scenes, e.g. grouping by POV) no longer show only their first few cards when a CSS snippet lets columns grow to full height and the whole board scrolls. Scrolling in long columns also no longer jumps.

### Chronology view *(new)*

A **Chronology** tab beside Plotlines: each person's own order of events, side by side, for stories where people live the same events in different orders (time travel, flashbacks, shifting POVs).

- Stored in `System/chronology.json`: one list of scene IDs per person, plus optional per-person notes, revision links and placement rules. Scene frontmatter is not touched.
- One column per person, with the character's Codex portrait. The longest list goes in the middle and the others are arranged to give the fewest crossing lines.
- A scene shared by two people is joined across their columns: flat when their orders agree, diagonal when they don't. A line that would pass behind another column's card runs through the gap between rows instead, so it never looks attached to a card it isn't about.
- **Placement rules:** right-click a card to say it *happened before*, *after* or *together with* a scene in another column. The layout works out rows from these rules; a rule that contradicts the timelines is reported, not silently ignored.
- **Editing:** add scenes with the **+** in a column header, between cards, or by the command **Add current scene to a timeline…**. The **+** between cards offers **Existing scene…**, **New scene…** or **New beat…** (an inactive scene with a kind, no POV), each with a title and synopsis, and opens the new note beside the view; a new one takes its act and chapter from the neighbouring card and records the column's character (`characters`) or Codex entry (`codexLinks`); drag to reorder; while dragging, empty rows show drop slots and nothing moves; remove with the **×** on a card.
- **Suggestions** per column (scenes that list the person in `characters` or as POV but aren't placed yet) and an **Unplaced** list of scenes in no one's timeline.
- **Renaming:** rename a character's, Codex entry's or location's note and its column follows, with its links, placement rules and view settings. To repoint a column by hand (say, after renaming before this existed), right-click its name → **Rename column…**.
- **Columns** menu to hide columns, each labelled with what it is (*Person:*, *Place:*, *Item:*, *Organisation:*), with **Show all** and quick filters such as **Only people** or **Only places**.
- **Focus:** pick a column (from the toolbar, or right-click its name) to see just it and what relates to it. The focused column shows in full; the columns it connects to (a shared scene, a link shown for both, or a placement rule) show only the scenes they share with it or have a rule with. The Focus menu chooses what happens to the rest: **Hide other scenes** leaves them out; **Fold other scenes** folds each run into a clickable **· N scenes ·** stub, so you can see how much happens between. Reordering is off in those columns. Focus overrides the Columns filter until you clear it. Both are remembered per project on this device.
- **The Reader:** always the leftmost column, read-only, with the book's reading order from StoryLine (act, chapter, sequence), without inactive scenes, since the reader never sees them. Crossings against a character's column are the flashbacks and jumps. Act and chapter bars down its left edge show where each act and chapter runs; click one to show only that act or chapter (click again for all). When only one chapter is showing, ▲ above and ▼ below its bar step to the previous and next chapter; when only one act is showing, the same arrows on the act bar step through the acts. It's filtered, focused and hidden like any other column, isn't stored in `chronology.json`, and doesn't count as a connection for Connections only.
- **Hidden links:** a card tied to columns that aren't showing (the same scene in a hidden column, or a placement rule with one) gets a faint eye-off icon with the count. Hover for which columns and why; click to show one or all of them. The card you clicked stays centred and briefly ringed; the matching card and the new column are highlighted; if they're off screen, a notice offers **Jump to it** and **Back**. Under Focus, the column joins the focus until it's cleared.
- **Filter:** StoryLine's own filter bar and panel (the one Board and Plotgrid use): search, status, act, chapter, POV, characters, location, tags, Kind and other dropdown fields, and saved presets. Defaults to showing active and inactive scenes, since off-page beats are inactive. Scenes it leaves out are hidden (with columns that have nothing left) or folded into stubs, by the **Hide | Fold** switch on its bar (shared with Focus). Reordering is off while it's filtering. Remembered per project on this device; an old Acts setting carries over.
- **Connections only:** a toolbar menu that keeps just the cards that connect to another column (scenes shared with another visible column, link ends and scenes with a placement rule to another visible column). **Hide unconnected scenes** leaves the rest out, and drops columns with no connections; **Fold unconnected scenes** collapses each run into a dashed **· N scenes ·** stub you can click open. Dragging and the **+** between cards are off while it's on. Remembered per project on this device.
- **Links:** join two scenes in a person's column, e.g. the two edits of a revision. Each link lists the people it applies to and is drawn in each of their columns using *their* order. Nested and overlapping links get their own tracks; a link with no end scene stays open to the bottom of the column. Right-click a card → **Start link here…**, then click the end card (or **Leave open**); click a bracket to edit or delete it.
- **Checks:** missing scenes, duplicates, broken links, links shown for someone whose timeline lacks their scenes, and contradicted rules as errors; crossings, opposite-order links, overlapping or unfinished links, `characters` gaps, unplaced scenes and differences from reading order as notes. Scene names in the checks open the scene.
- Off-page events are ordinary scenes marked `inactive: true` and `offpage: true` (a custom property), shown with a dashed outline.
- **Beats:** inactive scenes with a `kind` property render as rounded, coloured cards with an icon: `reveal` (eye), `outcome` (flag), `handover` or `handoff` (hand), `death` (skull), `revised` (eraser: someone written out of the world, which isn't a death), `birth` (baby), `arrival` (log-in), `departure` (log-out), `offpage` (eye-off), or any other word (tag, shown with its name). An `icon:` property with any [Lucide](https://lucide.dev/icons) icon name overrides the icon. To edit them in Scene Details, add scene custom fields with top-level keys `kind` (dropdown) and `icon` (text). On a reveal, `payoff_scenes` is where the reader learns it and `setup_scenes` what foreshadows it; the checks note reveals with no payoff and setups that come after it.
- **Columns for anything in the Codex:** items, organisations and places can have a column too, with their own lived order. An item's column is its provenance; a handoff beat shared with a person's column is the handover. Suggestions for these columns are scenes that link to the entry's note.

#### Reading the chronology view

Each column is one person's order of events, read top to bottom. Rows line up across columns only where scenes are shared or placement rules say so; otherwise row position carries no meaning.

| You see | It means |
| --- | --- |
| **Darker card** | The scene's `pov` is this column's person: their version is the one on the page. |
| **Light card** | The scene is in this person's timeline, but told from someone else's POV (or none). |
| **Dashed outline, italic title** | Off the page: the scene has `offpage: true`. |
| **Rounded, coloured card with an icon** | A beat: `kind` is reveal (purple, eye), outcome (green, flag), handover (blue, hand), death (red, skull), revised (orange, eraser), birth (cyan, baby), arrival or departure (pink, door arrows) or something else (yellow, tag). |
| **Italic subtitle** | A note for this person on this scene, shown instead of the synopsis. |
| **Red card, "Missing scene"** | The ID in `chronology.json` has no scene (deleted). The checks offer to remove it. |
| **Pin icon** | The card has a placement rule (*happened before / after / together with* a scene in another column). Hover for the rule. |
| **Grey line between columns** | The same scene in two timelines, on the same row in both. |
| **Orange (diagonal) line** | The same scene, but it can't sit on the same row in both columns, because the two orders around it differ. |
| **Dotted line** | A placement rule: *together with* (no arrow) or *before/after* (the arrow points to the later card). |
| **Bold line, ringed cards** | You're hovering that line (or a card it comes from): the ring marks both ends. The tooltip says what it joins. |
| **Solid bracket beside a column** | A link between two scenes in this person's timeline. Hover for its type; click to edit. Outer brackets enclose the links nested inside them. |
| **Dashed bracket** | An open link, left open on purpose: it runs to the end of the column. |
| **Orange dashed bracket** | An unfinished link: no end scene yet. |
| **Lightbulb count in a header** | Suggestions: scenes that name this person in `characters` or as POV but aren't in their timeline. |
| **+ between cards** | Hover to add a scene at that point. |
| **Dashed "· N scenes ·" stub** | Connections only, Focus or the filter is folding: N scenes in a row are folded up. Hover for their titles; click to open the run. |

Inactive scenes that aren't marked `offpage` look like ordinary cards; they only appear if someone's timeline includes them.

The **errors · notes** button opens the checks. Errors are things that are wrong in the file. Notes are things worth knowing, which may be exactly what you intend: with time travel, a crossing or an opposite-order link is often the point. Dismiss a note you've confirmed with the **×** at the start of its row (the row under the mouse is highlighted); it's stored in `chronology.json` and comes back if what the note says changes. **Show dismissed** lists them, with **Restore**.

### StoryLineReview *(new)*

Editorial review passes that live alongside the manuscript without changing the prose.

- **Reviews sidebar** lists issues and suggested fixes for the current scene, chapter or novel. Each issue can be agreed with, disagreed with or ignored, with an optional note saying why (the note is kept for later reviews).
- **Invisible anchors** tie each issue to a passage in the scene. They're hidden in the editor and stripped from exports. Click an issue to jump to its passage.
- **Review requests:** the **+** in the Reviews sidebar, or the command **Request review…**, picks a scope and a review "lens" (a note tagged `storyline/lens`, plus optional genre and style lenses). It writes a request to `System/reviews/requests/` and copies a command to the clipboard. The review itself is done outside the plugin (for example by an AI agent) and written back to `System/reviews/` as a JSON file, which the sidebar picks up.
- Waiting requests stay listed in the sidebar with **Copy command** and **Cancel**; **Copy review command…** recovers a lost command.
- Exports (Markdown, HTML, DOCX) strip inline comments as well as review anchors.

---

## Support StoryLine

If StoryLine helps your writing, please consider buying me a coffee. Donations keep the plugin actively maintained.

[![Donate with PayPal](https://www.paypalobjects.com/en_US/i/btn/btn_donate_LG.gif)](https://www.paypal.com/donate?hosted_button_id=A2N2LE7EUBL3A)

---

## Quick Start

1. Install the plugin and enable it in Obsidian settings.
2. Click the StoryLine ribbon icon  in the left sidebar to open the plugin.
3. You'll be prompted to create your first project — give it a name and start writing.

---

## Views

### Corkboard View

A freeform spatial canvas inside the Board view. Use sticky notes to brainstorm and capture your first ideas — then convert them into full scenes when they're ready. Notes are stored in a separate `Notes/` folder to keep your `Scenes/` folder clean; converting a note moves it to `Scenes/` automatically. Notes support markdown and can be styled with different colors. **Image sticky notes** let you pin reference art, maps, and charts directly on the board — drag images from the vault or desktop, add captions with `[[wikilinks]]`, and click to open a fullscreen lightbox. Pin scene cards and notes anywhere on the board and drag to rearrange. Toggle between the standard Kanban columns and corkboard mode with a single click. Positions are saved per project.

![Corkboard View](screenshots/01.Corkboard.jpg)

---

### Board View

Kanban-style scene cards organized by act, chapter, or status. Drag & drop scenes between columns. Color-coded by status, POV, emotion, or tag. Multi-select for bulk edits.

![Board View](screenshots/01.Board.jpg)

---

### Plotgrid View

Spreadsheet-style grid for mapping scenes against plotlines, themes, or story threads. Each cell can hold free text, formatting, colors, and linked scene cards. Double-click any cell to edit. Sticky headers keep row and column labels visible while scrolling.

Act and chapter divider bands show where story sections begin and end. Scene rows are color-coded by status. Click any row or column header to jump straight to the file. Uses the same shared filters as the Board and Timeline views. When a cell has a linked scene, the inspector shows a tabbed panel — edit cell notes or the full scene details without leaving the grid.

**Auto-Note** — When enabled (on by default), typing into an empty cell automatically creates a linked corkboard note. The note is tagged as an idea with a plotgrid origin label so you can trace it back to the row and column it came from. Toggle Auto-Note on or off from the toolbar.

**Codex Entity Tags** — Each cell automatically shows color-coded pills for characters, locations, and codex entries detected in the cell text or linked scene prose.

![Plotgrid View](screenshots/02.Plotgrid.jpg)

---

### Timeline View

Chronological scene timeline with visual markers for intensity, status, and duration. Supports swimlane grouping by POV, character, location, or plotline.

![Timeline View — Overview](screenshots/03.Timeline.jpg)

![Timeline View — Swimlanes](screenshots/04.Timeline.jpg)

---

### Plotlines View

Track plotlines across your scenes with two view modes: a transit-style **subway map** (default) and a classic **list view**. The subway map uses flat SVG lanes with gradient connectors between shared scenes, act dividers, and scene labels with tag pills. Drag to pan large stories. Assign per-tag colors directly from the plotline header using the palette button or right-click context menu.

![Plotlines — Subway Map](screenshots/05.Plotlines-subway.jpg)

![Plotlines — List View](screenshots/05.Plotlines.jpg)

---

### Manuscript View

Scrivenings-style continuous document view. Every scene is rendered as an embedded Live Preview editor, ordered by act → chapter → sequence, so you can read and edit your entire story in one scrollable page without switching files.

Act and chapter dividers appear automatically between sections. Each scene block has a header with the scene title and a color-coded status badge. Click the title to open the file in a new tab. Supports the same shared filters as other views. A word count footer shows scene count and total words.

**Plain Text** — toggle on to hide wiki-link styling, tag prefixes, and external-link URLs so the text reads like clean prose.

**Lock Links** — toggle on to make internal links and tags non-editable. The cursor skips over link text, preventing accidental changes while you write around them.

Both toggles default to ON and appear in the filter bar.

**Focus Mode** — click the glasses icon to dim, darken, and blur surrounding UI so you can focus purely on writing. Configurable in Settings with sliders for dim, darken, and blur amounts.

![Manuscript View](screenshots/Manuscript.jpg)

---

### Characters View

Rich character profiles with collapsible sections: basic info, physical traits, personality, backstory, relationships, character arc, and custom fields. **Portrait images** — click to add a character image (import from computer or choose from vault). Portraits display on overview cards (64×64 px) and in the detail editor (96×96 px). **Image gallery** with carousel, captions, and a floating lightbox viewer. Includes a force-directed relationship map and a story graph showing how characters connect to scenes, locations, and props.

In version 1.5.0, Characters live inside the new **Codex** hub alongside Locations and any custom categories you create.

![Characters — Profile](screenshots/06.Characters.jpg)

![Characters — Relationship Map](screenshots/07.Characters.jpg)

![Characters — Story Graph](screenshots/08.Characters.jpg)

![Characters — Additional View](screenshots/09.Characters.jpg)

---

### Locations View

Hierarchical worldbuilding with worlds as top-level containers and locations nested underneath. Each location has fields for atmosphere, significance, and narrative role. **Portrait images** — add images to worlds and locations; thumbnails appear in the tree view and larger portraits in the detail editor. **Image gallery** with carousel, captions, and lightbox.

Locations are now part of the **Codex** hub in version 1.5.0.

![Locations — Overview](screenshots/10.Locations.jpg)

![Locations — Detail](screenshots/11.Locations.jpg)

---

### Navigator View

A compact sidebar panel for quick scene navigation. Search, sort, and filter your scenes without leaving your current view. Includes plotline filtering with color-coded dots and scene counts, five sort modes (sequence, status, recent, words, title), act grouping with collapsible sections, pinned scenes for quick access, and a progress bar. Opens automatically when a project loads (configurable) or via the command palette. A **Scene Details** button opens the Inspector sidebar for the active scene.

![Navigator View](screenshots/StoryLine_Navigator.jpg)

---

### Scene Details Sidebar

A standalone sidebar panel that displays the full Inspector for the currently active scene file. View and edit all scene metadata — title, status, POV, characters, location, tags, conflict, notes, and more — side-by-side with your writing. The panel auto-updates when you switch between files in the editor. Open it from the Navigator's **Scene Details** button or the command palette.

---

### Stats View

Statistics dashboard with eight collapsible sections: project overview with goal tracking and reading time estimate, writing sprint timer with **daily / weekly / monthly progress rings** and streak, writing history with daily bar charts (7d/30d/90d/All), progress breakdown by status/chapter/act, character & world coverage analysis with character × chapter heatmap, setup & payoff map with chain visualization, pacing & tension with dialogue ratio, tension curve, and pacing coach, prose analysis with readability scores and word frequency, echo finder for repeated phrases, and automated plot hole warnings.

![Stats — Overview](screenshots/12.Stats.jpg)

![Stats — Pacing Analysis](screenshots/13.Stats.jpg)

![Stats — Plot Hole Detection](screenshots/14.Stats.jpg)

![Stats — Writing Sprint](screenshots/15.Stats.jpg)

![Stats — Additional](screenshots/15b.Stats.jpg)

![Stats — Additional](screenshots/15c.Stats.jpg)

---

## Export

Six export formats: Markdown, JSON, CSV, HTML, PDF, and DOCX. Export either an outline (metadata + stats) or a full manuscript. DOCX export includes its own settings for page size, margins, font, and header styles. PDF export works on desktop. DOCX and HTML export also work on mobile.

![Export](screenshots/16.Export.jpg)

---

## Key Features

- **Scrivener Import** — Import a .scriv project (Scrivener 2 & 3) as a new StoryLine project. Attempts to convert scenes, characters, locations, and research. Results may vary — review imported data carefully. Access via Settings → Import or the command palette.
- **Custom Scene Fields** — Define your own metadata fields on every scene (Story Grid functions, Truby aspects, beat-sheet labels, genre conventions, anything your method needs). Edit values in the Inspector, group the Kanban board by them, filter scenes by them, and see them as badges on scene cards. Managed under Settings → Custom Scene Fields.
- **Codex Hub** — A unified hub for Characters, Locations, and your own custom categories (Props, Factions, Magic Systems — whatever you need). Each category gets its own folder, search, and detail pages. Two-way change detection flags scenes that reference modified codex entries.
- **Codex Linking** — Associate Codex entries with scenes via tag-pill inputs in the Inspector and right-click assignment from detected links. Codex categories also appear as column sources in Plot Grid sync.
- **Scene Colors** — Assign a custom background tint to any scene card from the right-click menu in Board, Timeline, or Navigator views.
- **Manuscript View** — Scrivenings-style continuous document with embedded Live Preview editors. Read and edit your whole story in one scrollable page. Plain Text, Lock Links, and Focus Mode toggles for distraction-free writing.
- **Scene Management** — Full metadata, six-stage status pipeline, drag-and-drop, multi-select bulk edits, notes, snapshots, and reusable templates. Optional **subtitle** field for scene headings.
- **View Snapshots** — Save and restore project-wide layout snapshots (corkboard positions, Plot Grid state, scene ordering). Auto-saves while active. Per-project, stored in `System/Snapshots/`.
- **Scene Archive** — Right-click a scene to archive it. Archived scenes are moved to an `Archive/` folder and hidden from all views. Restore them via the archive button in the Board toolbar.
- **Corkboard Mode** — Freeform spatial canvas with text and image sticky notes for brainstorming. Drag images from vault or desktop, add captions with wikilinks, open lightbox previews. Convert notes into scenes when ready.
- **DOCX / PDF / HTML Export** — Export manuscripts and outlines to Word, PDF, and standalone HTML. DOCX includes configurable page size, margins, and font settings.
- **Timeline Modes** — Ten non-linear narrative modes: flashback, flash-forward, parallel, frame, simultaneous, time skip, dream, mythic, circular, and linear.
- **Beat Sheet Templates** — Save the Cat, Three-Act, Hero's Journey, Seven-Point, Story Circle, Romancing the Beat, 27 Chapter Method — scaffold your acts with named beats. The template name is stored as a `beatsheet` YAML field on each scene.
- **Relationship Map** — Interactive force-directed graph with six color-coded relationship types.
- **Story Graph** — Visualize how scenes connect to characters, locations, and props via `#tags` and `[[wikilinks]]`.
- **Link Scanner** — Auto-detects `[[wikilinks]]`, `#tags`, and plain-text name mentions in scene text and entity fields, classifies them as characters, locations, codex entries, or other.
- **Cross-Entity References** — "Referenced By" panel on every character, location, and codex detail page shows which other entities and scenes mention it. Uses `[[wikilinks]]`, `#tags`, and plain-text name detection.
- **Hide / Show Fields** — Hide built-in fields you don't use (per entity type) to declutter editors. Hover any field label → click the eye icon. Data is never deleted.
- **Tag Type Overrides** — Right-click any tag to reclassify it (prop, location, character, other).
- **Filtering & Presets** — Filter by status, character, location, tag, or free text. Save presets for quick reuse.
- **Setup / Payoff Tracking** — Link foreshadowing and resolution scenes. Warns about unresolved setups. Renaming a scene automatically updates all setup/payoff references.
- **Plot Hole Detection** — Automated validation across six categories.
- **Pacing Analysis** — Bar charts and histograms for scene length and distribution.
- **Writing Sprint** — Built-in countdown timer for focused writing sessions.
- **Writing Goals** — Set daily, weekly, and monthly word-count targets in Settings → Writing Goals. The Stats view shows three circular progress rings (Today / This week / This month) that turn green when you hit each goal.
- **Custom Location Types** — Add your own location types (Planet, Star System, Galaxy, Dimension, etc.) under Settings → Custom Location Types, or use the **+ Add custom type…** option in the Location editor's Type dropdown. Built-in types like City, Town, and Wilderness remain available.
- **Story Navigator** — Compact sidebar panel with search, sort, plotline filter, act grouping, pinned scenes, progress bar, and a **Scene Details** button. Auto-opens on project load.
- **Scene Details Sidebar** — Standalone Inspector panel that follows the active editor file. Edit scene metadata side-by-side with your writing.
- **Research Sidebar** — Right-sidebar panel for storing research notes, web clips, images, and open questions. Search, tag filter, type filter, and auto-suggest mode that surfaces relevant posts based on the active scene's metadata.
- **Series Mode** — Group multiple books into a series with a shared Codex. Characters, locations, and custom categories are stored once and shared across all books. From v1.9.5 you can also mark individual entities as **book-only** (right-click → Demote / Restrict to <book>) so each book can have its own minor characters and locations on top of the shared cast.
- **Additional Source Folders** *(Experimental)* — Point StoryLine at any vault folder and it will scan all `.md` files, routing each to the correct manager by its frontmatter `type:` field. Supports any folder structure.
- **Color Coding** — Color by status, POV, emotion, act, or tag. **16 built-in color schemes** (4 Catppuccin + 12 mood-based palettes) or custom. Per-tag overrides from Plotlines view or Settings. HSL fine-tuning sliders for plotline and sticky note palettes. Dark/light mode aware.
- **Per-Project Colors** — Optionally save color scheme, HSL adjustments, and sticky note theme per project so each book can have its own look.
- **Sticky Note Themes** — Six built-in sticky note color themes (Classic, Pastel, Earth, Jewel, Neon, Mono) with per-note overrides and HSL sliders.
- **Plotline Subway Map** — Transit-style SVG visualization with gradient connectors, act dividers, scene labels, and drag-to-pan.
- **Image Galleries** — Add up to 10 images per character or location with captions, carousel browsing, and a floating lightbox viewer.
- **Custom Field Templates** — Define your own reusable fields for characters, locations, and scenes. Supports text, textarea, dropdown, and **multi-select (tags)** input types. Multi-select fields can pull options from a vault folder.
- **Autocomplete Inputs** — Character, location, and tag fields use smart autocomplete with tag-pill styling.
- **Chapter Descriptions** — Add descriptions to acts and chapters via the Board view's right-click menu.
- **Undo / Redo** — `Ctrl+Z` / `Ctrl+Shift+Z` with a 50-action stack.

---

## Keyboard Shortcuts

| Shortcut                  | Action                |
| ------------------------- | --------------------- |
| `Ctrl+Shift+1–7`          | Switch between views  |
| `Ctrl+Shift+N`            | Quick-add a new scene |
| `Ctrl+Shift+E`            | Export project        |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo           |

---

## Project Structure

```
StoryLine/
  My Novel.md              ← Project file (Markdown + YAML frontmatter)
  My Novel/
    Scenes/                ← Scene files (Markdown + frontmatter)
    Notes/                 ← Corkboard sticky notes
    Archive/               ← Archived (cut) scenes
    Research/              ← Research posts (notes, web clips, questions)
    Codex/                 ← Codex hub folder
      Characters/          ← Character profiles (Markdown + frontmatter)
      Locations/           ← Location & world profiles (Markdown + frontmatter)
      [Custom]/            ← Any custom categories you add
    System/                ← Per-project settings (JSON, auto-managed)
    Exports/               ← Exported files
```

Series projects use a shared Codex at the series level:

```
StoryLine/
  My Series/
    series.json            ← Series manifest
    Codex/                 ← Shared Codex (Characters, Locations, custom)
    Book One.md
    Book One/
      Scenes/
      System/
```

All files are standard Markdown with YAML frontmatter. Edit them directly in Obsidian or through StoryLine's UI.

---

## Multiple Projects

Create, switch, and fork projects from the command palette. Each project gets its own folder structure. The last-used project is remembered across sessions.

---

## Series Mode

Group multiple book projects into a **series** with a shared Codex. Characters, locations, and custom categories are stored once at the series level and available in every book — no duplication.

- **Create Series** — Command palette → **Create Series from Current Project**, or **Settings → Project Management → Create Series**. Your book moves into a new series folder with a shared Codex.
- **Add to Series** — Command palette → **Add Current Project to Series**. Pick an existing series; your book and its Codex entries are migrated in.
- **Remove from Series** — Command palette → **Remove Current Project from Series**. The shared Codex is copied back into a local Codex and the book moves out.
- **Rename Book** — **Settings → Project Management → Rename book**. Renames the project file, folder, and updates frontmatter and series manifest.
- **Manage Series** — **Settings → Project Management → Manage Series**, or the "Manage Series…" button in the Open Project modal. View, rename, reorder, add, or remove books.

When a project belongs to a series, the project selector shows a series badge. All views (Characters, Locations, Codex) automatically use the shared series Codex — your workflow stays the same.

> **Required Obsidian setting:** Before creating or joining a series, make sure **Settings → Files & Links → "Automatically update internal links"** is turned **ON**. StoryLine checks this before migration and will block the operation if it's off — otherwise `[[wikilinks]]` would break when files move.

```
StoryLine/
  My Series/
    series.json
    Codex/
      Characters/
      Locations/
    Book One.md
    Book One/
      Scenes/
      System/
    Book Two.md
    Book Two/
      Scenes/
      System/
```

---

*StoryLine v1.8.4 — Transform your vault into a powerful book planning tool.*

---

MIT License
