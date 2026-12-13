<script lang="ts">
  // Where the selected pictures sit in the frame (position, size, see-through), and how loud the
  // selected sound is. Pictures on higher tracks cover those below, so a smaller or fainter one
  // there is an overlay: the corner buttons make a picture-in-picture in one click. Each picture
  // can fade in at its start and out at its end; a graphic's words, colours and timer are
  // changed here too (GraphicEditor).
  //
  // Changes apply to every selected clip; dragging a slider shows the change as it goes and
  // records it for undo once it's let go.
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import GraphicEditor from './GraphicEditor.svelte';
  import { fadesOf, lookOf, volumeOf, type Look } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s }: { s: EditVideoState } = $props();

  const pictures = $derived(s.selectedPictures);
  const sounds = $derived(s.selectedSounds);
  const look = $derived(pictures.length ? lookOf(pictures[0]) : null);
  const volume = $derived(sounds.length ? volumeOf(sounds[0]) : null);
  const fades = $derived(pictures.length ? fadesOf(pictures[0]).map((f) => f / s.fps) : null);
  /** The selected clips showing the same graphic as the first one selected. */
  const graphicClips = $derived(pictures[0]?.graphic ? pictures.filter((c) => c.graphic === pictures[0].graphic) : []);
  const { width, height } = $derived(s.format);

  function setLook(change: Partial<Look>, done: boolean) {
    s.adjust({ look: change }, done, pictures.map((c) => c.id));
  }

  /** Seconds to fade in (`which` 0) or out (1). */
  function setFade(which: 0 | 1, seconds: number) {
    const frames = Math.max(0, Math.round(seconds * s.fps));
    s.adjust(which === 0 ? { fadeIn: frames } : { fadeOut: frames }, true, pictures.map((c) => c.id));
  }

  function setVolume(v: number, done: boolean) {
    s.adjust({ volume: v }, done, sounds.map((c) => c.id));
  }

  /** The number in a slider or box, or null while it isn't one. */
  function value(e: Event): number | null {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    return Number.isFinite(v) ? v : null;
  }

  const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

  /** Picture-in-picture: a third of the size, tucked into a corner (or the middle). */
  function corner(cx: -1 | 0 | 1, cy: -1 | 0 | 1) {
    const clip = pictures[0];
    if (!clip) return;
    const scale = 0.35;
    const [sw, sh] = s.sizeOf(clip);
    const fit = Math.min(width / sw, height / sh) * scale;
    // Its size, and a margin of 3% of the width, as fractions of the frame.
    const [w, h] = [(sw * fit) / width, (sh * fit) / height];
    const margin = 0.03;
    const x = cx * ((1 - w) / 2 - margin);
    const y = cy * ((1 - h) / 2 - (margin * width) / height);
    setLook({ scale, x: round(x, 4), y: round(y, 4) }, true);
  }

  const corners = [
    { cx: -1, cy: -1, label: 'Top left' },
    { cx: 1, cy: -1, label: 'Top right' },
    { cx: 0, cy: 0, label: 'Middle' },
    { cx: -1, cy: 1, label: 'Bottom left' },
    { cx: 1, cy: 1, label: 'Bottom right' },
  ] as const;
</script>

{#if look || volume !== null}
  <Card title="Inspector" icon="sliders">
    {#if look}
      <div class="section">
        <h3>
          <Icon name="layers" size={13} />
          {pictures.length === 1 ? `Picture on ${pictures[0].track}` : `${pictures.length} pictures`}
        </h3>
        <div class="pair">
          <label>
            <span>X</span>
            <input
              class="num"
              type="number"
              step="1"
              value={Math.round(look.x * width)}
              onchange={(e) => {
                const v = value(e);
                if (v !== null) setLook({ x: round(v / width, 4) }, true);
              }}
            />
          </label>
          <label>
            <span>Y</span>
            <input
              class="num"
              type="number"
              step="1"
              value={Math.round(look.y * height)}
              onchange={(e) => {
                const v = value(e);
                if (v !== null) setLook({ y: round(v / height, 4) }, true);
              }}
            />
          </label>
        </div>

        <label class="slider">
          <span>Size</span>
          <input
            type="range"
            min="5"
            max="300"
            step="1"
            value={Math.round(look.scale * 100)}
            style:--fill="{((look.scale * 100 - 5) / 295) * 100}%"
            oninput={(e) => setLook({ scale: (value(e) ?? 100) / 100 }, false)}
            onchange={(e) => setLook({ scale: (value(e) ?? 100) / 100 }, true)}
          />
          <b class="num">{Math.round(look.scale * 100)}%</b>
        </label>
        <label class="slider">
          <span>Opacity</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={Math.round(look.opacity * 100)}
            style:--fill="{look.opacity * 100}%"
            oninput={(e) => setLook({ opacity: (value(e) ?? 100) / 100 }, false)}
            onchange={(e) => setLook({ opacity: (value(e) ?? 100) / 100 }, true)}
          />
          <b class="num">{Math.round(look.opacity * 100)}%</b>
        </label>

        <div class="places">
          <span class="hint">Picture in picture</span>
          <div class="corners">
            {#each corners as c (c.label)}
              <button class="corner" onclick={() => corner(c.cx, c.cy)} title={c.label} aria-label="Picture in picture: {c.label.toLowerCase()}">
                <i style:left="{c.cx < 0 ? 3 : c.cx > 0 ? 12 : 7.5}px" style:top="{c.cy < 0 ? 3 : c.cy > 0 ? 8 : 5.5}px"></i>
              </button>
            {/each}
          </div>
          <button class="btn btn-sm btn-ghost" onclick={() => setLook({ x: 0, y: 0, scale: 1, opacity: 1 }, true)} title="Fit it to the frame again, fully showing">
            Reset
          </button>
        </div>
        <p class="tip">Or drag it in the viewer; drag a corner there to resize it.</p>

        {#if fades}
          <div class="pair fades">
            {#each ['Fade in', 'Fade out'] as name, i (name)}
              <label>
                <span>{name}</span>
                <input
                  class="num"
                  type="number"
                  min="0"
                  step="0.1"
                  value={Math.round(fades[i] * 100) / 100}
                  title="Seconds"
                  onchange={(e) => {
                    const v = value(e);
                    if (v !== null) setFade(i as 0 | 1, v);
                  }}
                />
              </label>
            {/each}
          </div>
        {/if}
      </div>
      {#if graphicClips.length}
        <GraphicEditor {s} clips={graphicClips} />
      {/if}
    {/if}

    {#if volume !== null}
      <div class="section">
        <h3><Icon name="volume" size={13} /> {sounds.length === 1 ? `Sound on ${sounds[0].track}` : `${sounds.length} sound clips`}</h3>
        <label class="slider">
          <span>Volume</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={Math.round(volume * 100)}
            style:--fill="{volume * 100}%"
            oninput={(e) => setVolume((value(e) ?? 100) / 100, false)}
            onchange={(e) => setVolume((value(e) ?? 100) / 100, true)}
          />
          <b class="num">{Math.round(volume * 100)}%</b>
        </label>
      </div>
    {/if}
  </Card>
{/if}

<style>
  .section + .section {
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
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-bottom: 10px;
  }
  .pair label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .fades {
    margin: 12px 0 0;
  }
  .fades span {
    white-space: nowrap;
  }
  .pair span,
  .slider span {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .pair input {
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
  .slider {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr) 44px;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .slider b {
    text-align: right;
    font-size: 12.5px;
  }
  .places {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
  }
  .hint {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .corners {
    display: flex;
    gap: 3px;
    flex: 1;
  }
  .corner {
    position: relative;
    width: 24px;
    height: 18px;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: 4px;
    background: var(--surface);
    cursor: pointer;
  }
  .corner:hover {
    border-color: var(--accent);
  }
  .corner i {
    position: absolute;
    width: 7px;
    height: 5px;
    border-radius: 1px;
    background: var(--accent);
  }
  .tip {
    margin-top: 8px;
    font-size: 12px;
    color: var(--faint);
  }
</style>
