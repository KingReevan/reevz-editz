<script lang="ts">
  import Icon, { type IconName } from './Icon.svelte';

  let {
    icon,
    label,
    name,
    detail,
    loading = null,
    onpick,
  }: {
    icon: IconName;
    /** What goes here, such as "Video or image". */
    label: string;
    /** The chosen file's name, if any. */
    name?: string | null;
    /** Facts about the chosen file, or a hint when none is chosen. */
    detail: string;
    /** The name of a file being read, if one is. */
    loading?: string | null;
    onpick: () => void;
  } = $props();
</script>

<button class="tile" class:has={!!name} class:loading={!!loading} onclick={onpick} disabled={!!loading}>
  <span class="ic"><Icon name={icon} size={20} /></span>
  <span class="body">
    <span class="label">{label}</span>
    {#if loading}
      <span class="name">Reading {loading}…</span>
    {:else if name}
      <span class="name" title={name}>{name}</span>
      <span class="detail">{detail}</span>
    {:else}
      <span class="detail">{detail}</span>
    {/if}
  </span>
  <span class="action">{name ? 'Replace' : 'Choose'}</span>
</button>

<style>
  .tile {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 12px;
    border: 1.5px dashed var(--line-strong);
    border-radius: 12px;
    cursor: pointer;
    transition:
      border-color 0.12s,
      background 0.12s;
  }
  .tile:hover:not(:disabled) {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .tile:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tile.has {
    border-style: solid;
    border-color: var(--line);
    background: var(--surface);
  }
  .tile.loading {
    cursor: progress;
  }
  .ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .loading .ic {
    animation: pulse 1s ease-in-out infinite alternate;
  }
  .body {
    display: grid;
    gap: 1px;
    flex: 1;
    min-width: 0;
  }
  .label {
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .name {
    font-weight: 600;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .detail {
    font-size: 12.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .action {
    flex: none;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--accent);
    padding: 6px 10px;
    border-radius: 8px;
    background: var(--accent-soft);
  }
  .loading .action {
    visibility: hidden;
  }
  @keyframes pulse {
    to {
      opacity: 0.45;
    }
  }
</style>
