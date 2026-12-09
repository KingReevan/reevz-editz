import type { Feature } from '../types';
import CounterOverlay from './CounterOverlay.svelte';

const feature: Feature = {
  id: 'counter-overlay',
  title: 'Counter overlay',
  summary: 'Show a running count on a video: juggles, reps, goals, anything',
  icon: 'counter',
  component: CounterOverlay,
  // Handled in CounterOverlay.svelte: change both together.
  shortcuts: {
    tip:
      'Drag the counter on the video to move it, or pick a place under Counter. Counts are kept for each video, so you ' +
      'can close the app and carry on later.',
    keys: [
      [['Space'], 'Count one on the frame on screen'],
      [['K'], 'Play or pause'],
      [['←', '→'], 'One frame (with Shift: one second)'],
      [['↑', '↓'], 'Previous or next count'],
      [['Backspace'], 'Take back the last count at or before this frame (also Delete)'],
      [['Home', 'End'], 'Start or end of the video'],
      [['Ctrl', 'Z'], 'Undo (Ctrl+Shift+Z: redo)'],
    ],
  },
};

export default feature;
