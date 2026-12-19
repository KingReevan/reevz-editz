<script lang="ts">
  // One project in the grid: a picture of its edit, its name, when it was last edited, how long
  // it is. Clicking opens it; the ⋯ menu renames, copies or deletes it (F2 and Delete do too).
  import { clock } from '$lib/core/format';
  import type { ProjectSummary } from '$lib/projects/api';
  import { projects } from '$lib/projects/projects.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { editedWhen } from './when';

  let {
    project: p,
    now,
    isOpen,
    onopen,
    ondelete,
    onproblem,
  }: {
    project: ProjectSummary;
    now: number;
    /** It's the project open in the editor. */
    isOpen: boolean;
    onopen: () => void;
    ondelete: () => void;
    onproblem: (text: string) => void;
  } = $props();

  let picture = $state<string | null>(null);
  let menu = $state(false);
  let renaming = $state(false);
  let menuButton = $state<HTMLButtonElement>();

  // The picture, read once each time it changes.
  $effect(() => {
    let live = true;
    void projects.thumbnail(p).then((url) => live && (picture = url));
    return () => {
      live = false;
    };
  });

  const size = $derived(p.width && p.height ? `${p.width}×${p.height}` : '');
  const tall = $derived(p.height > p.width);

  function startRename() {
    menu = false;
    renaming = true;
  }

  async function finishRename(input: HTMLInputElement, keep: boolean) {
    if (!renaming) return;
    renaming = false;
    const next = input.value.trim();
    if (!keep || !next || next === p.name) return;
    const problem = await projects.rename(p.id, next);
    if (problem) onproblem(problem);
  }

  async function duplicate() {
    menu = false;
    const problem = await projects.duplicate(p.id);
    if (problem) onproblem(problem);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'F2') {
      e.preventDefault();
      startRename();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      ondelete();
    }
  }

  /** Closes the menu on a click elsewhere, or Escape. */
  function closeOutside(node: HTMLElement) {
    const click = (e: PointerEvent) => {
      if (!node.contains(e.target as Node) && !menuButton?.contains(e.target as Node)) menu = false;
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      menu = false;
      menuButton?.focus();
    };
    window.addEventListener('pointerdown', click, true);
    window.addEventListener('keydown', key);
    node.querySelector('button')?.focus();
    return {
      destroy() {
        window.removeEventListener('pointerdown', click, true);
        window.removeEventListener('keydown', key);
      },
    };
  }

  function focusAll(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
</script>

<article class="card" class:open={isOpen} class:menu-open={menu}>
  <button class="cover" onclick={onopen} {onkeydown} aria-label="Open {p.name}" title="Open {p.name}">
    <span class="picture" class:empty={!picture}>
      {#if picture}
        <img src={picture} alt="" class:tall draggable="false" />
      {:else}
        <Icon name="film" size={26} />
        <span class="empty-text">{p.clips ? 'No picture yet' : 'Empty project'}</span>
      {/if}
      {#if p.duration > 0}<span class="length num">{clock(p.duration)}</span>{/if}
      {#if isOpen}<span class="badge">Open</span>{/if}
    </span>
  </button>

  <div class="text">
    {#if renaming}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="rename"
        value={p.name}
        maxlength="120"
        aria-label="New name for {p.name}"
        use:focusAll
        onblur={(e) => finishRename(e.currentTarget, true)}
        onkeydown={(e) => {
          if (e.key === 'Enter') finishRename(e.currentTarget, true);
          if (e.key === 'Escape') finishRename(e.currentTarget, false);
        }}
      />
    {:else}
      <h3 title={p.name}>{p.name}</h3>
    {/if}
    <p class="meta">
      <span title={new Date(p.updatedAt).toLocaleString()}>{editedWhen(p.updatedAt, now)}</span>
      {#if size}<span class="dot">·</span><span class="num">{size}</span>{/if}
    </p>
  </div>

  <button
    class="more"
    bind:this={menuButton}
    onclick={() => (menu = !menu)}
    aria-label="More for {p.name}"
    aria-haspopup="menu"
    aria-expanded={menu}
    title="Rename, copy or delete"
  >
    <Icon name="more" size={18} />
  </button>
  {#if menu}
    <div class="menu" role="menu" use:closeOutside>
      <button role="menuitem" onclick={startRename}><Icon name="pencil" size={15} /> Rename <kbd>F2</kbd></button>
      <button role="menuitem" onclick={duplicate}><Icon name="copy" size={15} /> Make a copy</button>
      <button
        role="menuitem"
        class="danger"
        onclick={() => {
          menu = false;
          ondelete();
        }}><Icon name="trash" size={15} /> Delete… <kbd>Del</kbd></button
      >
    </div>
  {/if}
</article>

<style>
  .card {
    position: relative;
    display: grid;
    gap: 10px;
    min-width: 0;
  }
  .cover {
    display: block;
    padding: 0;
    border: 0;
    border-radius: 12px;
    background: none;
    cursor: pointer;
  }
  .cover:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .picture {
    position: relative;
    display: grid;
    place-items: center;
    aspect-ratio: 16 / 9;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--stage);
    transition:
      border-color 0.15s,
      box-shadow 0.15s,
      transform 0.15s;
  }
  .card:hover .picture,
  .cover:focus-visible .picture {
    border-color: var(--accent-line);
    box-shadow: 0 10px 28px rgb(0 0 0 / 0.35);
    transform: translateY(-2px);
  }
  .open .picture {
    border-color: var(--accent);
  }
  .picture img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  /* A tall edit (a short) shows whole, between dark bars, as it will play. */
  .picture img.tall {
    object-fit: contain;
  }
  .picture.empty {
    align-content: center;
    gap: 6px;
    color: var(--faint);
    background:
      radial-gradient(circle at 50% 40%, rgb(156 135 255 / 0.1), transparent 60%),
      var(--panel);
  }
  .empty-text {
    font-size: 12.5px;
  }
  .length {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 2px 7px;
    border-radius: 6px;
    background: rgb(5 5 7 / 0.78);
    color: #f1effa;
    font-size: 12px;
    font-weight: 600;
  }
  .badge {
    position: absolute;
    left: 8px;
    top: 8px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 11.5px;
    font-weight: 700;
  }

  .text {
    display: grid;
    gap: 2px;
    min-width: 0;
    padding: 0 34px 0 2px;
  }
  h3,
  .rename {
    overflow: hidden;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.3;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rename {
    margin: -3px -6px;
    padding: 2px 6px;
    border: 1px solid var(--accent-line);
    border-radius: 7px;
    background: var(--panel);
    color: var(--ink);
    font-family: var(--font);
    outline: none;
  }
  .meta {
    display: flex;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    color: var(--faint);
    font-size: 12.5px;
    white-space: nowrap;
  }

  .more {
    position: absolute;
    right: -4px;
    bottom: 10px;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--faint);
    cursor: pointer;
  }
  .more:hover,
  .more[aria-expanded='true'] {
    background: var(--surface);
    color: var(--ink);
  }
  .more:focus-visible {
    outline: 2px solid var(--accent);
  }

  .menu {
    position: absolute;
    z-index: 5;
    right: -4px;
    top: calc(100% - 6px);
    display: grid;
    min-width: 180px;
    padding: 5px;
    border: 1px solid var(--line-strong);
    border-radius: 11px;
    background: var(--panel);
    box-shadow: 0 14px 36px rgb(0 0 0 / 0.45);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--ink);
    font: 500 13.5px/1 var(--font);
    text-align: left;
    cursor: pointer;
  }
  .menu button:hover,
  .menu button:focus-visible {
    background: var(--surface-hover);
    outline: none;
  }
  .menu .danger {
    color: var(--danger);
  }
  .menu kbd {
    margin-left: auto;
    color: var(--faint);
    font: 500 11.5px/1 var(--font);
  }
</style>
