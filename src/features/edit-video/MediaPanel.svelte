<script lang="ts">
  // The media pool: every file imported for the edit. Drag one onto a track of the timeline to
  // put it there, or press + to put it at the playhead on the lowest track that's free there, so
  // a picture over a video becomes an overlay on the track above it.
  //
  // Graphics the edit draws itself (titles, timers: see graphic.ts) are in the pool too. Text and
  // Timer add a ready-made one at the playhead, to change in the inspector; the assistant can draw
  // any other.
  //
  // Dragging uses pointer events rather than HTML drag and drop, which the window's own file
  // dropping takes over.
  //
  // A file the project can't find where it was is marked missing, with Find to show where it went.
  import { clockTenths } from '$lib/core/format';
  import type { Filmstrip } from '$lib/core/media';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { placeAt, type Graphic, type Placing } from './graphic';
  import { timerGraphic, titleGraphic } from './graphicDraw';
  import { PLAIN } from './timeline';
  import type { EditVideoState, Media } from './state.svelte';

  let { s, onimport, onfind }: { s: EditVideoState; onimport: () => void; onfind: (m: Media) => void } = $props();

  /** Pressed on a file: becomes a drag once the pointer travels. */
  let press: { id: number; x: number; y: number } | null = null;
  /** The label that follows the pointer while dragging. */
  let ghost = $state<{ x: number; y: number; name: string } | null>(null);

  const used = $derived(new Set(s.clips.map((c) => c.source)));

  function onpointerdown(e: PointerEvent, m: Media) {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    press = { id: m.id, x: e.clientX, y: e.clientY };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  }

  function onpointermove(e: PointerEvent) {
    if (!press) return;
    if (s.dragging === null && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) s.dragging = press.id;
    if (s.dragging !== null) ghost = { x: e.clientX, y: e.clientY, name: s.mediaOf(s.dragging)?.info.name ?? '' };
  }

  function onpointerup() {
    if (s.dragging !== null && s.dropSpot) s.placeMedia(s.dragging, s.dropSpot);
    press = null;
    ghost = null;
    s.dragging = null;
  }

  /** Adds a ready-made graphic to the pool, placed as `where` says, and puts it at the playhead. */
  function addGraphic(g: Graphic, where: Placing) {
    const { width, height } = s.format;
    const m = s.addGraphic(g, { ...PLAIN, ...placeAt(width, height, g.width, g.height, where) });
    s.addAtPlayhead(m.id);
  }

  function detail(m: Media) {
    if (m.missing) return `Missing · ${m.info.path}`;
    if (m.graphic) return m.graphic.timer ? 'Timer' : 'Graphic';
    const kind = m.info.kind === 'image' ? 'Picture' : m.info.kind === 'audio' ? 'Sound' : 'Video';
    const size = m.info.width && m.info.height ? `${m.info.width}×${m.info.height}` : '';
    const length = m.info.kind === 'image' ? '' : clockTenths(m.info.duration);
    return [kind, length, size].filter(Boolean).join(' · ');
  }

  /** Draws one picture from a video's filmstrip, filling the canvas. */
  function frameOf(node: HTMLCanvasElement, strip: Filmstrip) {
    const paint = (st: Filmstrip) => {
      node.width = 112;
      node.height = 64;
      const cell = Math.min(st.count - 1, Math.floor(st.count * 0.15));
      const sx = (cell % st.columns) * st.cellWidth;
      const sy = Math.floor(cell / st.columns) * st.cellHeight;
      const scale = Math.max(node.width / st.cellWidth, node.height / st.cellHeight);
      const [dw, dh] = [st.cellWidth * scale, st.cellHeight * scale];
      node.getContext('2d')!.drawImage(st.image, sx, sy, st.cellWidth, st.cellHeight, (node.width - dw) / 2, (node.height - dh) / 2, dw, dh);
    };
    paint(strip);
    return { update: paint };
  }
</script>

<Card title="Media" icon="folder">
  {#snippet aside()}
    <div class="adds">
      <button class="btn btn-sm btn-ghost" onclick={() => addGraphic(titleGraphic(), { spot: 'bottom', width: 0.5 })} title="Add a title at the playhead">
        <Icon name="text" size={14} /> Text
      </button>
      <button class="btn btn-sm btn-ghost" onclick={() => addGraphic(timerGraphic(), { spot: 'top-right', height: 0.14 })} title="Add a timer at the playhead">
        <Icon name="timer" size={14} /> Timer
      </button>
      <button class="btn btn-sm" onclick={onimport}><Icon name="upload" size={14} /> Import</button>
    </div>
  {/snippet}
  {#if s.media.length}
    <ul class="pool">
      {#each s.media as m (m.id)}
        <!-- Dragging is for the pointer; the + button does the same from the keyboard. -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <li
          class:dragging={s.dragging === m.id}
          class:missing={m.missing}
          title="Drag onto a track, or press + to put it at the playhead"
          onpointerdown={(e) => onpointerdown(e, m)}
          {onpointermove}
          {onpointerup}
          onpointercancel={onpointerup}
        >
          <span class="thumb {m.info.kind}" class:graphic={!!m.graphic} class:used={used.has(m.id)} title={used.has(m.id) ? 'On the timeline' : undefined}>
            {#if m.missing}
              <Icon name="alert" size={17} />
            {:else if m.info.kind === 'image'}
              <img src={m.url} alt="" draggable="false" />
            {:else if m.filmstrip}
              <canvas use:frameOf={m.filmstrip}></canvas>
            {:else}
              <Icon name={m.info.kind === 'audio' ? 'music' : 'video'} size={18} />
            {/if}
          </span>
          <span class="text">
            <span class="name" title={m.info.path || m.info.name}>{m.info.name}</span>
            <span class="meta num" title={m.missing ? `Last seen at ${m.info.path}` : undefined}>{detail(m)}</span>
          </span>
          {#if m.missing}
            <button class="btn btn-sm find" onclick={() => onfind(m)} title="Show where {m.info.name} is now">Find…</button>
          {/if}
          <button class="btn btn-ghost btn-sm icon" onclick={() => s.addAtPlayhead(m.id)} title="Put it at the playhead, on the lowest track free there (above a video, it's an overlay)" aria-label="Put {m.info.name} at the playhead">
            <Icon name="plus" size={15} />
          </button>
          {#if !used.has(m.id)}
            <button class="btn btn-ghost btn-sm icon remove" onclick={() => s.removeMedia(m.id)} title="Remove from the media pool" aria-label="Remove {m.info.name}">
              <Icon name="x" size={14} />
            </button>
          {:else}
            <span class="icon" aria-hidden="true"></span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if s.loading}
    <p class="loading"><span class="spinner"></span> Reading {s.loading}…</p>
  {/if}
</Card>

{#if ghost}
  <div class="ghost" style:left="{ghost.x + 12}px" style:top="{ghost.y + 10}px" class:landing={!!s.dropSpot}>
    {ghost.name}{s.dropSpot ? ` → ${s.dropSpot.track}` : ''}
  </div>
{/if}

<style>
  .adds {
    display: flex;
    gap: 4px;
  }
  .thumb.graphic img {
    object-fit: contain;
    background: repeating-conic-gradient(rgb(128 128 128 / 0.18) 0 25%, transparent 0 50%) 0 0 / 10px 10px;
  }
  .pool {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 4px 5px 5px;
    border-radius: 10px;
    cursor: grab;
    touch-action: none;
  }
  li:hover {
    background: var(--surface);
  }
  li.dragging {
    opacity: 0.5;
    cursor: grabbing;
  }
  li.missing .thumb {
    background: var(--warn-soft);
    color: var(--warn);
  }
  li.missing .meta {
    color: var(--warn);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .find {
    flex: none;
  }
  .thumb {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 56px;
    height: 32px;
    overflow: hidden;
    border-radius: 6px;
    background: var(--clip-video);
    color: var(--faint);
  }
  .thumb.audio {
    background: var(--clip-audio);
    color: var(--clip-audio-wave);
  }
  .thumb.image {
    background: var(--clip-still);
  }
  .thumb img,
  .thumb canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .thumb img {
    object-fit: contain;
  }
  /* A dot on the files the edit uses. */
  .thumb.used::after {
    content: '';
    position: absolute;
    right: 3px;
    bottom: 3px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 1.5px var(--panel);
  }
  .text {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 600;
  }
  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    color: var(--faint);
  }
  .icon {
    flex: none;
    width: 28px;
    padding: 0;
  }
  .remove {
    opacity: 0;
  }
  li:hover .remove,
  .remove:focus-visible {
    opacity: 1;
  }
  .loading {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.45;
  }
  .loading {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }
  .spinner {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid var(--line-strong);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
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
