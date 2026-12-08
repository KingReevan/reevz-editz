<script lang="ts">
  // The keyboard shortcuts, as in DaVinci Resolve where there is one.
  import Card from '$lib/ui/Card.svelte';

  const keys: [string[], string][] = [
    [['Space'], 'Play or pause'],
    [['←', '→'], 'One frame (with Shift: one second)'],
    [['↑', '↓'], 'Previous or next cut'],
    [['Ctrl', 'B'], 'Split at the playhead'],
    [['B'], 'Blade: click a clip to cut it'],
    [['A'], 'Selection: click clips, drag edges'],
    [['I', 'O'], 'Mark In and Out'],
    [['Delete'], 'Remove selected clips, or In to Out'],
    [['Ctrl', 'Z'], 'Undo (Ctrl+Shift+Z: redo)'],
    [['Ctrl', '+'], 'Zoom in (Ctrl+−: out, Shift+Z: fit)'],
    [['N'], 'Snapping on or off'],
  ];
</script>

<Card title="Shortcuts" icon="keyboard">
  <p class="tip">Click the ruler above the clips to move the playhead.</p>
  <dl>
    {#each keys as [combo, action] (action)}
      <div>
        <dt>
          {#each combo as key, i (key)}{#if i}<span class="plus">{combo[0] === 'Ctrl' ? '+' : '/'}</span>{/if}<kbd>{key}</kbd>{/each}
        </dt>
        <dd>{action}</dd>
      </div>
    {/each}
  </dl>
</Card>

<style>
  .tip {
    margin-bottom: 10px;
    font-size: 12.5px;
    color: var(--muted);
  }
  dl {
    display: grid;
    gap: 7px;
    margin: 0;
  }
  dl div {
    display: grid;
    grid-template-columns: 96px 1fr;
    align-items: center;
    gap: 10px;
  }
  dt {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  dd {
    margin: 0;
    font-size: 12.5px;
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
