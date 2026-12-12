<script lang="ts">
  // Settings › AI assistant: how it reaches Claude (Claude Code on the person's plan, or the
  // Claude API), how hard it thinks, whether it shows a plan first, the speech model it hears
  // with, and the preferences it remembers.
  import { claudeCodeStatus, type ClaudeCodeStatus } from '$lib/agent/claudeCode';
  import { assistantSettings, MEMORY_LIMIT, type Engine } from '$lib/agent/settings.svelte';
  import { clearApiKey, saveApiKey, signInStatus, type SignInStatus } from '$lib/agent/transport';
  import type { Effort } from '$lib/agent/model';
  import { errorMessage } from '$lib/core/errors';
  import { baseName, pickFile } from '$lib/core/files';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Toggle from '$lib/ui/Toggle.svelte';

  let status = $state<SignInStatus | null>(null);
  let code = $state<ClaudeCodeStatus | null>(null);
  let checkingCode = $state(false);

  const engines: { id: Engine; name: string; about: string }[] = [
    {
      id: 'claudeCode',
      name: 'Claude Code (your plan)',
      about: 'Runs on your Claude plan (Pro, Max, Team…) through the Claude Code app on this computer. It uses your plan’s usage, not an API bill.',
    },
    {
      id: 'console',
      name: 'Claude Console',
      about: 'Uses the Claude API with a Console sign-in or API key. Requests are billed to that Console account.',
    },
  ];
  const models = [
    ['', 'Claude Code’s choice'],
    ['opus', 'Opus (most capable)'],
    ['sonnet', 'Sonnet (faster)'],
  ];

  const codeText = $derived.by(() => {
    if (!code) return checkingCode ? 'Checking…' : '';
    if (!code.installed) return 'Claude Code isn’t installed';
    if (!code.loggedIn) return `Claude Code ${code.version ?? ''} is installed but not signed in`.replace('  ', ' ');
    if (code.authMethod === 'claude.ai') return `Signed in with your Claude${code.plan ? ` ${code.plan.charAt(0).toUpperCase()}${code.plan.slice(1)}` : ''} plan`;
    return 'Signed in with a Console account or API key: billed to that account';
  });

  async function refreshCode() {
    checkingCode = true;
    try {
      code = await claudeCodeStatus();
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    } finally {
      checkingCode = false;
    }
  }
  $effect(() => {
    if (assistantSettings.engine === 'claudeCode') void refreshCode();
  });
  let key = $state('');
  let message = $state<{ text: string; tone: 'error' | 'info' } | null>(null);
  let busy = $state(false);

  const efforts: { id: Effort; name: string; about: string }[] = [
    { id: 'low', name: 'Low', about: 'Quickest and cheapest. Fine for simple, clear edits.' },
    { id: 'medium', name: 'Medium', about: 'The usual choice: careful enough for most edits.' },
    { id: 'high', name: 'High', about: 'Thinks longer. For long videos and edits with many steps.' },
    { id: 'xhigh', name: 'Extra high', about: 'Thinks longest, and costs the most per request.' },
  ];

  const languages = [
    ['auto', 'Work it out'],
    ['en', 'English'],
    ['hi', 'Hindi'],
    ['es', 'Spanish'],
    ['fr', 'French'],
    ['de', 'German'],
    ['pt', 'Portuguese'],
    ['it', 'Italian'],
    ['ja', 'Japanese'],
    ['zh', 'Chinese'],
  ];

  const sourceText = $derived.by(() => {
    if (!status) return 'Checking…';
    switch (status.source) {
      case 'saved':
        return `Your saved API key${status.keyEnding ? ` (ending ${status.keyEnding})` : ''}`;
      case 'envKey':
        return 'The ANTHROPIC_API_KEY environment variable';
      case 'envToken':
        return 'The ANTHROPIC_AUTH_TOKEN environment variable';
      case 'ant':
        return 'Your Claude Console sign-in (ant auth login)';
      case 'none':
        return 'Not signed in';
    }
  });

  async function refresh() {
    try {
      status = await signInStatus();
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    }
  }
  $effect(() => {
    void refresh();
  });

  async function run(action: () => Promise<void>, done: string) {
    busy = true;
    message = null;
    try {
      await action();
      message = { text: done, tone: 'info' };
      await refresh();
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    } finally {
      busy = false;
    }
  }

  async function chooseModel() {
    const path = await pickFile('Choose a whisper.cpp speech model', [{ name: 'Whisper model', extensions: ['bin'] }]);
    if (path) assistantSettings.speechModel = path;
  }
</script>

<div class="cards">
  <Card title="Connection" icon="sparkles">
    <div class="stack">
      <div class="choices" role="radiogroup" aria-label="How the assistant reaches Claude">
        {#each engines as e (e.id)}
          <button class="choice" class:on={assistantSettings.engine === e.id} role="radio" aria-checked={assistantSettings.engine === e.id} onclick={() => (assistantSettings.engine = e.id)}>
            <strong>{e.name}</strong>
            <span>{e.about}</span>
          </button>
        {/each}
      </div>
      <p class="hint">Changing this starts a new conversation in the assistant panel.</p>
      {#if assistantSettings.engine === 'claudeCode'}
        <p class="line">
          <span class="dot" class:on={code?.installed && code.loggedIn && code.authMethod === 'claude.ai'}></span><strong>{codeText}</strong>
        </p>
        {#if code && !code.installed}
          <p class="muted">Install Claude Code from claude.com/claude-code, then sign in with your Claude account.</p>
        {:else if code && !code.loggedIn}
          <p class="muted">In a terminal, run <code>claude</code> and type <code>/login</code> to sign in with your Claude account.</p>
        {/if}
        <p class="muted">
          Reevz Editz starts Claude Code with only the editor’s tools: none of its own tools for commands or files, and none of
          your Claude Code settings, hooks, plugins or MCP servers. Its conversations are kept by Claude Code, like your others.
        </p>
        <div class="row low">
          <label class="field">
            <span class="label">Model</span>
            <select class="text" bind:value={assistantSettings.codeModel}>
              {#each models as [id, name] (id)}<option value={id}>{name}</option>{/each}
            </select>
          </label>
          <button class="btn btn-sm btn-ghost" disabled={checkingCode} onclick={refreshCode}>Check again</button>
        </div>
      {/if}
    </div>
  </Card>

  {#if assistantSettings.engine === 'console'}
  <Card title="Claude Console sign-in" icon="sparkles">
    <div class="stack">
      <p class="line"><span class="dot" class:on={status && status.source !== 'none'}></span><strong>{sourceText}</strong></p>
      <p class="muted">
        The simplest way to connect: in a terminal, run <code>ant auth login</code> and sign in with your Claude Console account
        in the browser. There is no key to copy. Or paste an API key from console.anthropic.com below: it is kept in Windows
        Credential Manager, never in a file. A saved key is used before the sign-in.
      </p>
      <p class="muted">Requests are billed to that Claude Console account. Each finished request shows what it used.</p>
      <form
        class="row"
        onsubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await saveApiKey(key);
            key = '';
          }, 'Key saved.');
        }}
      >
        <input class="text" type="password" placeholder="Paste an API key (sk-ant-…)" autocomplete="off" spellcheck="false" bind:value={key} />
        <button class="btn btn-sm" type="submit" disabled={busy || !key.trim()}>Save key</button>
        {#if status?.source === 'saved'}
          <button class="btn btn-sm btn-ghost" type="button" disabled={busy} onclick={() => run(clearApiKey, 'Saved key removed.')}>
            <Icon name="trash" size={13} /> Remove
          </button>
        {/if}
        <button class="btn btn-sm btn-ghost" type="button" disabled={busy} onclick={refresh}>Check again</button>
      </form>
      {#if status?.antProblem && status.source === 'none'}<p class="hint">ant: {status.antProblem}</p>{/if}
      {#if message}
        <p class="note {message.tone}" role="status"><Icon name={message.tone === 'error' ? 'alert' : 'info'} size={14} /><span>{message.text}</span></p>
      {/if}
    </div>
  </Card>
  {/if}

  <Card title="How it works" icon="sliders">
    <div class="stack">
      <div class="field">
        <span class="label">Thinking effort</span>
        <div class="segments" role="radiogroup" aria-label="Thinking effort">
          {#each efforts as e (e.id)}
            <button
              class="segment"
              class:on={assistantSettings.effort === e.id}
              role="radio"
              aria-checked={assistantSettings.effort === e.id}
              onclick={() => (assistantSettings.effort = e.id)}>{e.name}</button
            >
          {/each}
        </div>
        <span class="hint">{efforts.find((e) => e.id === assistantSettings.effort)?.about}</span>
      </div>
      <Toggle
        bind:checked={assistantSettings.askFirst}
        label="Show a plan first"
        hint="It tells you what it will change and waits for your go-ahead. Also in the panel, as Plan first."
      />
    </div>
  </Card>

  <Card title="Hearing speech" icon="wave">
    <div class="stack">
      <p class="muted">
        To cut by what is said (the ums, a repeated take, a topic), the assistant turns speech into text on this computer with a
        whisper.cpp model. Download one, such as <code>ggml-base.en.bin</code> (English) or <code>ggml-base.bin</code> (any
        language), from huggingface.co/ggerganov/whisper.cpp, then choose it here. Bigger models hear better and take longer.
      </p>
      <div class="row">
        <span class="file" title={assistantSettings.speechModel}>{assistantSettings.speechModel ? baseName(assistantSettings.speechModel) : 'No model chosen'}</span>
        <button class="btn btn-sm" onclick={chooseModel}>Choose…</button>
        {#if assistantSettings.speechModel}
          <button class="btn btn-sm btn-ghost" onclick={() => (assistantSettings.speechModel = '')}>Clear</button>
        {/if}
      </div>
      <label class="field">
        <span class="label">Language</span>
        <select class="text" bind:value={assistantSettings.speechLanguage}>
          {#each languages as [code, name] (code)}<option value={code}>{name}</option>{/each}
        </select>
      </label>
      <Toggle
        bind:checked={assistantSettings.speechGpu}
        label="Use the graphics card"
        hint="Can be faster for long recordings. For short clips, starting on the graphics card can take longer than the work itself."
      />
    </div>
  </Card>

  <Card title="Memory" icon="layers">
    <div class="stack">
      <p class="muted">
        Lasting preferences you asked the assistant to keep, such as "keep pauses under half a second". It reads them at the
        start of every request. Up to {MEMORY_LIMIT}.
      </p>
      {#if assistantSettings.memory.length}
        <ul class="memory">
          {#each assistantSettings.memory as note, i (note)}
            <li>
              <span>{note}</span>
              <button class="btn btn-ghost btn-sm" onclick={() => assistantSettings.forget(i)} aria-label="Forget this">
                <Icon name="x" size={13} />
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="hint">Nothing yet. Tell the assistant "remember that…" to add one.</p>
      {/if}
    </div>
  </Card>
</div>

<style>
  .cards {
    display: grid;
    gap: 16px;
    max-width: 760px;
  }
  .stack {
    display: grid;
    gap: 12px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 14px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--danger);
  }
  .dot.on {
    background: var(--ok);
  }
  .muted {
    max-width: 80ch;
    font-size: 13px;
    color: var(--muted);
  }
  .hint {
    font-size: 12.5px;
    color: var(--faint);
  }
  code {
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface);
    color: var(--ink);
    font-size: 12px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .row.low {
    align-items: flex-end;
  }
  .text {
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13.5px;
  }
  .row .text {
    flex: 1 1 260px;
  }
  .text:focus {
    outline: none;
    border-color: var(--accent);
  }
  .field {
    display: grid;
    gap: 6px;
    justify-items: start;
  }
  .label {
    font-size: 13px;
    font-weight: 600;
  }
  .choices {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 8px;
  }
  .choice {
    display: grid;
    align-content: start;
    gap: 4px;
    padding: 11px 13px;
    border: 1px solid var(--line-strong);
    border-radius: 11px;
    background: var(--surface);
    color: var(--muted);
    font: 400 12.5px/1.4 var(--font);
    text-align: left;
    cursor: pointer;
  }
  .choice strong {
    color: var(--ink);
    font-size: 13.5px;
  }
  .choice.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1px var(--accent-line);
  }
  .segments {
    display: inline-flex;
    padding: 3px;
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    background: var(--surface);
  }
  .segment {
    padding: 6px 12px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
    font: 600 12.5px/1 var(--font);
    cursor: pointer;
  }
  .segment.on {
    background: var(--accent-soft);
    color: var(--ink);
    box-shadow: inset 0 0 0 1px var(--accent-line);
  }
  .file {
    flex: 1 1 200px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13.5px;
  }
  .memory {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .memory li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    font-size: 13px;
  }
  .note {
    display: flex;
    gap: 8px;
    font-size: 13px;
  }
  .note.error {
    color: var(--danger);
  }
  .note.info {
    color: var(--muted);
  }
</style>
