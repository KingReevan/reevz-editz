<script lang="ts">
  // Settings: everything about the app itself, one section at a time, chosen from the menu at the
  // left. The sections are listed in sections.ts.
  import Icon from '$lib/ui/Icon.svelte';
  import { onOpenSettings } from './open';
  import { sections } from './sections';

  let openId = $state(sections[0].id);
  const open = $derived(sections.find((x) => x.id === openId) ?? sections[0]);
  $effect(() => onOpenSettings((id) => (openId = id)));
</script>

<div class="settings">
  <header class="head">
    <h1>Settings</h1>
    <p>Everything about how Reevz Editz works.</p>
  </header>

  <nav class="menu" aria-label="Settings">
    {#each sections as section (section.id)}
      <button
        class="menu-item"
        class:active={section.id === openId}
        aria-current={section.id === openId ? 'page' : undefined}
        onclick={() => (openId = section.id)}
      >
        <Icon name={section.icon} size={17} />
        <span>{section.title}</span>
      </button>
    {/each}
  </nav>

  <section class="page" aria-labelledby="settings-title">
    <header class="page-head">
      <h2 id="settings-title">{open.title}</h2>
      <p>{open.summary}</p>
    </header>
    <open.component />
  </section>
</div>

<style>
  .settings {
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-areas:
      'head head'
      'menu page';
    gap: 18px 24px;
    height: 100%;
    padding: 20px 24px 18px;
  }

  .head {
    grid-area: head;
  }
  h1 {
    font-size: 24px;
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.15;
  }
  .head p {
    margin-top: 3px;
    color: var(--muted);
    font-size: 14px;
  }

  .menu {
    grid-area: menu;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition:
      background 0.12s,
      color 0.12s;
  }
  .menu-item:hover {
    background: var(--surface);
    color: var(--ink);
  }
  .menu-item.active {
    background: var(--accent-soft);
    color: var(--ink);
    font-weight: 600;
  }
  .menu-item.active :global(.icon) {
    color: var(--accent);
  }

  .page {
    grid-area: page;
    min-height: 0;
    overflow-y: auto;
    margin-right: -8px;
    padding-right: 8px;
  }
  .page-head {
    margin-bottom: 16px;
  }
  h2 {
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .page-head p {
    margin-top: 3px;
    color: var(--muted);
    font-size: 13.5px;
  }
</style>
