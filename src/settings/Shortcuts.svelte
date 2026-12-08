<script lang="ts">
  // Settings › Shortcuts: each tool's keyboard shortcuts, as its feature lists them.
  import { features } from '$features/registry';
  import Card from '$lib/ui/Card.svelte';

  const tools = features.filter((f) => f.shortcuts);
  const together = ['Ctrl', 'Alt', 'Shift'];
</script>

<div class="tools">
  {#each tools as f (f.id)}
    <Card title={f.title} icon={f.icon}>
      {#if f.shortcuts!.tip}<p class="tip">{f.shortcuts!.tip}</p>{/if}
      <dl>
        {#each f.shortcuts!.keys as [combo, action] (action)}
          <div>
            <dt>
              {#each combo as key, i (key)}{#if i}<span class="plus">{together.includes(combo[0]) ? '+' : '/'}</span>{/if}<kbd>{key}</kbd>{/each}
            </dt>
            <dd>{action}</dd>
          </div>
        {/each}
      </dl>
    </Card>
  {/each}
</div>

<style>
  .tools {
    display: grid;
    gap: 16px;
  }
  .tip {
    max-width: 80ch;
    margin-bottom: 14px;
    font-size: 13px;
    color: var(--muted);
  }
  dl {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
    gap: 9px 28px;
    margin: 0;
  }
  dl div {
    display: grid;
    grid-template-columns: 112px 1fr;
    align-items: center;
    gap: 12px;
  }
  dt {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  dd {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  kbd {
    display: inline-grid;
    place-items: center;
    min-width: 22px;
    height: 21px;
    padding: 0 5px;
    border-radius: 5px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    font: 600 11px/1 var(--font);
    color: var(--ink);
  }
  .plus {
    font-size: 11px;
    color: var(--faint);
  }
</style>
