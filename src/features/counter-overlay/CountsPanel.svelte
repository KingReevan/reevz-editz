<script lang="ts">
  // Every count, in order: go to one, or delete it. Undo, redo and clear.
  import { timecode } from '$lib/core/format';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import type { CounterOverlayState } from './state.svelte';

  let { s, ongo }: { s: CounterOverlayState; ongo: (t: number) => void } = $props();

  let list = $state<HTMLOListElement>();

  // Keeps the count on screen in view in the list, without moving anything else.
  $effect(() => {
    const i = s.currentMark;
    const row = list?.children[i] as HTMLElement | undefined;
    if (!list || !row) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top + row.offsetHeight - list.clientHeight;
  });
</script>

<Card title="Counts" icon="hash" disabled={!s.video}>
  {#snippet aside()}
    <div class="tools">
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => s.undo()} disabled={!s.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
        <Icon name="undo" size={15} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => s.redo()} disabled={!s.canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
        <Icon name="redo" size={15} />
      </button>
      <button class="btn btn-ghost btn-sm" onclick={() => s.clear()} disabled={!s.marks.length} title="Delete every count (Ctrl+Z brings them back)">
        Clear all
      </button>
    </div>
  {/snippet}

  {#if s.marks.length}
    <p class="sum">
      <span class="num">{s.marks.length}</span>
      {s.marks.length === 1 ? 'count' : 'counts'}: {s.look.startAt} to {s.last}
    </p>
    <ol class="list" bind:this={list}>
      {#each s.marks as t, i (t)}
        <li class:current={i === s.currentMark}>
          <button class="go" onclick={() => ongo(t)} title="Go to this count">
            <span class="n num">{s.look.startAt + i + 1}</span>
            <span class="t num">{timecode(Math.round(t * s.fps), s.fps, true)}</span>
          </button>
          <button class="del" onclick={() => s.removeMark(i)} aria-label="Delete count {s.look.startAt + i + 1}" title="Delete this count">
            <Icon name="x" size={13} />
          </button>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="empty">
      Play the video and press <kbd>Space</kbd> each time it happens. Slow it down for fast moves, or step a frame at a time
      with <kbd>←</kbd> <kbd>→</kbd>.
    </p>
  {/if}
</Card>

<style>
  .tools {
    display: flex;
    gap: 2px;
    margin: -4px -6px;
  }
  .icon-btn {
    width: 30px;
    padding: 0;
  }
  .sum {
    margin-bottom: 8px;
    font-size: 13px;
    color: var(--muted);
  }
  .sum .num {
    color: var(--ink);
    font-weight: 700;
  }
  .list {
    display: grid;
    gap: 2px;
    max-height: 236px;
    margin: 0 -6px;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    border-radius: 8px;
  }
  li:hover {
    background: var(--surface-hover);
  }
  li.current {
    background: var(--accent-soft);
  }
  .go {
    all: unset;
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
    padding: 5px 8px;
    cursor: pointer;
  }
  .go:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 8px;
  }
  .n {
    min-width: 40px;
    font-weight: 700;
    font-size: 14px;
  }
  li.current .n {
    color: var(--accent);
  }
  .t {
    font-size: 13px;
    color: var(--muted);
  }
  .del {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    margin-right: 4px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--faint);
    cursor: pointer;
    opacity: 0;
  }
  li:hover .del,
  .del:focus-visible {
    opacity: 1;
  }
  .del:hover {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .empty {
    font-size: 13.5px;
    color: var(--muted);
  }
  kbd {
    padding: 0 5px;
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 5px;
    background: var(--surface);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
  }
</style>
