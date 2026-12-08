<script lang="ts">
  import { features } from '$features/registry';
  import { engine, refreshEngine } from '$lib/core/engine.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Settings from './settings/Settings.svelte';

  /** The open tool's id, or SETTINGS. */
  const SETTINGS = 'settings';
  let activeId = $state(features[0]?.id ?? SETTINGS);
  refreshEngine();

  /** "ffmpeg version 8.1.1-full_build-www.gyan.dev Copyright…" → "FFmpeg 8.1.1" */
  const ffmpegLabel = $derived.by(() => {
    const v = engine.status?.ffmpegVersion?.match(/version\s+n?([\d.]+)/i)?.[1];
    return v ? `FFmpeg ${v}` : 'FFmpeg ready';
  });
</script>

<div class="shell">
  <aside class="sidebar">
    <div class="brand">
      <img src="/logo.svg" alt="" width="34" height="34" />
      <div>
        <strong>Reevz Editz</strong>
        <span>Video editor</span>
      </div>
    </div>

    <nav aria-label="Tools">
      <p class="nav-label">Tools</p>
      {#each features as f (f.id)}
        <button
          class="nav-item"
          class:active={f.id === activeId}
          aria-current={f.id === activeId ? 'page' : undefined}
          title={f.summary}
          onclick={() => (activeId = f.id)}
        >
          <Icon name={f.icon} size={18} />
          <span>{f.title}</span>
        </button>
      {/each}
    </nav>

    <div class="foot">
      <div class="engine" class:bad={engine.status && !engine.status.ready}>
        {#if !engine.status}
          <span class="dot"></span> Starting…
        {:else if engine.status.ready}
          <span class="dot"></span>
          <span title={engine.status.ffmpegVersion ?? ''}>{ffmpegLabel}</span>
        {:else}
          <span class="dot"></span>
          <span title={engine.status.message ?? ''}>FFmpeg not found</span>
        {/if}
      </div>

      <button
        class="nav-item"
        class:active={activeId === SETTINGS}
        aria-current={activeId === SETTINGS ? 'page' : undefined}
        title="Shortcuts, and every other setting"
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
  }

  .sidebar {
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding: 18px 12px 14px;
    background: var(--sidebar);
    border-right: 1px solid var(--line);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 2px 8px;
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
