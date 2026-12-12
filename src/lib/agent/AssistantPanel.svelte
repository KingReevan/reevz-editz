<script lang="ts">
  // The assistant's panel: the conversation, each step it takes (with the frames it looked at),
  // its plans and questions, and where the person writes. Shared by every screen the assistant
  // can edit; the screen gives it a session (session.svelte.ts).
  import { tick } from 'svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { assistantSettings } from './settings.svelte';
  import type { AssistantSession, Item } from './session.svelte';
  import { saveApiKey } from './transport';

  let {
    session,
    suggestions = [],
    onsettings,
  }: {
    session: AssistantSession;
    /** Requests to try, shown while the conversation is empty. */
    suggestions?: string[];
    /** Opens Settings › AI assistant. */
    onsettings?: () => void;
  } = $props();

  let draft = $state('');
  let list = $state<HTMLElement>();
  let input = $state<HTMLTextAreaElement>();
  /** A frame grid shown large. */
  let enlarged = $state<string | null>(null);
  let key = $state('');
  let keyError = $state('');
  let savingKey = $state(false);

  const connection = $derived(session.connection);
  const signedOut = $derived(connection !== null && !connection.ready);
  const code = $derived(connection?.engine === 'claudeCode' ? connection.code : undefined);
  /** Who pays, in a few words, for the empty conversation. */
  const payer = $derived.by(() => {
    if (!connection?.ready) return '';
    if (code) return code.authMethod === 'claude.ai' ? `Runs on your Claude${code.plan ? ` ${planName(code.plan)}` : ''} plan, through Claude Code.` : '';
    return 'Uses the Claude API: requests are billed to your Claude Console account.';
  });

  const planName = (plan: string) => plan.charAt(0).toUpperCase() + plan.slice(1);

  // Checked again when the way it connects changes in Settings.
  $effect(() => {
    void assistantSettings.engine;
    void session.refreshSignIn();
  });

  // Keep the newest at the bottom in view while the person hasn't scrolled up.
  let pinned = true;
  function onscroll() {
    if (!list) return;
    pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  }
  $effect(() => {
    // Follow every change to the items, including text streaming in.
    void JSON.stringify(session.items.map((i) => ('text' in i ? i.text.length : i.kind === 'step' ? `${i.status}${i.progress}` : i.id)));
    if (!pinned) return;
    void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
  });

  async function send(text = draft) {
    if (!text.trim() || (session.running && !session.asking)) return;
    draft = '';
    pinned = true;
    await session.send(text);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  async function saveKey() {
    keyError = '';
    savingKey = true;
    try {
      await saveApiKey(key);
      key = '';
      await session.refreshSignIn();
    } catch (e) {
      keyError = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
    } finally {
      savingKey = false;
    }
  }

  const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

  function usageText(i: Extract<Item, { kind: 'done' }>) {
    const u = i.usage;
    if (!u.requests) return '';
    const read = u.input + u.cacheRead + u.cacheWrite;
    return `${u.requests} request${u.requests > 1 ? 's' : ''} · ${tokens(read)} tokens read${u.cacheRead ? ` (${tokens(u.cacheRead)} cached)` : ''} · ${tokens(u.output)} written`;
  }
</script>

<div class="assistant">
  <div class="bar">
    <label class="plan-first" title="Show a plan and wait for your go-ahead before the assistant changes the edit">
      <input type="checkbox" bind:checked={assistantSettings.askFirst} />
      <span>Plan first</span>
    </label>
    <div class="bar-actions">
      {#if onsettings}
        <button class="btn btn-ghost btn-sm icon-btn" onclick={onsettings} aria-label="Assistant settings" title="Assistant settings">
          <Icon name="settings" size={15} />
        </button>
      {/if}
      <button class="btn btn-ghost btn-sm" onclick={() => session.clear()} disabled={session.running || !session.items.length}>
        <Icon name="plus" size={14} /> New chat
      </button>
    </div>
  </div>

  <div class="list" bind:this={list} {onscroll} aria-live="polite">
    {#if code && connection?.ready && code.authMethod !== 'claude.ai'}
      <div class="notice info" role="status">
        <Icon name="info" size={14} />
        <span>Claude Code is signed in with a Console account or API key, not a Claude plan, so requests are billed to that account.</span>
      </div>
    {/if}
    {#if signedOut && connection?.engine === 'claudeCode'}
      <div class="sign-in">
        <strong><Icon name="sparkles" size={16} /> Connect the assistant to your Claude plan</strong>
        {#if !code?.installed}
          <p>
            The assistant runs on your Claude plan (Pro, Max, Team…) through Claude Code. Install Claude Code from
            claude.com/claude-code, sign in with your Claude account, then check again.
          </p>
        {:else}
          <p>
            Claude Code is installed but not signed in. In a terminal, run <code>claude</code> and type <code>/login</code> to
            sign in with your Claude account. Then check again.
          </p>
          {#if code.problem}<p class="hint">{code.problem}</p>{/if}
        {/if}
        <button class="btn btn-ghost btn-sm" onclick={() => session.refreshSignIn()}>I've signed in, check again</button>
        {#if onsettings}
          <button class="btn btn-ghost btn-sm" onclick={onsettings}>Use a Claude Console account instead</button>
        {/if}
      </div>
    {:else if signedOut}
      <div class="sign-in">
        <strong><Icon name="sparkles" size={16} /> Connect the assistant to Claude</strong>
        <p>
          The easiest way: in a terminal, run <code>ant auth login</code> and sign in with your Claude Console account in the
          browser, then come back here. No <code>ant</code> yet? Get it from github.com/anthropics/anthropic-cli/releases, or run
          <code>go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest</code>.
        </p>
        <p>Or paste an API key from console.anthropic.com. It is kept in Windows Credential Manager, not in a file.</p>
        <form
          class="key"
          onsubmit={(e) => {
            e.preventDefault();
            void saveKey();
          }}
        >
          <input class="text" type="password" placeholder="sk-ant-…" autocomplete="off" spellcheck="false" bind:value={key} />
          <button class="btn btn-sm" type="submit" disabled={!key.trim() || savingKey}>Save</button>
        </form>
        {#if keyError}<p class="error-text">{keyError}</p>{/if}
        <button class="btn btn-ghost btn-sm" onclick={() => session.refreshSignIn()}>I've signed in, check again</button>
        {#if connection?.console?.antProblem}<p class="hint">ant: {connection.console.antProblem}</p>{/if}
      </div>
    {:else if !session.items.length}
      <div class="empty">
        <span class="spark"><Icon name="sparkles" size={22} /></span>
        <strong>Tell it what to change</strong>
        <p>It looks at your footage, listens to the speech, and edits the timeline. One Ctrl+Z takes back everything it did for a request.</p>
        {#if payer}<p class="hint">{payer}</p>{/if}
        {#if suggestions.length}
          <div class="chips">
            {#each suggestions as s (s)}
              <button class="chip" onclick={() => send(s)}>{s}</button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    {#each session.items as item (item.id)}
      {#if item.kind === 'user'}
        <div class="user">{item.text}</div>
      {:else if item.kind === 'text'}
        <div class="claude">{item.text}</div>
      {:else if item.kind === 'update'}
        <div class="update">{item.text}</div>
      {:else if item.kind === 'step'}
        <div class="step {item.status}">
          <span class="mark">
            {#if item.status === 'running'}<span class="spinner"></span>
            {:else if item.status === 'done'}<Icon name="check" size={13} />
            {:else if item.status === 'error'}<Icon name="alert" size={13} />
            {:else}<Icon name="stop" size={11} />{/if}
          </span>
          <div class="step-body">
            <span class="step-label">{item.label}</span>
            {#if item.status === 'running' && item.progress}<span class="step-note">{item.progress}</span>
            {:else if item.note}<span class="step-note">{item.note}</span>{/if}
            {#each item.images ?? [] as src, n (n)}
              <button class="thumb" onclick={() => (enlarged = src)} aria-label="Show the frames larger">
                <img {src} alt="Frames the assistant looked at" />
              </button>
            {/each}
          </div>
        </div>
      {:else if item.kind === 'ask'}
        <div class="ask" class:open={item.open}>
          <span class="ask-kind">{item.question.kind === 'plan' ? 'Plan' : item.question.kind === 'confirm' ? 'Confirm' : 'Question'}</span>
          <strong>{item.question.title}</strong>
          {#if item.question.body}<p>{item.question.body}</p>{/if}
          {#if item.question.steps?.length}
            <ol>
              {#each item.question.steps as step, n (n)}<li>{step}</li>{/each}
            </ol>
          {/if}
          {#if item.open}
            <div class="ask-actions">
              {#if item.question.kind === 'question'}
                {#each item.question.options ?? [] as option (option)}
                  <button class="btn btn-sm" onclick={() => session.answer({ choice: 'option', option })}>{option}</button>
                {/each}
              {:else}
                <button class="btn btn-primary btn-sm" onclick={() => session.answer({ choice: 'yes' })}>{item.question.yes ?? 'Yes'}</button>
                <button class="btn btn-sm" onclick={() => session.answer({ choice: 'no' })}>{item.question.kind === 'plan' ? 'Not this' : 'No'}</button>
              {/if}
            </div>
            <span class="hint">{item.question.kind === 'plan' ? 'Or write below what to change in the plan.' : 'Or write your answer below.'}</span>
          {:else if item.answer}
            <span class="answered"><Icon name="check" size={12} /> {item.answer}</span>
          {/if}
        </div>
      {:else if item.kind === 'notice'}
        <div class="notice {item.tone}" role={item.tone === 'error' ? 'alert' : 'status'}>
          <Icon name={item.tone === 'error' ? 'alert' : 'info'} size={14} />
          <span>{item.text}</span>
        </div>
      {:else if item.kind === 'done'}
        <div class="done">
          <span>{item.stopped ? 'Stopped.' : ''} {item.changed ? 'The edit was changed.' : 'The edit is unchanged.'}</span>
          {#if item.undo && item.undo.can()}
            <button class="btn btn-ghost btn-sm" onclick={() => item.undo?.run()}><Icon name="undo" size={13} /> Undo</button>
          {/if}
          {#if usageText(item)}<span class="usage num">{usageText(item)}</span>{/if}
          {#if item.plan}<span class="usage num">{item.plan}</span>{/if}
        </div>
      {/if}
    {/each}

    {#if session.running && session.waiting}
      <div class="working"><span class="spinner"></span> Thinking…</div>
    {/if}
  </div>

  <div class="composer" class:asking={session.asking}>
    <textarea
      bind:this={input}
      bind:value={draft}
      {onkeydown}
      rows="2"
      placeholder={session.asking ? 'Type your answer…' : session.running ? 'Working on it…' : 'Ask for an edit, such as "cut the long pauses"'}
      disabled={signedOut || (session.running && !session.asking)}
      aria-label="Message to the assistant"
    ></textarea>
    {#if session.running && !session.asking}
      <button class="btn btn-sm stop" onclick={() => session.stop()}><Icon name="stop" size={12} /> Stop</button>
    {:else}
      <button class="btn btn-primary btn-sm send" onclick={() => send()} disabled={!draft.trim() || signedOut} aria-label="Send">
        <Icon name="send" size={14} />
      </button>
    {/if}
  </div>
  {#if session.running && session.asking}
    <button class="btn btn-ghost btn-sm stop-under" onclick={() => session.stop()}><Icon name="stop" size={11} /> Stop</button>
  {/if}
</div>

{#if enlarged}
  <div class="lightbox" role="presentation" onclick={() => (enlarged = null)} onkeydown={(e) => e.key === 'Escape' && (enlarged = null)}>
    <img src={enlarged} alt="Frames the assistant looked at" />
  </div>
{/if}

<style>
  .assistant {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    min-height: 0;
  }

  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .bar-actions {
    display: flex;
    gap: 2px;
  }
  .icon-btn {
    width: 30px;
    padding: 0;
  }
  .plan-first {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
  }
  .plan-first input {
    accent-color: var(--accent);
  }

  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 2px 4px 6px 0;
  }

  .empty,
  .sign-in {
    display: grid;
    gap: 9px;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
    font-size: 13px;
    color: var(--muted);
  }
  .empty {
    justify-items: center;
    text-align: center;
    margin-top: 10px;
  }
  .empty strong,
  .sign-in strong {
    color: var(--ink);
    font-size: 14px;
  }
  .sign-in strong {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .sign-in strong :global(.icon),
  .spark {
    color: var(--accent);
  }
  .spark {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 12px;
    background: var(--accent-soft);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin-top: 4px;
  }
  .chip {
    padding: 6px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink);
    font: 500 12.5px/1.2 var(--font);
    cursor: pointer;
  }
  .chip:hover {
    border-color: var(--accent-line);
    background: var(--surface-hover);
  }
  code {
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface);
    color: var(--ink);
    font-size: 12px;
  }
  .key {
    display: flex;
    gap: 6px;
  }
  .text {
    flex: 1;
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .text:focus {
    outline: none;
    border-color: var(--accent);
  }
  .error-text {
    color: var(--danger);
  }
  .hint {
    font-size: 12px;
    color: var(--faint);
  }

  .user {
    align-self: flex-end;
    max-width: 88%;
    padding: 8px 12px;
    border-radius: 14px 14px 4px 14px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    font-size: 13.5px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .claude {
    font-size: 13.5px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .update {
    padding-left: 10px;
    border-left: 2px solid var(--line-strong);
    font-size: 12.5px;
    color: var(--muted);
    white-space: pre-wrap;
  }

  .step {
    display: flex;
    gap: 9px;
    padding: 7px 9px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel);
    font-size: 12.5px;
  }
  .mark {
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
    margin-top: 1px;
    border-radius: 50%;
    background: var(--surface);
    color: var(--muted);
  }
  .step.done .mark {
    background: var(--ok-soft);
    color: var(--ok);
  }
  .step.error .mark {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .step-body {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .step-label {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .step-note {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .step.error .step-note {
    color: var(--danger);
  }
  .thumb {
    display: block;
    margin-top: 4px;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    overflow: hidden;
    background: var(--stage);
    cursor: zoom-in;
  }
  .thumb img {
    display: block;
    width: 100%;
    max-height: 180px;
    object-fit: contain;
  }

  .ask {
    display: grid;
    gap: 7px;
    padding: 11px 12px;
    border: 1px solid var(--line-strong);
    border-radius: 12px;
    background: var(--panel);
    font-size: 13px;
  }
  .ask.open {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .ask-kind {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .ask p {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .ask ol {
    display: grid;
    gap: 4px;
    margin: 0;
    padding-left: 20px;
    color: var(--ink);
  }
  .ask-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .answered {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ok);
  }

  .notice {
    display: flex;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--surface);
    font-size: 12.5px;
    color: var(--muted);
  }
  .notice.error {
    background: var(--danger-soft);
    color: var(--ink);
  }
  .notice.error :global(.icon) {
    color: var(--danger);
  }
  .notice :global(.icon) {
    margin-top: 1px;
  }

  .done {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    padding-top: 4px;
    border-top: 1px dashed var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .usage {
    flex-basis: 100%;
    font-size: 11.5px;
    color: var(--faint);
  }

  .working {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .spinner {
    width: 11px;
    height: 11px;
    border: 2px solid var(--line-strong);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation-duration: 2.4s;
    }
  }

  .composer {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 6px;
    padding: 6px;
    border: 1px solid var(--line-strong);
    border-radius: 12px;
    background: var(--surface);
  }
  .composer:focus-within,
  .composer.asking {
    border-color: var(--accent);
  }
  textarea {
    flex: 1;
    min-width: 0;
    max-height: 140px;
    padding: 4px 6px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 13.5px;
    line-height: 1.4;
    resize: none;
    field-sizing: content;
  }
  textarea:focus {
    outline: none;
  }
  textarea:disabled {
    opacity: 0.6;
  }
  .send {
    width: 32px;
    padding: 0;
  }
  .stop-under {
    align-self: flex-start;
    margin-top: -6px;
  }

  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: center;
    padding: 32px;
    background: rgb(5 5 7 / 0.86);
    cursor: zoom-out;
  }
  .lightbox img {
    max-width: 100%;
    max-height: 100%;
    border-radius: 10px;
    box-shadow: 0 20px 60px rgb(0 0 0 / 0.5);
  }
</style>
