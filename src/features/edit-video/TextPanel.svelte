<script lang="ts">
  // The Text card: ready styles of text (a title, a lower third, a caption, a callout). Drag one
  // onto a video track of the timeline to put it there, or press + to put it at the playhead on
  // the lowest video track free there, so over a video it shows on top. Then change its words
  // and style in the inspector, or double-click it in the viewer to type on it.
  //
  // Dragging uses pointer events, as the media pool does.
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { PRESETS, type Preset, type PresetName } from './text';
  import { textPicture } from './textArt';
  import type { EditVideoState } from './state.svelte';

  let { s }: { s: EditVideoState } = $props();

  /** Pressed on a style: becomes a drag once the pointer travels. */
  let press: { name: PresetName; x: number; y: number } | null = null;
  let ghost = $state<{ x: number; y: number; label: string } | null>(null);

  function onpointerdown(e: PointerEvent, p: Preset) {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    press = { name: p.name, x: e.clientX, y: e.clientY };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  }

  function onpointermove(e: PointerEvent) {
    if (!press) return;
    if (s.draggingText === null && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) s.draggingText = press.name;
    const label = PRESETS.find((p) => p.name === s.draggingText)?.label;
    if (label) ghost = { x: e.clientX, y: e.clientY, label };
  }

  function onpointerup() {
    if (s.draggingText !== null && s.dropSpot) s.addText(s.draggingText, s.dropSpot);
    press = null;
    ghost = null;
    s.draggingText = null;
  }

  /**
   * A small preview of a style over a stand-in shot, drawn as the viewer and the export draw it.
   * The picture is shown at its share of a 16:9 frame, where the style puts it.
   */
  const previews = $derived.by(() => {
    s.fontsReady;
    return PRESETS.map((p) => {
      const pic = textPicture(p.style, 1920, 1080);
      return {
        preset: p,
        url: pic.url,
        w: (pic.width / 1920) * 100,
        h: (pic.height / 1080) * 100,
        x: 50 + p.look.x * 100,
        y: 50 + p.look.y * 100,
      };
    });
  });
</script>

<Card title="Text" icon="type" disabled={!s.hasMedia}>
  <ul class="styles">
    {#each previews as v (v.preset.name)}
      <!-- Dragging is for the pointer; the + button does the same from the keyboard. -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <li
        class="style"
        class:dragging={s.draggingText === v.preset.name}
        title="Drag onto a track, or press + to put it at the playhead"
        onpointerdown={(e) => onpointerdown(e, v.preset)}
        {onpointermove}
        {onpointerup}
        onpointercancel={onpointerup}
      >
        <span class="prev">
          <img
            src={v.url}
            alt=""
            draggable="false"
            style:width="{v.w}%"
            style:height="{v.h}%"
            style:left="{v.x}%"
            style:top="{v.y}%"
          />
        </span>
        <span class="lbl">
          {v.preset.label}
          <button
            class="btn btn-ghost add"
            onclick={() => s.addText(v.preset.name)}
            title="Put it at the playhead, on the lowest track free there (above a video, it shows on top)"
            aria-label="Put a {v.preset.label.toLowerCase()} at the playhead"
          >
            <Icon name="plus" size={13} />
          </button>
        </span>
      </li>
    {/each}
  </ul>
</Card>

{#if ghost}
  <div class="ghost" style:left="{ghost.x + 12}px" style:top="{ghost.y + 10}px" class:landing={!!s.dropSpot}>
    {ghost.label}{s.dropSpot ? ` → ${s.dropSpot.track}` : ''}
  </div>
{/if}

<style>
  .styles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .style {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 10px;
    cursor: grab;
    touch-action: none;
  }
  .style:hover {
    background: var(--surface);
    border-color: var(--accent-line);
  }
  .style.dragging {
    opacity: 0.5;
    cursor: grabbing;
  }
  .prev {
    position: relative;
    display: block;
    aspect-ratio: 16 / 9;
    overflow: hidden;
    border-radius: 6px;
    background: linear-gradient(135deg, #2b3a55, #1b2333);
  }
  .prev img {
    position: absolute;
    transform: translate(-50%, -50%);
    display: block;
    pointer-events: none;
  }
  .lbl {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 2px;
    font-size: 12.5px;
    font-weight: 600;
  }
  .add {
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 6px;
  }
  .ghost {
    position: fixed;
    z-index: 50;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 4px 9px;
    border-radius: 8px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    box-shadow: 0 8px 20px rgb(0 0 0 / 0.3);
    font-size: 12px;
    font-weight: 600;
    pointer-events: none;
  }
  .ghost.landing {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
