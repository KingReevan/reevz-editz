import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/Icon.svelte';

/** Props every feature's main component receives from the app shell. */
export interface FeatureProps {
  /** True while this feature is the one on screen. Features stay mounted when hidden. */
  active: boolean;
}

/** An editor feature, as listed in the sidebar. */
export interface Feature {
  /** Stable id, such as 'song-over-video'. */
  id: string;
  title: string;
  /** One line, shown as the sidebar item's tooltip. */
  summary: string;
  icon: IconName;
  component: Component<FeatureProps>;
}
