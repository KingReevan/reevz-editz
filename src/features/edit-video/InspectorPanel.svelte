<script lang="ts">
  // Where the selected pictures sit in the frame (position, size, see-through), and how loud the
  // selected sound is. Pictures on higher tracks cover those below, so a smaller or fainter one
  // there is an overlay: the corner buttons make a picture-in-picture in one click. Each picture
  // can fade in at its start and out at its end; a graphic's words, colours and timer are
  // changed here too (GraphicEditor).
  //
  // Selected text clips get their own section first: the words, and their font, size, style,
  // colour, box, outline, shadow and fades. They are placed with the same controls as pictures.
  //
  // Changes apply to every selected clip; dragging a slider shows the change as it goes and
  // records it for undo once it's let go.
  import Card from '$lib/ui/Card.svelte';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';
  import GraphicEditor from './GraphicEditor.svelte';
  import { FADE_MAX, FONTS, RADIUS_RANGE, SIZE_RANGE, hexColor, type Align, type FontName, type TextStyle } from './text';
  import { familyOf } from './textArt';
  import { lookOf, volumeOf, type Look } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s }: { s: EditVideoState } = $props();

  const pictures = $derived(s.selectedPictures);
  const texts = $derived(s.selectedTexts);
  const sounds = $derived(s.selectedSounds);
  const look = $derived(pictures.length ? lookOf(pictures[0]) : null);
  const text = $derived(texts.length ? texts[0].text! : null);
  /** Only text is selected among the pictures: no picture-in-picture corners. */
  const onlyText = $derived(pictures.length > 0 && pictures.length === texts.length);
  const volume = $derived(sounds.length ? volumeOf(sounds[0]) : null);
  /** The selected pictures that aren't text: a text's fades are part of its style. */
  const plain = $derived(pictures.filter((c) => !c.text));
  const fades = $derived(plain.length ? [(plain[0].fadeIn ?? 0) / s.fps, (plain[0].fadeOut ?? 0) / s.fps] : null);
  /** The selected clips showing the same graphic as the first one selected. */
  const graphicClips = $derived(pictures[0]?.graphic ? pictures.filter((c) => c.graphic === pictures[0].graphic) : []);
  const { width, height } = $derived(s.format);

  function setLook(change: Partial<Look>, done: boolean) {
    s.adjust({ look: change }, done, pictures.map((c) => c.id));
  }

  /** Seconds to fade in (`which` 0) or out (1), for the pictures that aren't text. */
  function setFade(which: 0 | 1, seconds: number) {
    const frames = Math.max(0, Math.round(seconds * s.fps));
    s.adjust(which === 0 ? { fadeIn: frames } : { fadeOut: frames }, true, plain.map((c) => c.id));
  }

  function setText(change: Partial<TextStyle>, done: boolean) {
    s.adjust({ text: change }, done, texts.map((c) => c.id));
  }

  /** A colour typed in its box, once it is one. */
  function typedColor(e: Event, key: 'color' | 'boxColor') {
    const v = hexColor((e.currentTarget as HTMLInputElement).value);
    if (v) setText(key === 'color' ? { color: v } : { boxColor: v }, true);
    // A colour that isn't one goes back to the one in use.
    else (e.currentTarget as HTMLInputElement).value = (text?.[key] ?? '').toUpperCase();
  }

  const aligns: { value: Align; icon: IconName; label: string }[] = [
    { value: 'left', icon: 'alignLeft', label: 'Align left' },
    { value: 'center', icon: 'alignCenter', label: 'Centre' },
    { value: 'right', icon: 'alignRight', label: 'Align right' },
  ];

  const fill = (v: number, [lo, hi]: readonly [number, number]) => `${((v - lo) / (hi - lo)) * 100}%`;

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
    const [sw, sh] = s.shownSize(clip);
    // Its size, and a margin of 3% of the width, as fractions of the frame.
    const [w, h] = [(sw * scale) / width, (sh * scale) / height];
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
    {#if text}
      <div class="section">
        <h3>
          <Icon name="type" size={13} />
          {texts.length === 1 ? `Text on ${texts[0].track}` : `${texts.length} texts`}
        </h3>
        <textarea
          class="words"
          rows="2"
          value={text.content}
          placeholder="Type the words"
          aria-label="Words"
          oninput={(e) => setText({ content: e.currentTarget.value }, false)}
          onchange={(e) => setText({ content: e.currentTarget.value }, true)}
        ></textarea>

        <label class="row">
          <span>Font</span>
          <select
            class="field"
            value={text.font}
            style:font-family={familyOf(text.font)}
            onchange={(e) => setText({ font: e.currentTarget.value as FontName }, true)}
          >
            {#each FONTS as f (f)}
              <option value={f} style:font-family={familyOf(f)}>{f}</option>
            {/each}
          </select>
        </label>
        <label class="slider">
          <span>Size</span>
          <input
            type="range"
            min={SIZE_RANGE[0]}
            max={SIZE_RANGE[1]}
            step="1"
            value={text.size}
            style:--fill={fill(text.size, SIZE_RANGE)}
            oninput={(e) => setText({ size: value(e) ?? text.size }, false)}
            onchange={(e) => setText({ size: value(e) ?? text.size }, true)}
          />
          <b class="num">{text.size} px</b>
        </label>
        <div class="row">
          <span>Style</span>
          <div class="tools">
            <button class="btn tool" class:on={text.bold} aria-pressed={text.bold} onclick={() => setText({ bold: !text.bold }, true)} title="Bold" aria-label="Bold">
              <Icon name="bold" size={14} />
            </button>
            <button class="btn tool" class:on={text.italic} aria-pressed={text.italic} onclick={() => setText({ italic: !text.italic }, true)} title="Italic" aria-label="Italic">
              <Icon name="italic" size={14} />
            </button>
            <span class="spacer"></span>
            {#each aligns as a (a.value)}
              <button class="btn tool" class:on={text.align === a.value} aria-pressed={text.align === a.value} onclick={() => setText({ align: a.value }, true)} title={a.label} aria-label={a.label}>
                <Icon name={a.icon} size={14} />
              </button>
            {/each}
          </div>
        </div>
        <div class="row">
          <span>Colour</span>
          <div class="colour">
            <input
              class="swatch"
              type="color"
              value={text.color}
              aria-label="Text colour"
              oninput={(e) => setText({ color: e.currentTarget.value }, false)}
              onchange={(e) => setText({ color: e.currentTarget.value }, true)}
            />
            <input class="field num" value={text.color.toUpperCase()} aria-label="Text colour code" onchange={(e) => typedColor(e, 'color')} />
          </div>
        </div>

        <label class="switch">
          <span>Background box</span>
          <input type="checkbox" role="switch" checked={text.box} onchange={(e) => setText({ box: e.currentTarget.checked }, true)} />
        </label>
        {#if text.box}
          <div class="row">
            <span>Colour</span>
            <div class="colour">
              <input
                class="swatch"
                type="color"
                value={text.boxColor}
                aria-label="Box colour"
                oninput={(e) => setText({ boxColor: e.currentTarget.value }, false)}
                onchange={(e) => setText({ boxColor: e.currentTarget.value }, true)}
              />
              <input class="field num" value={text.boxColor.toUpperCase()} aria-label="Box colour code" onchange={(e) => typedColor(e, 'boxColor')} />
            </div>
          </div>
          <label class="slider">
            <span>Opacity</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={Math.round(text.boxOpacity * 100)}
              style:--fill="{text.boxOpacity * 100}%"
              oninput={(e) => setText({ boxOpacity: (value(e) ?? 100) / 100 }, false)}
              onchange={(e) => setText({ boxOpacity: (value(e) ?? 100) / 100 }, true)}
            />
            <b class="num">{Math.round(text.boxOpacity * 100)}%</b>
          </label>
          <label class="slider">
            <span>Rounded</span>
            <input
              type="range"
              min={RADIUS_RANGE[0]}
              max={RADIUS_RANGE[1]}
              step="1"
              value={text.boxRadius}
              style:--fill={fill(text.boxRadius, RADIUS_RANGE)}
              oninput={(e) => setText({ boxRadius: value(e) ?? 0 }, false)}
              onchange={(e) => setText({ boxRadius: value(e) ?? 0 }, true)}
            />
            <b class="num">{text.boxRadius} px</b>
          </label>
        {/if}

        <label class="switch">
          <span>Outline</span>
          <input type="checkbox" role="switch" checked={text.outline} onchange={(e) => setText({ outline: e.currentTarget.checked }, true)} />
        </label>
        <label class="switch">
          <span>Drop shadow</span>
          <input type="checkbox" role="switch" checked={text.shadow} onchange={(e) => setText({ shadow: e.currentTarget.checked }, true)} />
        </label>

        <div class="pair fades">
          <label>
            <span>Fade in</span>
            <input
              class="num"
              type="number"
              min="0"
              max={FADE_MAX}
              step="0.1"
              value={text.fadeIn}
              onchange={(e) => setText({ fadeIn: value(e) ?? 0 }, true)}
            />
            <i>s</i>
          </label>
          <label>
            <span>Fade out</span>
            <input
              class="num"
              type="number"
              min="0"
              max={FADE_MAX}
              step="0.1"
              value={text.fadeOut}
              onchange={(e) => setText({ fadeOut: value(e) ?? 0 }, true)}
            />
            <i>s</i>
          </label>
        </div>
      </div>
    {/if}

    {#if look}
      <div class="section">
        <h3>
          <Icon name="layers" size={13} />
          {onlyText ? 'Position' : pictures.length === 1 ? `Picture on ${pictures[0].track}` : `${pictures.length} pictures`}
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

        {#if !onlyText}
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
        {:else}
          <p class="tip">Or drag it in the viewer; drag a corner there to resize it, and double-click it to type.</p>
        {/if}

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

  /* Text */
  .words,
  .field {
    width: 100%;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .words {
    display: block;
    min-height: 54px;
    margin-bottom: 10px;
    resize: vertical;
    line-height: 1.35;
  }
  .row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr);
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .row > span,
  .switch span,
  .fades i {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .tool {
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 8px;
  }
  .tool.on {
    background: var(--accent-soft);
    border-color: var(--accent-line);
    color: var(--accent);
  }
  .spacer {
    width: 6px;
  }
  .colour {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .swatch {
    flex: none;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: none;
    cursor: pointer;
  }
  .swatch::-webkit-color-swatch-wrapper {
    padding: 2px;
  }
  .swatch::-webkit-color-swatch {
    border: 0;
    border-radius: 4px;
  }
  .switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 10px 0 8px;
    cursor: pointer;
  }
  .switch input {
    appearance: none;
    position: relative;
    flex: none;
    width: 30px;
    height: 17px;
    margin: 0;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: inherit;
    transition: background 0.15s;
  }
  .switch input::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s;
  }
  .switch input:checked {
    background: var(--accent);
  }
  .switch input:checked::after {
    transform: translateX(13px);
  }
  .fades {
    margin-top: 10px;
    margin-bottom: 0;
  }
  .fades i {
    font-style: normal;
  }
</style>
