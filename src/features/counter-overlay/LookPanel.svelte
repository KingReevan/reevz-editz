<script lang="ts">
  // How the counter looks and where it sits. Kept for next time (see state.svelte.ts).
  import Card from '$lib/ui/Card.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import { MAX_LABEL, MAX_SIZE, MAX_START, MIN_SIZE, edgeMargin, spot, type BadgeStyle, type Spot } from './counter';
  import type { CounterOverlayState } from './state.svelte';

  let { s }: { s: CounterOverlayState } = $props();

  const STYLES: { id: BadgeStyle; label: string; title: string }[] = [
    { id: 'dark', label: 'Dark', title: 'White on a dark see-through pill' },
    { id: 'light', label: 'Light', title: 'Dark on a white pill' },
    { id: 'plain', label: 'Plain', title: 'White text with a shadow, no pill' },
  ];
  const SPOTS: Spot[] = ['start', 'middle', 'end'];
  const NAMES = { start: ['left', 'top'], middle: ['centre', 'middle'], end: ['right', 'bottom'] } as const;

  /** The x and y for each of the nine places, for the counter as it is now. */
  const places = $derived.by(() => {
    const v = s.video;
    const box = s.box;
    return SPOTS.flatMap((row) =>
      SPOTS.map((col) => {
        const name = row === 'middle' && col === 'middle' ? 'Centre' : `${NAMES[row][1]} ${NAMES[col][0]}`;
        if (!v || !box) return { row, col, name, x: 0, y: 0 };
        const margin = edgeMargin(v.width, v.height);
        return {
          row,
          col,
          name: name[0].toUpperCase() + name.slice(1),
          x: spot(col, box.width, v.width, margin),
          y: spot(row, box.height, v.height, margin),
        };
      }),
    );
  });

  const near = (a: number, b: number) => Math.abs(a - b) < 0.003;
  const aspect = $derived(s.video ? s.video.width / s.video.height : 16 / 9);

  function setStart(e: Event & { currentTarget: HTMLInputElement }) {
    const v = Math.round(Number(e.currentTarget.value));
    s.look.startAt = Number.isFinite(v) ? Math.min(MAX_START, Math.max(0, v)) : 0;
    e.currentTarget.value = String(s.look.startAt);
  }
</script>

<Card title="Counter" icon="sliders" disabled={!s.video}>
  <div class="look">
    <label class="field">
      <span class="name">Words after the number</span>
      <input class="text" type="text" maxlength={MAX_LABEL} placeholder="juggles, reps, goals… (optional)" bind:value={s.look.label} />
    </label>

    <div class="row">
      <label class="field start">
        <span class="name">Starts at</span>
        <input class="text num" type="number" min="0" max={MAX_START} step="1" value={s.look.startAt} onchange={setStart} />
      </label>
      <div class="field">
        <span class="name" id="counter-style">Style</span>
        <div class="seg" role="radiogroup" aria-labelledby="counter-style">
          {#each STYLES as st (st.id)}
            <button role="radio" aria-checked={s.look.style === st.id} class:on={s.look.style === st.id} title={st.title} onclick={() => (s.look.style = st.id)}>
              {st.label}
            </button>
          {/each}
        </div>
      </div>
    </div>

    <Slider label="Size" bind:value={s.look.size} min={MIN_SIZE} max={MAX_SIZE} step={0.5} />

    <div class="field">
      <span class="name">Place</span>
      <div class="place">
        <div class="pad" style:aspect-ratio={aspect} role="group" aria-label="Place">
          {#each places as p (p.name)}
            <button
              class:on={near(s.look.x, p.x) && near(s.look.y, p.y)}
              style:grid-row={SPOTS.indexOf(p.row) + 1}
              style:grid-column={SPOTS.indexOf(p.col) + 1}
              style:justify-content={p.col === 'start' ? 'flex-start' : p.col === 'end' ? 'flex-end' : 'center'}
              style:align-items={p.row === 'start' ? 'flex-start' : p.row === 'end' ? 'flex-end' : 'center'}
              title={p.name}
              aria-label="Counter at the {p.name.toLowerCase()}"
              onclick={() => {
                s.look.x = p.x;
                s.look.y = p.y;
              }}><i></i></button
            >
          {/each}
        </div>
        <p class="tip">Or drag the counter on the video. It stays inside the picture.</p>
      </div>
    </div>
  </div>
</Card>

<style>
  .look {
    display: grid;
    gap: 14px;
  }
  .field {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .name {
    font-size: 14px;
    font-weight: 500;
  }
  .text {
    width: 100%;
    min-width: 0;
    padding: 7px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  .text:focus {
    outline: none;
    border-color: var(--accent);
  }
  .row {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 12px;
  }
  .seg {
    display: flex;
    padding: 2px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
  }
  .seg button {
    flex: 1;
    padding: 5px 4px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--muted);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .seg button.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .place {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .pad {
    display: grid;
    grid-template: repeat(3, 1fr) / repeat(3, 1fr);
    flex: none;
    width: 112px;
    max-height: 112px;
    padding: 4px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    background: var(--stage);
  }
  .pad button {
    display: flex;
    min-width: 0;
    min-height: 0;
    padding: 3px;
    border: 0;
    border-radius: 4px;
    background: none;
    cursor: pointer;
  }
  .pad button:hover {
    background: rgb(255 255 255 / 0.08);
  }
  .pad i {
    width: 12px;
    max-width: 100%;
    height: 6px;
    border-radius: 3px;
    background: rgb(255 255 255 / 0.25);
  }
  .pad button.on i {
    background: var(--accent);
  }
  .tip {
    font-size: 12.5px;
    color: var(--faint);
  }
</style>
