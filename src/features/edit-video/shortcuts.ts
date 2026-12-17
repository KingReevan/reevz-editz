// The keyboard shortcuts, as in DaVinci Resolve where there is one, listed in Settings. The keys
// themselves are handled in EditVideo.svelte: change both together.
import type { Feature } from '../types';

export const shortcuts: Feature['shortcuts'] = {
  tip:
    "Click the ruler to move the playhead. A video's picture and sound are separate clips: drag across empty space " +
    'to select both (or several), then move, trim or delete them together. Drag a clip to move it, along or up and ' +
    'down tracks (above the top one makes a new track); hold Ctrl while dragging to re-order. Higher video tracks ' +
    "show over lower ones. On the left of each track, the padlock locks it so its clips can't be changed, and the " +
    'eye or speaker hides or mutes it.',
  keys: [
    [['Space'], 'Play or pause'],
    [['←', '→'], 'One frame (with Shift: one second)'],
    [['↑', '↓'], 'Previous or next cut'],
    [['Home', 'End'], 'Jump to the start or the end'],
    [['K', 'L'], 'Stop, or play'],
    [['F'], 'Full screen (Esc to leave)'],
    [['Ctrl', 'B'], 'Split at the playhead'],
    [['A'], 'Selection: click, drag or trim clips'],
    [['T'], 'Trim: edges move what follows too'],
    [['B'], 'Blade: click a clip to cut it (Shift: every track)'],
    [['I', 'O'], 'Mark In and Out'],
    [['Backspace'], 'Delete, leaving a gap'],
    [['Delete'], 'Ripple delete: close the gap'],
    [['Alt', '←'], 'Swap a clip with its neighbour (Alt+→)'],
    [[',', '.'], 'Move a clip one frame'],
    [['Ctrl', 'A'], 'Select every clip'],
    [['Ctrl', 'Click'], 'Add a clip to the selection, or take it out'],
    [['Double-click'], 'Text in the viewer: type on it (Esc or Ctrl+Enter to finish)'],
    [['Ctrl', 'Z'], 'Undo (Ctrl+Shift+Z: redo)'],
    [['Ctrl', '+'], 'Zoom in (Ctrl+−: out, Shift+Z: fit)'],
    [['Shift', 'Wheel'], 'Scroll up and down the tracks'],
    [['N'], 'Snapping on or off'],
  ],
};
