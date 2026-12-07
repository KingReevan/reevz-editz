<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';

  let {
    title,
    icon,
    disabled = false,
    class: className = '',
    aside,
    children,
  }: {
    title?: string;
    icon?: IconName;
    /** Greyed out until earlier steps are done. */
    disabled?: boolean;
    class?: string;
    /** Shown at the right of the title. */
    aside?: Snippet;
    children: Snippet;
  } = $props();
</script>

<section class="card {className}" class:disabled inert={disabled}>
  {#if title}
    <header class="card-head">
      <h2>
        {#if icon}<Icon name={icon} size={15} />{/if}
        {title}
      </h2>
      {#if aside}<div class="card-aside">{@render aside()}</div>{/if}
    </header>
  {/if}
  {@render children()}
</section>

<style>
  .card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 16px 18px 18px;
    box-shadow: var(--shadow);
    transition: opacity 0.15s;
  }
  .card.disabled {
    opacity: 0.45;
    pointer-events: none;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    min-height: 22px;
  }
  h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  h2 :global(.icon) {
    color: var(--accent);
  }
  .card-aside {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
</style>
