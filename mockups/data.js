/* Inky Letters mockups: synthetic vault. No real note content lives here (CLAUDE.md: public repo = public logs). */
'use strict';

/* [title, folder, tags, links out, blurb, age, words] */
const NOTES = [
  ['Slow software', 'Projects', ['writing/essays', 'tools'], ['Reading list 2026', 'Garden of small tools', 'Sourdough starter log', 'Quiet notifications', 'Offline first checklist'], 'Software that waits for you. A first pass at what makes a tool feel calm, collected over a few weeks of notes.', '9 min', 1284],
  ['Garden of small tools', 'Projects', ['tools'], ['Slow software', 'Keyboard shortcuts I use', 'Offline first checklist', 'Graph colors'], 'A running list of small programs that do one thing and stay out of the way.', '2 h', 640],
  ['Trail map planning', 'Projects', ['outdoors'], ['Packing list', 'Weekend workshop'], 'Three loops near the reservoir, each under ten kilometres. Compare water stops and shade.', '1 d', 410],
  ['Weekend workshop', 'Projects', ['events', 'writing/drafts'], ['Trail map planning', 'Tea notes', 'Meeting habits', 'Book club questions'], 'Saturday session in the studio. Talk about slow software for ten minutes, then make things.', '3 d', 220],
  ['Packing list', 'Projects', ['outdoors'], ['Trail map planning'], 'Water, shell layer, paper map, the small stove, tea, a spare pair of socks.', '4 d', 96],
  ['Reading list 2026', 'Notes', ['reading'], ['Slow software', 'Book club questions', 'Meeting habits'], 'Eleven books so far this year. Three of them feed the essay on calm tools.', '1 d', 780],
  ['Sourdough starter log', 'Notes/Kitchen', ['kitchen', 'fermentation'], ['Fermentation basics', 'Tea notes'], 'Day 6. The starter doubled in four hours at room temperature. Smells like green apples.', '5 h', 530],
  ['Fermentation basics', 'Notes/Kitchen', ['kitchen', 'fermentation'], ['Sourdough starter log', 'Plant watering schedule'], 'Salt ratios, temperatures, and what a healthy ferment smells like.', '6 d', 910],
  ['Plant watering schedule', 'Notes', ['home'], ['Lighting for small rooms'], 'Ferns on Monday and Thursday. The cactus is fine. Do not touch the cactus.', '2 d', 140],
  ['Lighting for small rooms', 'Notes', ['home', 'design'], ['Plant watering schedule', 'Tea notes'], 'Warm lamps at eye level beat one bright ceiling light. Notes on bulb colour and placement.', '8 d', 360],
  ['Tea notes', 'Notes/Kitchen', ['kitchen'], ['Sourdough starter log', 'Weekend workshop'], 'Oolong at 90 degrees for three minutes, twice. The second steep is the good one.', '3 d', 188],
  ['Meeting habits', 'Notes', ['work'], ['Reading list 2026', 'Quiet notifications'], 'Start with the decision needed. End five minutes early. Write the outcome in one line.', '12 d', 305],
  ['Keyboard shortcuts I use', 'Notes', ['tools'], ['Garden of small tools'], 'The ten shortcuts I actually reach for, and the fifty I keep forgetting.', '20 d', 210],
  ['Book club questions', 'Notes', ['reading'], ['Reading list 2026'], 'Which scene would you cut, and which one would you protect?', '9 d', 120],
  ['Quiet notifications', 'Ideas', ['tools', 'design'], ['Slow software', 'Meeting habits', 'Offline first checklist'], 'A notification should arrive once, say what changed, and never ask to be dismissed.', '2 d', 275],
  ['Offline first checklist', 'Ideas', ['tools'], ['Slow software', 'Garden of small tools', 'Quiet notifications'], 'Write locally, queue the change, show what is waiting, never block the cursor.', '4 d', 340],
  ['Graph colors', 'Ideas', ['design'], ['Garden of small tools', 'Lighting for small rooms'], 'Cluster by folder, vary lightness as well as hue, keep edges quiet.', '15 d', 150],
  ['Capture gestures', 'Ideas', ['tools'], ['Quiet notifications', '2026-12-19'], 'A box that opens fast and closes faster. Voice, share sheet and a lock screen shortcut are candidates.', '1 d', 190],
  ['2026-12-19', 'Journal/2026', ['daily'], ['Slow software', 'Capture gestures'], 'Check the starter. Reread the slow software draft, cut the second paragraph.', 'today', 85],
  ['2026-12-18', 'Journal/2026', ['daily'], ['Weekend workshop', 'Tea notes'], 'Booked the studio. Tried the oolong again.', '1 d', 120],
  ['2026-12-17', 'Journal/2026', ['daily'], ['Plant watering schedule', 'Reading list 2026'], 'Watered the ferns. Finished chapter nine.', '2 d', 90],
  ['2026-12-16', 'Journal/2026', ['daily'], ['Packing list'], 'Walked the north loop. Need a better water bottle.', '3 d', 70],
  ['2026-12-15', 'Journal/2026', ['daily'], ['Sourdough starter log'], 'Started a new starter. Flour, water, patience.', '4 d', 60],
  ['Old budget sketch', 'Archive', ['finance'], ['Meeting habits'], 'A rough plan from 2024, kept for the column headings only.', '2 y', 200],
  ['2024 reading list', 'Archive', ['reading'], ['Reading list 2026'], 'Nine books. The gardening one held up best.', '2 y', 150],
  ['Bike repair log', 'Archive', ['home'], [], 'Chain replaced in March. Brake pads next spring.', '1 y', 110],
  ['Loose thought about doors', 'Notes', [], [], 'Doors that close softly make a house feel kinder.', '30 d', 30],
  ['Shopping list template', 'Archive', ['home'], [], 'Produce, pantry, dairy, other. One line each.', '1 y', 40],
  ['Maya Chen', 'People', ['person'], ['Weekend workshop'], 'Runs the studio. Prefers email in the morning. Lent the projector last time.', '3 d', 70],
  ['Jonas Okafor', 'People', ['person'], ['Reading list 2026'], 'Book club host. Always brings the second copy.', '9 d', 45],
  ['Priya Raman', 'People', ['person'], [], 'Trail friend. Knows every water stop within an hour of the reservoir.', '12 d', 52],
  ['Ask Maya about a projector', 'Inbox', ['fleeting'], [], 'Does the studio have a projector for the workshop talk? Ask Maya before Friday.', '1 h', 22],
  ['Quiet badges instead of alerts', 'Inbox', ['fleeting'], [], 'What if the only signal is a small badge that never makes a sound?', '5 h', 24],
  ['Try 70 percent hydration', 'Inbox', ['fleeting'], [], 'Sourdough: next bake try 70 percent hydration and a longer fold.', '1 d', 18],
  ['Widgets as fenced blocks', 'Inbox', ['fleeting'], [], 'Tasks due this week as a block you can drop into any note.', '2 d', 20],
  ['Book on slow cities from Priya', 'Inbox', ['fleeting', 'reading'], [], 'Priya recommended a book about slow cities. Get the title.', '6 d', 16],
];

/* The People folder is the contact book: file name and aliases are what the suggester matches. */
const PEOPLE = [
  { title: 'Maya Chen', aliases: ['Maya', 'Maya C'] },
  { title: 'Jonas Okafor', aliases: ['Jonas'] },
  { title: 'Priya Raman', aliases: ['Priya'] },
];

/* Fleeting notes waiting in the slip box, with what the suggester proposes. Scores are synthetic. */
const INBOX = [
  { title: 'Ask Maya about a projector', age: '1 h', person: 'Maya Chen', best: ['Weekend workshop', 0.81], more: ['Trail map planning', 0.33], kind: 'append', why: 'Mentions Maya and the workshop talk.' },
  { title: 'Quiet badges instead of alerts', age: '5 h', best: ['Quiet notifications', 0.88], more: ['Slow software', 0.61], kind: 'append', why: 'Nearly the same idea as an existing note.' },
  { title: 'Try 70 percent hydration', age: '1 d', best: ['Sourdough starter log', 0.79], more: ['Fermentation basics', 0.7], kind: 'append', why: 'Same subject, new detail.' },
  { title: 'Widgets as fenced blocks', age: '2 d', best: ['Garden of small tools', 0.46], more: ['Capture gestures', 0.4], kind: 'new', suggestTitle: 'Widgets as code blocks', suggestFolder: 'Ideas', why: 'Nothing close enough. This looks like a new idea.' },
  { title: 'Book on slow cities from Priya', age: '6 d', person: 'Priya Raman', best: ['Reading list 2026', 0.57], more: ['Slow software', 0.44], kind: 'append', why: 'Mentions Priya and the reading list.' },
  { title: 'A calm tool waits for you', age: '3 h', lit: 'Glimmer', best: ['Slow software', 0.74], more: ['Quiet notifications', 0.52], kind: 'append', why: 'A highlight from a book you listened to.' },
  { title: 'Rest is part of the recipe', age: '1 d', lit: 'Harbor', best: ['Sourdough starter log', 0.62], more: ['Fermentation basics', 0.58], kind: 'append', why: 'A highlight from a saved article.' },
];

/* Pairs the suggester thinks should be linked but are not. Shown as dashed amber edges on the graph. */
const SUGG = [
  ['Slow software', 'Capture gestures', 0.74],
  ['Capture gestures', 'Offline first checklist', 0.71],
  ['Loose thought about doors', 'Lighting for small rooms', 0.69],
  ['Fermentation basics', 'Tea notes', 0.66],
  ['Keyboard shortcuts I use', 'Capture gestures', 0.62],
  ['Graph colors', 'Quiet notifications', 0.6],
  ['Quiet badges instead of alerts', 'Quiet notifications', 0.88],
  ['Ask Maya about a projector', 'Weekend workshop', 0.81],
  ['Try 70 percent hydration', 'Sourdough starter log', 0.79],
  ['Bike repair log', 'Packing list', 0.52],
];

const BOOKMARKS0 = [
  { title: 'Slow software', kind: 'note' },
  { title: 'Garden of small tools', kind: 'note' },
  { title: 'Weekend workshop', kind: 'note' },
  { title: 'A rough pipeline', kind: 'block', of: 'Slow software' },
  { title: 'example.org/field-notes', kind: 'url' },
];

/* Hand written context for the backlinks panel of the open note. */
const BACKLINK_CTX = {
  'Garden of small tools': 'Notes toward [[Slow software]]: every tool here should wait for the person using it.',
  'Reading list 2026': 'Three of these feed the essay in [[Slow software]].',
  'Quiet notifications': 'The same instinct as [[Slow software]], applied to alerts.',
  'Offline first checklist': 'Reference this from [[Slow software]] when it ships.',
  '2026-12-19': '- 08:52 reread [[Slow software]] draft, cut the second paragraph',
};
const UNLINKED = [
  ['Weekend workshop', 'Talk about slow software for ten minutes, then make things.'],
  ['Meeting habits', 'The meeting itself should feel like slow software: one decision, no noise.'],
];

/* The open note, as raw markdown blocks. Rendering is derived from the raw text. */
const DOC_TITLE = 'Slow software: why a calm tool waits for the person who is using it';
const DOC0 = [
  '---\ntags: [writing/essays, tools]\nstatus: draft\naliases: [Calm software]\ncreated: 2026-12-02\ncssclass:   wide\n---',
  '# ' + DOC_TITLE,
  'Software that waits for you. A first pass at what makes a tool feel calm, collected from [[Reading list 2026]] and a few weeks of notes. Related: [[Garden of small tools|small tools]] and #writing/essays.',
  'The test is simple: if you close the lid mid sentence, **nothing is lost**, the *next* open is instant, and ==the file is still yours== in ten years.[^1] A note should weigh about `1 KB` per paragraph, not $n^2$ sync round trips.',
  '[^1]: Margin note. It sits beside the line it explains. On a phone it opens under the paragraph.',
  'Maya suggested pairing the talk with a quiet demo, nothing on a projector until the end.[^2]',
  '[^2]: Ask again before Friday. The studio may not have a projector.',
  'Source: https://example.org/essays/slow-web',
  '## Three habits',
  '- [x] Save on every pause, never on a button',
  '- [ ] Show where a word went when two devices disagree',
  '- [ ] Let the file be the source of truth',
  '> [!note] Why files\n> A folder of plain text outlives every app that opens it.',
  '> [!tip] Try this\n> Close the lid mid sentence on purpose, then open it again.',
  '## A rough pipeline',
  '```mermaid\ngraph LR\nWrite --> Link\nLink --> Find\nFind --> Revisit\nRevisit --> Write\n```',
  '```widget tasks\nscope: Projects\nshow: open\n```',
  '## Weighing the options',
  '| Approach | Works offline | Plain files |\n|---|---|---|\n| Folder of text | yes | yes |\n| Hosted editor | no | no |\n| Local database | yes | no |',
  'Mean words per note over a week:',
  '$$\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$',
  '```go\nfunc Hash(b []byte) string {\n\tsum := sha256.Sum256(b) // identity of a version\n\treturn hex.EncodeToString(sum[:])\n}\n```',
  '![[Sourdough starter log]]',
  '![[trail-sketch.png]]',
  '![Trail map from the walking club](https://example.test/img/trail-map.jpg)',
  'More to say about [[Tools I have not written yet]] once the draft settles.',
];

const HISTORY = [
  { id: 7, when: 'Today 09:41', dev: 'MacBook Air', kind: 'edit', sum: 'Added the pipeline diagram', diff: [['+', '```mermaid'], ['+', 'graph LR'], ['+', 'Write --> Link'], ['=', '## Weighing the options']] },
  { id: 6, when: 'Today 08:55', dev: 'iPhone', kind: 'edit', sum: 'Reworded the opening paragraph', diff: [['-', 'Software that waits. A first pass at what makes a tool calm.'], ['+', 'Software that waits for you. A first pass at what makes a tool feel calm.'], ['=', 'The test is simple: ...']] },
  { id: 5, when: 'Yesterday 22:10', dev: 'MacBook Air', kind: 'edit', sum: 'Added three habits', diff: [['+', '## Three habits'], ['+', '- [ ] Save on every pause, never on a button'], ['=', '> [!note] Why files']] },
  { id: 4, when: 'Yesterday 18:02', dev: 'disk', kind: 'fs', sum: 'Changed on disk by another tool', diff: [['-', 'status: idea'], ['+', 'status: draft'], ['=', 'aliases: [Calm software]']] },
  { id: 3, when: 'Dec 12', dev: 'MacBook Air', kind: 'restore', sum: 'Restored from Dec 9', diff: [['+', '(whole note replaced by the Dec 9 version)']] },
  { id: 2, when: 'Dec 9', dev: 'MacBook Air', kind: 'edit', sum: 'Longer draft, later trimmed', diff: [['+', 'A second paragraph about defaults.'], ['+', 'A third paragraph about sync.']] },
  { id: 1, when: 'Dec 2', dev: 'import', kind: 'import', sum: 'Imported from the old vault', diff: [['+', '(first version)']] },
];

const CONFLICT = {
  path: 'Projects/Weekend workshop.md',
  base: ['# Weekend workshop', 'Date: Saturday 9 January', 'Room: back studio', 'Bring:', '- apron', '- notebook', 'Ends at 4 pm'],
  ours: ['# Weekend workshop', 'Date: Saturday 9 January', 'Room: upstairs studio', 'Bring:', '- apron', '- tape', '- notebook', 'Ends at 4 pm'],
  theirs: ['# Weekend workshop', 'Date: Saturday 9 January', 'Room: garden room', 'Bring:', '- apron', '- notebook', 'Ends at 3 pm'],
  oursMarks: { 2: 'chg', 5: 'add' },
  theirsMarks: { 2: 'chg', 6: 'chg' },
};

const DAILY_ENTRIES = [
  { t: '07:48', text: 'Check the starter, it doubled overnight' },
  { t: '08:52', text: 'Reread [[Slow software]] draft, cut the second paragraph' },
  { t: '11:20', text: 'Idea: a [[Capture gestures]] shortcut on the lock screen' },
];

const TRASH = [
  { title: 'Draft intro v2', folder: 'Projects', when: 'Yesterday 20:14', dev: 'MacBook Air' },
  { title: 'Scratch', folder: 'Notes', when: 'Dec 14', dev: 'iPhone' },
  { title: 'Duplicate of Tea notes', folder: 'Notes', when: 'Dec 11', dev: 'MacBook Air' },
];

const DEVICES = [
  { name: 'MacBook Air', kind: 'laptop', seen: 'Active now', note: 'This device in the desktop view' },
  { name: "Autumn's iPhone", kind: 'phone', seen: '12 seconds ago', note: 'This device in the phone view' },
  { name: 'Mac mini', kind: 'laptop', seen: 'Not yet paired', note: 'Later, with the desktop app' },
];

/* The build the shell names: the image version the watcher installs (docs/UPDATE.md), plus the API level. */
const BUILD = 'r74.4e8c9f1';
const NEXT_BUILD = 'r75.b3d9a20';

/* "Show state" selector: each id is a named S4 Playwright state. [id, label, screen it opens on]. */
const DEMOS = [
  ['none', 'Normal', null],
  ['first-run', 'Empty vault, first run', 'editor'],
  ['empty-folder', 'Empty folder', 'notes'],
  ['no-results', 'Search, no results', 'search'],
  ['empty-slip', 'Empty slip box', 'inbox'],
  ['one-note-graph', 'Graph with one note', 'graph'],
  ['storage-not-kept', 'Storage not kept', 'prefs'],
  ['first-sync-interrupted', 'First sync interrupted', 'firstsync'],
  ['update-failed', 'Update failed', 'updates'],
  ['link-picker', 'Wikilink picker', 'editor'],
];

const SCREENS = [
  { id: 'editor', group: 'Writing', label: 'Live preview',
    what: 'The default writing surface. Click any block to see its markdown; click away to see it rendered. The header has a quiet sync dot with copy link, a Live/Reading toggle, the title (tap it, or the overflow menu\'s Rename, to change the title; the title is the filename, G22) and an overflow menu for the rest. The menu\'s Delete note confirms once in a small dialog, then the toast offers Undo. Margin notes (the small numbers), a widget block, a tip callout and suggestion chips above the footer for contacts, bookmarks and related notes. The format bar above the text is the keyboard accessory on a phone. Properties edit in place (pencil on a row, Add property, remove with Undo; only the line you change is rewritten), and a remote image waits behind a Load button until you tap it.',
    states: ['first-run', 'link-picker'],
    done: ['Margin notes are stored as standard footnotes, [^1] and a [^1]: line (D34).', 'No raw-source mode; Live preview and Reading only (D17).', 'Format bar on desktop and phone; suggestion chips appear only while typing is paused (D65).', 'Deleting a margin note renumbers the rest; properties edit in place; removing a property is Undo; remote images load one tap each (D65).', 'Note menu (D70): Rename from the title or the menu (incoming basename wikilinks are rewritten); Delete confirms once, tombstones the note and offers Undo in the toast. Trash comes with S8b.'],
    ask: [] },
  { id: 'reading', group: 'Writing', label: 'Reading mode',
    what: 'The same document, locked. More air, larger type, links open on tap. The toggle in the top bar flips between the two modes. A remote image shows the same placeholder here, and loading it in either mode loads it in both.',
    states: [],
    done: [],
    ask: ['Should tasks stay tickable in Reading mode (as drawn) or lock too?'] },
  { id: 'notes', group: 'Writing', label: 'Note list',
    what: 'The slide-over from the rail. Bookmarks on top, then three tabs: Notes (recent first, with the folder path), Folders (a real nested tree such as Journal > 2026 and Notes > Kitchen) and Tags. New note takes the folder you are in. Empty folder and Empty vault are drawn under Show state.',
    states: ['empty-folder', 'first-run'],
    done: [],
    ask: ['Do three tabs earn their place, or should folders and tags live in one tree?', 'Should bookmarks live above the tabs (as drawn) or be their own tab?', 'A folder with no notes stays on this device until it holds one. Is the line under it clear enough?'] },
  { id: 'links', group: 'Writing', label: 'Backlinks',
    what: 'The footer strip expands into a slide-over with Links, Outline and History. Links now has a Suggested section: notes the notebook thinks belong with this one, with a closeness bar, and a one tap Link. Unlinked mentions stay below it.',
    states: [],
    done: [],
    ask: ['Is Suggested useful above Linked from, or below (as drawn)?', 'Is "Close match" and "Related" a clear enough reading of the score?'] },
  { id: 'history', group: 'Writing', label: 'History and restore',
    what: 'Every accepted version is kept, so this panel is just a window on the version log. Restoring writes a new version and never removes anything. No slice owns this screen yet (review item G3).',
    states: [],
    done: [],
    ask: ['Is a per-note history enough, or do you also want a vault-wide activity feed?'] },
  { id: 'capture', group: 'Getting around', label: 'Quick capture',
    what: 'The + button, always in the middle. It starts a note, not only a line in the journal. Choose where it goes: a new note (with a folder picker that starts at Inbox), a fleeting note in the slip box, or today\'s journal. The sheet remembers the last destination on this device (New note on a fresh device). The bar under the text inserts bold, italic, links, tags, tasks, callouts, margin notes and bookmarks. Suggestions below suggest people and related notes as you type.',
    states: [],
    done: ['Remember the last destination (New note first run); the folder picker starts at Inbox each time; "Also log it in today\'s journal" is off by default (D74).', 'Desktop shortcut n, Cmd/Ctrl+Enter sends; every new-note entry point opens the sheet (D75).'],
    ask: [] },
  { id: 'inbox', group: 'Getting around', label: 'Slip box',
    what: 'Fleeting notes wait here until you decide what they are. It is a shelf, not a chore: no daily nudge, no count of what is overdue, no streak. Each card shows what the notebook suggests (append to a close note, link a person, or make a new permanent note). "Let it go" moves the note to Archive, where it stays searchable and can come back. Highlights from Harbor and Glimmer appear here too when the setting for that is on.',
    ask: [],
    states: ['empty-slip'],
    done: ['No daily nudge, no counts and no streaks; Let it go moves a note to Archive (round 5e, D29).', 'An empty slip box shows one quiet line: "Nothing waiting here." (D74).', 'S6a: open, Move to folder, Let it go and Send to slip box; suggestions wait for S5/S11 (D75).'] },
  { id: 'more', group: 'Getting around', label: 'More (phone)',
    what: 'The phone tab bar has four places and the plus button, so the rest live here: Slip box, Literature, Graph, Trash, Settings and the command palette. On a laptop the left rail carries them all, with Settings at the bottom. Rule: every screen must be reachable from a visible control without the palette; a test walks the app and fails if one is not.',
    ask: ['Proposed in D31: Graph lives under More on the phone. Keep it there, or bring it back to the tab bar?'] },
  { id: 'literature', group: 'Getting around', label: 'Literature',
    what: 'A shelf of what you read and listened to, kept as plain markdown notes in Literature/. Articles saved in Harbor and books read in Glimmer push their highlights and notes here. Open a source to see its quotes; Listen opens the Glimmer player pinned to the top, with the current word highlighted. Where new highlights go (the slip box, or only logged here) is a setting under Reading.',
    ask: ['Should a quote you make while listening save straight to the source note, or wait for you?', 'Proposed in D29: the Listen player is pinned to the top of a source. Enough, or should it also float on other screens?'] },
  { id: 'palette', group: 'Getting around', label: 'Command palette',
    what: 'Every action in one searchable list, grouped: Capture, This note, Go to, View, Sync, Settings. Open it with Ctrl+Shift+P on desktop, or on a phone by pulling down from the top bar (the small handle above the title; a tap works too, since a swipe cannot be shown here). It is the Quick switcher with a > in front, so one box does both. Pinned and Recent commands sit at the top; hold a command (or right click) to pin it. Holding the + button opens it too. Any new function in the app becomes a command here, and the planned AI tasks (compose, summarize, turn into tasks) live in their own group.',
    ask: ['Pulling down from the top bar was your idea (D27) and holding + also opens it (D28). Is that enough, or is another gesture wanted?', 'Should it be able to run on a selection, such as Summarize or Turn into a task list, once the AI slice exists?'] },
  { id: 'daily', group: 'Getting around', label: 'Daily note',
    what: 'Today\'s note with the capture lines above the open body, a day pager and a month calendar. Days with a note carry a dot. Today\'s file is created on first write, never on a read-only visit.',
    ask: [],
    done: ['A new daily note starts blank; templates come later (D35, your words in round 5k).', 'The day starts at midnight in one home zone (D42).', 'S6a: the drawn dashboard with a live-preview body; visiting a day never creates the file (D75).'] },
  { id: 'search', group: 'Getting around', label: 'Search',
    what: 'Full-text search (FTS5) with live results. The Folder and Tag rows are filters built from your vault, not recent searches. Below the results, Related by meaning shows notes that do not contain your words but sit close in meaning.',
    ask: ['Operators such as tag:work or path:Projects/ : useful or noise?', 'Is Related by meaning welcome under results, or a distraction?', 'With no match, is "Nothing matches" and a way to clear the filters enough, or should it offer to create a note with that title?'],
    states: ['no-results', 'first-run'] },
  { id: 'switcher', group: 'Getting around', label: 'Quick switcher',
    what: 'Press Cmd+K or Ctrl+K anywhere. One box for jumping to a note by name and for running commands. Arrow keys move, Enter runs. It is the fastest way around a 2,110 note vault and is not in the plan yet (review item G2).',
    ask: ['Keep commands in the same box as notes, or notes only?'] },
  { id: 'graph', group: 'Getting around', label: 'Graph',
    what: 'A deterministic force layout of the synthetic notes, tuned to the S7 numbers (the real build uses d3-force). Hover to highlight, click for a card. New: Suggested links draws dashed amber lines between notes that belong together but are not linked, and Orphans rings the notes with no links at all, so the graph shows what to connect next instead of only what you already did.',
    ask: ['Do you want to accept a suggested link from the graph itself?', 'Is the ring on orphans clear, or too loud?', 'With one note there is nothing to connect. Is a single lit point and one sentence right, or should Graph stay out of the way until there are links?'],
    states: ['one-note-graph'] },
  { id: 'conflict', group: 'Trust', label: 'Conflict',
    what: 'Two devices edited the same note while one was offline. Base, yours and theirs sit side by side. Pick a side, or open Merge: clean changes apply together and only the true clash needs a choice. Nothing is saved until you press the button.',
    done: ['The mockup is the UI spec as drawn; a clean conflict offers one-tap Merge from the banner (G7); "Keep theirs" keeps the hint that your version stays in history (D77).'],
    ask: [] },
  { id: 'trash', group: 'Trust', label: 'Trash',
    what: 'Deleted notes are tombstones, so this list is also the undo. Restore is the only action. There is no Delete forever because nothing may lose a word.',
    ask: ['Is a permanent delete ever wanted? (It would break the never lose a word rule, so it needs a decision.)'] },
  { id: 'prefs', group: 'Trust', label: 'Settings',
    what: 'A big settings panel as nested menus with a back button: a list of grouped sections, each opening its own page (Sync, This device, Capture, Editor, Margin notes, Suggestions, Contacts, Widgets, Bookmarks, Daily notes, Appearance, Local copy and Your data). Change the sync state in the toolbar above to see the status card react. Flags show which rows are new ideas.',
    ask: ['Which of these settings do you really want? Fewer is better.', 'How long should a change wait unsent before the editor warns you: 1 day, 3 days or 7 days? (Drawn: 2 days, so you can see the state.)', 'A note too large for the server (413) stays on this device and says so. Should it also offer to split the note, or is saying so enough?', 'Local copy on this Mac is a future item (D15). Keep it visible but off?'],
    states: ['storage-not-kept'],
    done: ['Settings are nested pages with a back button (round 5d).'] },
  { id: 'updates', group: 'Trust', label: 'Updates',
    what: 'Settings, App, Updates. It shows what the server-side updater reports and nothing else: the version running, the newest version, the last result and when the updater last checked in. It never installs on its own. You ask, the server finishes any writes, saves a snapshot, starts the new version and goes back by itself if the new one is not healthy. Use the Show strip at the top of the page to step through every state the updater can produce. The build name also sits in the settings footer, on the More page on a phone and in the tooltip on the logo.',
    ask: ['Is Updates right as its own page under App, or does it belong inside Sync?', 'Should an available update show anywhere outside this page (a dot on Settings), or only here? Drawn: only here, so nothing nags.', 'The build is named like the image, r74.4e8c9f1, instead of v0.1.0. Is that readable enough?', 'Should Update now ask first, or is one tap fine because the server rolls back on its own?'],
    states: ['update-failed'],
    done: [] },
  { id: 'firstsync', group: 'Trust', label: 'First sync',
    what: 'A fresh device pulls the whole vault. You can start writing before it finishes. Notes arrive first; attachments load as you open them, because the old vault is 2.6 GB.',
    ask: ['Is "write while it loads" the right promise, or should the first run block until notes are in?', 'If the connection drops partway, is "picks up where it stopped" with one Try again enough?'],
    states: ['first-sync-interrupted'],
    done: [] },
];

/* Literature: synthetic sources. Harbor saves articles, Glimmer reads books. */
const LIT = [
  { id: 'l1', src: 'Glimmer', kind: 'book', title: 'The Unhurried Machine', by: 'Synthetic Author', when: '2 days ago', text: 'A calm tool waits for the person who is using it. It does not ask for attention it has not earned.', quotes: [
    { q: 'A calm tool waits for the person who is using it.', note: 'Same idea as Slow software.', col: 'amber', sent: false },
    { q: 'It does not ask for attention it has not earned.', note: '', col: 'sage', sent: true } ] },
  { id: 'l2', src: 'Harbor', kind: 'article', title: 'Why the dough needs a rest', by: 'example.test', when: '5 days ago', text: 'Resting lets the flour finish absorbing water. Fifteen minutes is enough for pancakes; bread wants hours.', quotes: [
    { q: 'Resting lets the flour finish absorbing water.', note: 'Add to the sourdough log.', col: 'amber', sent: false } ] },
  { id: 'l3', src: 'Harbor', kind: 'article', title: 'Small maps for long walks', by: 'example.test', when: '2 weeks ago', text: 'A good trail map shows what you will decide, not everything that exists.', quotes: [
    { q: 'A good trail map shows what you will decide, not everything that exists.', note: '', col: 'blue', sent: true } ] },
];
