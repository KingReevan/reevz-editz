// Every section of Settings, in menu order.
//
// To add one: write its component in this folder and list it here.
import type { Component } from 'svelte';
import type { IconName } from '$lib/ui/Icon.svelte';
import Assistant from './Assistant.svelte';
import Shortcuts from './Shortcuts.svelte';

export interface SettingsSection {
  /** Stable id, such as 'shortcuts'. */
  id: string;
  title: string;
  /** One line, shown under its title. */
  summary: string;
  icon: IconName;
  component: Component;
}

export const sections: SettingsSection[] = [
  {
    id: 'shortcuts',
    title: 'Shortcuts',
    summary: 'The keys for each tool. Edit video uses the ones DaVinci Resolve does, where it has one.',
    icon: 'keyboard',
    component: Shortcuts,
  },
  {
    id: 'assistant',
    title: 'AI assistant',
    summary: 'Edit by asking: how the assistant connects to Claude, how it works, the speech model it hears with, and what it remembers.',
    icon: 'sparkles',
    component: Assistant,
  },
];
