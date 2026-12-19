<script lang="ts">
  // The projects grid: what the app opens on. Every project, the most recently edited first
  // (top left), as a picture of its edit. A new project opens straight in the editor; files
  // dropped here start one with them in it. Everything is kept on this computer
  // (src/lib/projects).
  import { errorMessage } from '$lib/core/errors';
  import { onFileDrop } from '$lib/core/files';
  import type { ProjectSummary } from '$lib/projects/api';
  import { projects } from '$lib/projects/projects.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProjectCard from './ProjectCard.svelte';

  let { active }: { active: boolean } = $props();

  let query = $state('');
  let problem = $state<string | null>(null);
  let busy = $state(false);
  let dropping = $state(false);
  /** The project asked to be deleted, waiting for a yes. */
  let deleting = $state<ProjectSummary | null>(null);
  let dialog = $state<HTMLDialogElement>();
  /** For "Edited 5 min ago": moves on while the page shows. */
  let now = $state(Date.now());

  void projects.refresh();

  $effect(() => {
    if (!active) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  // Files dropped here start a new project with them in it.
  $effect(() => {
    if (!active) return;
    return onFileDrop({
      hover: (on) => (dropping = on),
      drop: (paths) => {
        dropping = false;
        void run(() => projects.create(paths));
      },
    });
  });

  const shown = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return q ? projects.list.filter((p) => p.name.toLowerCase().includes(q)) : projects.list;
  });

  /** Runs an action that may report a problem, one at a time. */
  async function run(action: () => Promise<string | null>) {
    if (busy) return;
    busy = true;
    problem = null;
    try {
      problem = await action();
    } catch (e) {
      problem = errorMessage(e);
    } finally {
      busy = false;
    }
  }

  function askDelete(p: ProjectSummary) {
    deleting = p;
    queueMicrotask(() => dialog?.showModal());
  }

  async function confirmDelete() {
    const p = deleting;
    dialog?.close();
    if (p) await run(() => projects.remove(p.id));
  }

  function onkeydown(e: KeyboardEvent) {
    if (!active || deleting) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      void run(() => projects.create());
    }
  }
</script>

<svelte:window {onkeydown} />

<div class="projects">
  <header class="head">
    <div>
      <h1>Projects</h1>
      <p>Everything you edit is saved on this computer as you work. Pick up any project where you left off.</p>
    </div>
    <div class="actions">
      {#if projects.list.length > 1}
        <label class="search">
          <Icon name="search" size={15} />
          <input type="search" placeholder="Find a project" bind:value={query} aria-label="Find a project by name" />
        </label>
      {/if}
      {#if projects.list.length}
        <button class="btn btn-primary" onclick={() => run(() => projects.create())} disabled={busy} title="Start a new project (Ctrl+N)">
          <Icon name="plus" size={16} /> New project
        </button>
      {/if}
    </div>
  </header>

  {#if problem}
    <div class="note error problem" role="alert">
      <Icon name="alert" size={16} />
      <span>{problem}</span>
      <button class="btn btn-ghost btn-sm" onclick={() => (problem = null)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
    </div>
  {/if}

  {#if !projects.loaded}
    <p class="quiet">Loading your projects…</p>
  {:else if projects.error}
    <div class="note error" role="alert">
      <Icon name="alert" size={16} />
      <span>{projects.error}</span>
      <button class="btn btn-sm" onclick={() => projects.refresh()}>Try again</button>
    </div>
  {:else if !projects.list.length}
    <div class="welcome">
      <span class="welcome-icon"><Icon name="film" size={30} /></span>
      <h2>Start your first project</h2>
      <p>
        A project keeps your edit, where you left off and your chat with the assistant. Your video files stay where they are; nothing is
        copied.
      </p>
      <button class="btn btn-primary btn-lg" onclick={() => run(() => projects.create())} disabled={busy}>
        <Icon name="plus" size={18} /> New project
      </button>
      <span class="hint">Or drop videos, pictures and songs here to start one with them.</span>
    </div>
  {:else}
    <div class="count">
      <span>{projects.list.length} {projects.list.length === 1 ? 'project' : 'projects'}</span>
      <span class="sep">·</span>
      <span>Last edited first</span>
    </div>
    {#if shown.length}
      <div class="grid">
        {#each shown as p (p.id)}
          <ProjectCard
            project={p}
            {now}
            isOpen={projects.open?.id === p.id}
            onopen={() => run(() => projects.openById(p.id))}
            ondelete={() => askDelete(p)}
            onproblem={(text) => (problem = text)}
          />
        {/each}
      </div>
    {:else}
      <p class="quiet">No project's name has "{query.trim()}" in it.</p>
    {/if}
  {/if}

  {#if dropping}
    <div class="drop">
      <div class="drop-box">
        <Icon name="upload" size={30} />
        <strong>Drop to start a new project</strong>
        <span>The files go into it, one after another on the timeline.</span>
      </div>
    </div>
  {/if}
</div>

<dialog bind:this={dialog} onclose={() => (deleting = null)} aria-labelledby="delete-title">
  {#if deleting}
    <h2 id="delete-title">Delete "{deleting.name}"?</h2>
    <p>Its edit and its chat with the assistant are deleted for good. Your video, picture and sound files aren't touched.</p>
    <div class="dialog-actions">
      <button class="btn" onclick={() => dialog?.close()}>Cancel</button>
      <button class="btn danger" onclick={confirmDelete}><Icon name="trash" size={15} /> Delete project</button>
    </div>
  {/if}
</dialog>

<style>
  .projects {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 18px;
    height: 100%;
    overflow-y: auto;
    padding: 20px 24px 28px;
  }
  .head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 20px;
    flex-wrap: wrap;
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
  .actions {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 10px;
    border: 1px solid var(--line-strong);
    border-radius: 9px;
    background: var(--panel);
    color: var(--faint);
  }
  .search:focus-within {
    border-color: var(--accent-line);
  }
  .search input {
    width: 180px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: 500 13px/1 var(--font);
    outline: none;
  }
  .problem {
    align-items: center;
  }
  .problem span {
    flex: 1;
  }
  .quiet {
    color: var(--muted);
    font-size: 14px;
  }
  .count {
    display: flex;
    gap: 7px;
    margin-bottom: -6px;
    color: var(--faint);
    font-size: 12.5px;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(232px, 1fr));
    gap: 26px 20px;
  }

  .welcome {
    display: grid;
    justify-items: center;
    gap: 12px;
    margin: auto;
    padding: 40px 20px 80px;
    text-align: center;
  }
  .welcome-icon {
    display: grid;
    place-items: center;
    width: 68px;
    height: 68px;
    margin-bottom: 4px;
    border-radius: 20px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .welcome h2 {
    font-size: 22px;
    font-weight: 800;
    letter-spacing: -0.01em;
  }
  .welcome p {
    max-width: 46ch;
    color: var(--muted);
    font-size: 14.5px;
    line-height: 1.5;
  }
  .welcome .btn {
    margin-top: 8px;
  }
  .hint {
    color: var(--faint);
    font-size: 13px;
  }

  .drop {
    position: absolute;
    inset: 10px;
    z-index: 10;
    display: grid;
    place-items: center;
    border: 2px dashed var(--accent);
    border-radius: 18px;
    background: rgb(13 12 18 / 0.78);
    backdrop-filter: blur(3px);
    pointer-events: none;
  }
  .drop-box {
    display: grid;
    justify-items: center;
    gap: 6px;
    color: #f1effa;
    text-align: center;
  }
  .drop-box :global(.icon) {
    margin-bottom: 4px;
    color: var(--accent);
  }
  .drop-box strong {
    font-size: 20px;
  }
  .drop-box span {
    color: #b3afc7;
    font-size: 14px;
  }

  dialog {
    width: min(440px, calc(100vw - 40px));
    margin: auto;
    padding: 22px 22px 18px;
    border: 1px solid var(--line-strong);
    border-radius: 16px;
    background: var(--panel);
    color: var(--ink);
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.5);
  }
  dialog::backdrop {
    background: rgb(5 5 7 / 0.6);
    backdrop-filter: blur(2px);
  }
  dialog h2 {
    font-size: 18px;
    font-weight: 800;
    overflow-wrap: anywhere;
  }
  dialog p {
    margin-top: 8px;
    color: var(--muted);
    font-size: 14px;
    line-height: 1.5;
  }
  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }
  .danger {
    border-color: transparent;
    background: var(--danger);
    color: #1a0b0a;
  }
  .danger:hover:not(:disabled) {
    border-color: transparent;
    background: var(--danger);
    filter: brightness(1.08);
  }
</style>
