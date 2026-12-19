/* Margio mockups: synthetic vault. No real note content lives here (CLAUDE.md: public repo = public logs). */
'use strict';

/* [title, folder, tags, links out, blurb, age, words] */
const NOTES = [
  ['Slow software', 'Projects', ['writing/essays', 'tools'], ['Reading list 2026', 'Garden of small tools', 'Sourdough starter log', 'Quiet notifications', 'Offline first checklist'], 'Software that waits for you. A first pass at what makes a tool feel calm, collected over a few weeks of notes.', '9 min', 1284],
  ['Garden of small tools', 'Projects', ['tools'], ['Slow software', 'Keyboard shortcuts I use', 'Offline first checklist', 'Graph colors'], 'A running list of small programs that do one thing and stay out of the way.', '2 h', 640],
  ['Trail map planning', 'Projects', ['outdoors'], ['Packing list', 'Weekend workshop'], 'Three loops near the reservoir, each under ten kilometres. Compare water stops and shade.', '1 d', 410],
  ['Weekend workshop', 'Projects', ['events', 'writing/drafts'], ['Trail map planning', 'Tea notes', 'Meeting habits', 'Book club questions'], 'Saturday session in the studio. Talk about slow software for ten minutes, then make things.', '3 d', 220],
  ['Packing list', 'Projects', ['outdoors'], ['Trail map planning'], 'Water, shell layer, paper map, the small stove, tea, a spare pair of socks.', '4 d', 96],
  ['Reading list 2026', 'Notes', ['reading'], ['Slow software', 'Book club questions', 'Meeting habits'], 'Eleven books so far this year. Three of them feed the essay on calm tools.', '1 d', 780],
  ['Sourdough starter log', 'Notes', ['kitchen', 'fermentation'], ['Fermentation basics', 'Tea notes'], 'Day 6. The starter doubled in four hours at room temperature. Smells like green apples.', '5 h', 530],
  ['Fermentation basics', 'Notes', ['kitchen', 'fermentation'], ['Sourdough starter log', 'Plant watering schedule'], 'Salt ratios, temperatures, and what a healthy ferment smells like.', '6 d', 910],
  ['Plant watering schedule', 'Notes', ['home'], ['Lighting for small rooms'], 'Ferns on Monday and Thursday. The cactus is fine. Do not touch the cactus.', '2 d', 140],
  ['Lighting for small rooms', 'Notes', ['home', 'design'], ['Plant watering schedule', 'Tea notes'], 'Warm lamps at eye level beat one bright ceiling light. Notes on bulb colour and placement.', '8 d', 360],
  ['Tea notes', 'Notes', ['kitchen'], ['Sourdough starter log', 'Weekend workshop'], 'Oolong at 90 degrees for three minutes, twice. The second steep is the good one.', '3 d', 188],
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
const DOC0 = [
  '---\ntags: [writing/essays, tools]\nstatus: draft\naliases: [Calm software]\ncreated: 2026-12-02\n---',
  '# Slow software',
  'Software that waits for you. A first pass at what makes a tool feel calm, collected from [[Reading list 2026]] and a few weeks of notes. Related: [[Garden of small tools|small tools]] and #writing/essays.',
  'The test is simple: if you close the lid mid sentence, **nothing is lost**, the *next* open is instant, and ==the file is still yours== in ten years. A note should weigh about `1 KB` per paragraph, not $n^2$ sync round trips.',
  '## Three habits',
  '- [x] Save on every pause, never on a button',
  '- [ ] Show where a word went when two devices disagree',
  '- [ ] Let the file be the source of truth',
  '> [!note] Why files\n> A folder of plain text outlives every app that opens it.',
  '## A rough pipeline',
  '```mermaid\ngraph LR\nWrite --> Link\nLink --> Find\nFind --> Revisit\nRevisit --> Write\n```',
  '## Weighing the options',
  '| Approach | Works offline | Plain files |\n|---|---|---|\n| Folder of text | yes | yes |\n| Hosted editor | no | no |\n| Local database | yes | no |',
  'Mean words per note over a week:',
  '$$\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$',
  '```go\nfunc Hash(b []byte) string {\n\tsum := sha256.Sum256(b) // identity of a version\n\treturn hex.EncodeToString(sum[:])\n}\n```',
  '![[Sourdough starter log]]',
  '![[trail-sketch.png]]',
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

const SCREENS = [
  { id: 'editor', group: 'Writing', label: 'Live preview',
    what: 'The default writing surface. The note is a centered column; click any block to see its markdown, click away to see it rendered. Tasks toggle, wikilinks and tags are styled, and Mermaid, math, tables, callouts, code and embeds all render in place.',
    ask: ['Is the column width right? Try the sliders under Tweaks.', 'Properties block at the top: always open, or folded to one line until clicked?', 'Should the note title be the filename (as drawn) or the first heading?'] },
  { id: 'reading', group: 'Writing', label: 'Reading mode',
    what: 'The same document, locked. More air, larger type, links open on tap. The toggle in the top bar flips between the two modes.',
    ask: ['Should tasks stay tickable in Reading mode (as drawn) or lock too?'] },
  { id: 'notes', group: 'Writing', label: 'Note list',
    what: 'The slide-over from the rail. Three tabs: Notes (recent first), Folders (the real tree) and Tags (nested). It closes when you pick a note.',
    ask: ['Do three tabs earn their place, or should folders and tags live in one tree?', 'Pinned and recent notes: a section at the top, or leave them to search?'] },
  { id: 'links', group: 'Writing', label: 'Backlinks',
    what: 'The footer strip expands into a slide-over with three tabs: Links (backlinks, unlinked mentions, links out), Outline and History. Unlinked mentions can be turned into links with one tap.',
    ask: ['Unlinked mentions are not in the plan yet (review item G6). Keep?', 'Hover preview of a linked note: wanted on desktop?'] },
  { id: 'history', group: 'Writing', label: 'History and restore',
    what: 'Every accepted version is kept, so this panel is just a window on the version log. Restoring writes a new version and never removes anything. No slice owns this screen yet (review item G3).',
    ask: ['Is a per-note history enough, or do you also want a vault-wide activity feed?'] },
  { id: 'capture', group: 'Getting around', label: 'Quick capture',
    what: 'The composer sheet from D16. Type, send, and it lands under a timestamp in today\'s note, then the sheet closes where you were. On the phone this is the screen the app opens to.',
    ask: ['The line is stamped with the device clock. Should the sheet let you choose another day?', 'Anything beyond text: a photo, a link from the clipboard, a voice button?'] },
  { id: 'daily', group: 'Getting around', label: 'Daily note',
    what: 'Today\'s note with the capture lines above the open body, a day pager and a month calendar. Days with a note carry a dot. Today\'s file is created on first write, never on a read-only visit.',
    ask: ['When does a day end for you? Writing at 1 am is still "yesterday" for many people (review item G9).', 'Does a new daily note start blank, or from a template?'] },
  { id: 'search', group: 'Getting around', label: 'Search',
    what: 'Full-text search with live results, folder and tag chips and highlighted snippets. Type to filter. The footer says it searched this device, because search has to work offline (review item G1).',
    ask: ['Operators such as tag:work or path:Projects/ : useful or noise?'] },
  { id: 'switcher', group: 'Getting around', label: 'Quick switcher',
    what: 'Press Cmd+K or Ctrl+K anywhere. One box for jumping to a note by name and for running commands. Arrow keys move, Enter runs. It is the fastest way around a 2,110 note vault and is not in the plan yet (review item G2).',
    ask: ['Keep commands in the same box as notes, or notes only?'] },
  { id: 'graph', group: 'Getting around', label: 'Graph',
    what: 'A real deterministic force layout of the 28 synthetic notes, tuned to the S7 numbers: same-folder links pull tighter than cross-folder links. Hover to highlight neighbours, click for a card, filter by folder, switch to the list fallback.',
    ask: ['Folder colours are warm and cool and also differ in shape of legend. Is this the right amount of colour for a dark, quiet app?', 'Labels always on for hubs, or only on hover?'] },
  { id: 'conflict', group: 'Trust', label: 'Conflict',
    what: 'Two devices edited the same note while one was offline. Base, yours and theirs sit side by side. Pick a side, or open Merge: clean changes apply together and only the true clash needs a choice. Nothing is saved until you press the button.',
    ask: ['Should a conflict with no real clash offer one tap Merge directly from the banner (review item G7)?', 'Is "Keep theirs" confirm wording clear that your version stays in history?'] },
  { id: 'trash', group: 'Trust', label: 'Trash',
    what: 'Deleted notes are tombstones, so this list is also the undo. Restore is the only action. There is no Delete forever because nothing may lose a word.',
    ask: ['Is a permanent delete ever wanted? (It would break the never lose a word rule, so it needs a decision.)'] },
  { id: 'prefs', group: 'Trust', label: 'Sync and settings',
    what: 'Sync status, this device, storage, daily note rules, data export and the build stamp. Change the sync state in the toolbar above to see the status card react. Flags show which rows are new ideas.',
    ask: ['Which of these settings do you really want? Fewer is better.', 'Export as a zip from the device replica is the escape hatch if the server is down.'] },
  { id: 'firstsync', group: 'Trust', label: 'First sync',
    what: 'A fresh device pulls the whole vault. You can start writing before it finishes. Notes arrive first; attachments load as you open them, because the old vault is 2.6 GB.',
    ask: ['Is "write while it loads" the right promise, or should the first run block until notes are in?'] },
];
