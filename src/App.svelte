<script lang="ts">
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { features } from '$features/registry';
  import { engine, refreshEngine } from '$lib/core/engine.svelte';
  import { projects } from '$lib/projects/projects.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProjectsPage from './projects/ProjectsPage.svelte';
  import Settings from './settings/Settings.svelte';
  import { onOpenSettings } from './settings/open';

  /** What shows: PROJECTS (the grid, where the app opens), a tool's id, or SETTINGS. */
  const PROJECTS = 'projects';
  const SETTINGS = 'settings';
  /** The tool that edits the open project; the sidebar lists it under Projects, as that project. */
  const EDITOR = 'edit-video';
  const tools = features.filter((f) => f.id !== EDITOR);
  const editor = features.find((f) => f.id === EDITOR);
  let activeId = $state(PROJECTS);
  refreshEngine();
  $effect(() => onOpenSettings(() => (activeId = SETTINGS)));
  projects.show = (screen) => (activeId = screen === 'home' ? PROJECTS : EDITOR);
  const openName = $derived(projects.open ? (projects.summary(projects.open.id)?.name ?? projects.open.name) : '');

  // Closing the window saves the open project first (a few seconds at most).
  $effect(() => {
    const done = getCurrentWindow().onCloseRequested(async () => {
      await Promise.race([projects.flush(), new Promise((wait) => setTimeout(wait, 4000))]);
    });
    return () => void done.then((stop) => stop());
  });

  // The sidebar can fold down to its icons; it stays the way it was left.
  const SIDEBAR_KEY = 'reevz.sidebar';
  let collapsed = $state(savedSidebar() === 'collapsed');

  function savedSidebar() {
    try {
      return localStorage.getItem(SIDEBAR_KEY);
    } catch {
      return null;
    }
  }

  function toggleSidebar() {
    collapsed = !collapsed;
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'open');
    } catch {
      // Storage blocked: it just opens unfolded next time.
    }
  }

  /** A sidebar item's tooltip: with its name too while only its icon shows. */
  const tip = (name: string, about: string) => (collapsed ? `${name}: ${about}` : about);

  /** "ffmpeg version 8.1.1-full_build-www.gyan.dev Copyright…" → "FFmpeg 8.1.1" */
  const ffmpegLabel = $derived.by(() => {
    const v = engine.status?.ffmpegVersion?.match(/version\s+n?([\d.]+)/i)?.[1];
    return v ? `FFmpeg ${v}` : 'FFmpeg ready';
  });
  const engineText = $derived(!engine.status ? 'Starting…' : engine.status.ready ? ffmpegLabel : 'FFmpeg not found');
</script>

<div class="shell" class:collapsed>
  <aside class="sidebar">
    <div class="brand">
      <img src="/logo.svg" alt="" width="34" height="34" />
      <div>
        <strong>Reevz Editz</strong>
        <span>Video editor</span>
      </div>
      <button
        class="fold"
        onclick={toggleSidebar}
        title={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
        aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
        aria-expanded={!collapsed}
      >
        <Icon name={collapsed ? 'sidebarOpen' : 'sidebarClose'} size={17} />
      </button>
    </div>

    <nav aria-label="Projects">
      <button
        class="nav-item"
        class:active={activeId === PROJECTS}
        aria-current={activeId === PROJECTS ? 'page' : undefined}
        title={tip('Projects', 'All your projects, the last edited first')}
        onclick={() => (activeId = PROJECTS)}
      >
        <Icon name="grid" size={18} />
        <span>Projects</span>
      </button>
      {#if projects.open && editor}
        <button
          class="nav-item sub"
          class:active={activeId === EDITOR}
          aria-current={activeId === EDITOR ? 'page' : undefined}
          title={tip(openName, `${editor.title}: the open project`)}
          onclick={() => (activeId = EDITOR)}
        >
          <Icon name={editor.icon} size={16} />
          <span>{openName}</span>
        </button>
      {/if}
    </nav>

    <nav aria-label="Tools">
      <p class="nav-label">Quick tools</p>
      {#each tools as f (f.id)}
        <button
          class="nav-item"
          class:active={f.id === activeId}
          aria-current={f.id === activeId ? 'page' : undefined}
          title={tip(f.title, f.summary)}
          onclick={() => (activeId = f.id)}
        >
          <Icon name={f.icon} size={18} />
          <span>{f.title}</span>
        </button>
      {/each}
    </nav>

    <div class="foot">
      <div class="engine" class:bad={engine.status && !engine.status.ready} title={collapsed ? engineText : undefined}>
        {#if !engine.status}
          <span class="dot"></span> <span>Starting…</span>
        {:else if engine.status.ready}
          <span class="dot"></span>
          <span title={engine.status.ffmpegVersion ?? ''}>{engineText}</span>
        {:else}
          <span class="dot"></span>
          <span title={engine.status.message ?? ''}>{engineText}</span>
        {/if}
      </div>

      <button
        class="nav-item"
        class:active={activeId === SETTINGS}
        aria-current={activeId === SETTINGS ? 'page' : undefined}
        title={tip('Settings', 'Shortcuts, and every other setting')}
        onclick={() => (activeId = SETTINGS)}
      >
        <Icon name="settings" size={18} />
        <span>Settings</span>
      </button>
    </div>
  </aside>

  <main class="content">
    {#if engine.status && !engine.status.ready}
      <div class="engine-banner note error" role="alert">
        <Icon name="alert" size={16} />
        <span>{engine.status.message}</span>
        <button class="btn btn-sm" onclick={refreshEngine}>Check again</button>
      </div>
    {/if}
    <div class="feature" hidden={activeId !== PROJECTS}>
      <ProjectsPage active={activeId === PROJECTS} />
    </div>
    {#each features as f (f.id)}
      <div class="feature" hidden={f.id !== activeId}>
        <f.component active={f.id === activeId} />
      </div>
    {/each}
    <div class="feature" hidden={activeId !== SETTINGS}>
      <Settings />
    </div>
  </main>
</div>

<style>
  .shell {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    height: 100%;
    transition: grid-template-columns 0.18s ease;
  }
  .shell.collapsed {
    grid-template-columns: 68px minmax(0, 1fr);
  }
  @media (prefers-reduced-motion: reduce) {
    .shell {
      transition: none;
    }
  }

  .sidebar {
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding: 18px 12px 14px;
    background: var(--sidebar);
    border-right: 1px solid var(--line);
    overflow: hidden;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 2px 8px;
    white-space: nowrap;
  }
  .fold {
    flex: none;
    margin-left: auto;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--faint);
    cursor: pointer;
    transition:
      background 0.12s,
      color 0.12s;
  }
  .fold:hover {
    background: var(--surface);
    color: var(--ink);
  }
  .brand img {
    border-radius: 9px;
    box-shadow: 0 4px 14px rgb(124 99 245 / 0.35);
  }
  .brand div {
    display: grid;
    line-height: 1.15;
  }
  .brand strong {
    font-size: 16.5px;
    font-weight: 800;
    letter-spacing: -0.01em;
  }
  .brand span {
    font-size: 12px;
    color: var(--faint);
  }

  nav {
    display: grid;
    gap: 3px;
  }
  .nav-label {
    padding: 0 10px 6px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .nav-item {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    white-space: nowrap;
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
  .nav-item:hover {
    background: var(--surface);
    color: var(--ink);
  }
  .nav-item.active {
    background: var(--accent-soft);
    color: var(--ink);
    font-weight: 600;
  }
  .nav-item.active :global(.icon) {
    color: var(--accent);
  }
  .nav-item span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The open project, under Projects. */
  .nav-item.sub {
    padding-left: 22px;
    font-size: 13.5px;
  }
  nav .nav-item + .nav-item.sub {
    margin-top: 2px;
  }
  nav .nav-item + .nav-item.sub::before {
    left: 15px;
    right: auto;
    top: 2px;
    bottom: 2px;
    width: 1px;
    height: auto;
  }
  /* A thin line between each tool and the next, in the middle of the space between them. */
  nav .nav-item + .nav-item {
    margin-top: 6px;
  }
  nav .nav-item + .nav-item::before {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    top: -5px;
    height: 1px;
    background: var(--line);
    pointer-events: none;
  }

  /* Folded: icons only; each one's name shows when the pointer rests on it. */
  .collapsed .brand {
    flex-direction: column;
    gap: 14px;
    padding: 2px 0;
  }
  .collapsed .brand div,
  .collapsed .nav-label,
  .collapsed .nav-item span,
  .collapsed .engine span:not(.dot) {
    display: none;
  }
  .collapsed .fold {
    margin-left: 0;
  }
  .collapsed .nav-item {
    justify-content: center;
    padding: 9px 0;
  }
  .collapsed nav .nav-item + .nav-item.sub::before {
    display: none;
  }
  .collapsed nav .nav-item + .nav-item::before {
    left: 8px;
    right: 8px;
  }
  .collapsed .engine {
    justify-content: center;
    padding: 4px 0;
  }

  .foot {
    display: grid;
    gap: 4px;
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }
  .engine {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    font-size: 12px;
    color: var(--faint);
  }
  .engine span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
    box-shadow: 0 0 0 3px var(--ok-soft);
  }
  .engine.bad .dot {
    background: var(--danger);
    box-shadow: 0 0 0 3px var(--danger-soft);
  }

  .content {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100%;
    overflow: hidden;
  }
  .engine-banner {
    align-items: center;
    margin: 14px 24px 0;
  }
  .engine-banner span {
    flex: 1;
  }
  .feature {
    flex: 1;
    min-height: 0;
  }
</style>
