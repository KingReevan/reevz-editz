<script lang="ts">
  // A graphic's words, colours and timer, for the selected graphic clips that show the same one
  // (see graphic.ts). Typing or picking a colour shows the change at once; it is recorded for undo
  // when the box is left or the colour picked.
  import Icon from '$lib/ui/Icon.svelte';
  import { clockText, parseClock, TIMER_FORMATS, type Graphic, type Timer, type TimerFormat } from './graphic';
  import { colours, textParts, withColour, withText } from './graphicDraw';
  import type { Clip } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s, clips }: { s: EditVideoState; clips: Clip[] } = $props();

  const g = $derived(clips[0].graphic!);
  const texts = $derived(textParts(g.svg));
  const paints = $derived(colours(g.svg));

  const FORMAT_NAMES: Record<TimerFormat, string> = {
    s: 'Seconds (75)',
    'm:ss': 'Minutes (1:15)',
    'mm:ss': 'Minutes (01:15)',
    'h:mm:ss': 'Hours (0:01:15)',
    'm:ss.d': 'Tenths (1:15.4)',
    'm:ss.cc': 'Hundredths (1:15.42)',
  };

  function change(next: Graphic, done: boolean) {
    s.adjust({ graphic: next }, done, clips.map((c) => c.id));
  }

  function setTimer(part: Partial<Timer>) {
    if (g.timer) change({ ...g, timer: { ...g.timer, ...part } }, true);
  }

  let startText = $state('');
  $effect(() => {
    startText = g.timer ? clockText(g.timer.from) : '';
  });
</script>

<div class="section">
  <h3><Icon name="sparkles" size={13} /> {g.name}</h3>

  {#each texts as part (part.index)}
    <label class="row">
      <span>Text</span>
      <input
        type="text"
        value={part.text}
        oninput={(e) => change({ ...g, svg: withText(g.svg, part.index, e.currentTarget.value) }, false)}
        onchange={(e) => change({ ...g, svg: withText(g.svg, part.index, e.currentTarget.value) }, true)}
      />
    </label>
  {/each}

  {#if paints.length}
    <div class="row">
      <span>Colours</span>
      <div class="paints">
        {#each paints as colour, i (i)}
          <input
            type="color"
            value={colour}
            title={colour}
            aria-label="Colour {i + 1}"
            oninput={(e) => change({ ...g, svg: withColour(g.svg, colour, e.currentTarget.value) }, false)}
            onchange={(e) => change({ ...g, svg: withColour(g.svg, colour, e.currentTarget.value) }, true)}
          />
        {/each}
      </div>
    </div>
  {/if}

  {#if g.timer}
    <div class="row">
      <span>Timer</span>
      <div class="timer">
        <select value={g.timer.mode} onchange={(e) => setTimer({ mode: e.currentTarget.value as Timer['mode'] })} aria-label="Counts">
          <option value="down">Counts down</option>
          <option value="up">Counts up</option>
        </select>
        <input
          class="num start"
          type="text"
          bind:value={startText}
          aria-label="From"
          title="Where it starts, such as 1:30"
          onchange={() => {
            const v = parseClock(startText);
            if (v === null) startText = clockText(g.timer!.from);
            else setTimer({ from: v });
          }}
        />
      </div>
    </div>
    <label class="row">
      <span>Shows</span>
      <select value={g.timer.format} onchange={(e) => setTimer({ format: e.currentTarget.value as TimerFormat })}>
        {#each TIMER_FORMATS as f (f)}
          <option value={f}>{FORMAT_NAMES[f]}</option>
        {/each}
      </select>
    </label>
    <p class="tip">It counts from where its clip starts. Ask the assistant to change its look.</p>
  {:else}
    <p class="tip">Ask the assistant to change how it looks.</p>
  {/if}
</div>

<style>
  .section {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 10px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--muted);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr);
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .row > span {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  input[type='text'],
  select {
    width: 100%;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .paints {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  input[type='color'] {
    width: 28px;
    height: 24px;
    padding: 1px;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: var(--surface);
    cursor: pointer;
  }
  .timer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 76px;
    gap: 6px;
  }
  .tip {
    font-size: 12px;
    color: var(--faint);
  }
</style>
