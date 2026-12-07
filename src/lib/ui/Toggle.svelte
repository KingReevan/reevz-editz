<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    checked = $bindable(false),
    label,
    hint,
    disabled = false,
    children,
  }: {
    checked?: boolean;
    label: string;
    /** Smaller text under the label. */
    hint?: string;
    disabled?: boolean;
    /** Something to show before the label, such as an icon. */
    children?: Snippet;
  } = $props();
</script>

<label class="toggle" class:disabled>
  <input type="checkbox" role="switch" bind:checked {disabled} />
  <span class="text">
    <span class="label">{@render children?.()}{label}</span>
    {#if hint}<span class="hint">{hint}</span>{/if}
  </span>
</label>

<style>
  .toggle {
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    user-select: none;
  }
  .toggle.disabled {
    cursor: default;
    opacity: 0.55;
  }
  input {
    appearance: none;
    flex: none;
    position: relative;
    width: 38px;
    height: 22px;
    margin: 0;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: inherit;
    transition: background 0.15s;
  }
  input::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
    transition: transform 0.15s;
  }
  input:checked {
    background: var(--accent);
  }
  input:checked::after {
    transform: translateX(16px);
  }
  .text {
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  .label {
    display: flex;
    align-items: center;
    gap: 7px;
    font-weight: 500;
    font-size: 14px;
  }
  .hint {
    color: var(--faint);
    font-size: 12.5px;
  }
</style>
