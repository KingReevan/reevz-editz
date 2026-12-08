import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/Icon.svelte';

/** Props every feature's main component receives from the app shell. */
export interface FeatureProps {
  /** True while this feature is the one on screen. Features stay mounted when hidden. */
  active: boolean;
}

/**
 * Keys and what they do, such as `[['Ctrl', 'B'], 'Split at the playhead']`. Keys after Ctrl, Alt
 * or Shift are pressed together; other lists, such as `['I', 'O']`, are a key each.
 */
export type Shortcut = [keys: string[], action: string];

/** An editor feature, as listed in the sidebar. */
export interface Feature {
  /** Stable id, such as 'song-over-video'. */
  id: string;
  title: string;
  /** One line, shown as the sidebar item's tooltip. */
  summary: string;
  icon: IconName;
  component: Component<FeatureProps>;
  /** Its keyboard shortcuts, listed in Settings, with a tip on using the mouse. */
  shortcuts?: { tip?: string; keys: Shortcut[] };
}
