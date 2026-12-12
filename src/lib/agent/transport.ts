// How the assistant reaches Claude. Anthropic's SDK runs here, in the window, but its requests go
// through Rust (src-tauri/src/assistant/proxy.rs): Rust adds the API key or sign-in token and
// streams the answer back. So the key never reaches this page, and the page's security policy
// can keep blocking every other site.
import Anthropic from '@anthropic-ai/sdk';
import { Channel, invoke } from '@tauri-apps/api/core';
import { errorMessage, isAppError } from '$lib/core/errors';

type ProxyEvent = { type: 'head'; status: number; headers: [string, string][] } | { type: 'chunk'; text: string };

/** Stands in for the credential the SDK insists on; Rust replaces it with the real one. */
const PLACEHOLDER_KEY = 'added-by-reevz-editz';

/** The SDK's `fetch`: sends the request through Rust and answers with its streamed reply. */
export async function assistantFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.origin !== 'https://api.anthropic.com') throw new TypeError(`The assistant only talks to the Claude API, not ${url.origin}.`);
  const headers: [string, string][] = [];
  new Headers(init.headers).forEach((value, name) => headers.push([name, value]));
  const body = typeof init.body === 'string' ? init.body : init.body == null ? null : await new Response(init.body).text();

  const id = crypto.randomUUID();
  const signal = init.signal;
  if (signal?.aborted) throw abortError();

  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const bodyStream = new ReadableStream<Uint8Array>({
    start: (c) => void (stream = c),
    cancel: () => void invoke('cancel_job', { id }).catch(() => {}),
  });

  return new Promise<Response>((resolve, reject) => {
    let answered = false;
    let finished = false;
    const fail = (e: unknown) => {
      if (finished) return;
      finished = true;
      if (answered) stream.error(e);
      else reject(e);
    };
    const onAbort = () => {
      void invoke('cancel_job', { id }).catch(() => {});
      fail(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const channel = new Channel<ProxyEvent>();
    channel.onmessage = (event) => {
      if (finished) return;
      if (event.type === 'head') {
        answered = true;
        resolve(new Response(bodyStream, { status: event.status, headers: event.headers }));
      } else if (answered) {
        stream.enqueue(encoder.encode(event.text));
      }
    };

    invoke('assistant_fetch', { requestId: id, method: init.method ?? 'GET', path: url.pathname + url.search, headers, body, onEvent: channel })
      .then(() => {
        signal?.removeEventListener('abort', onAbort);
        if (finished) return;
        finished = true;
        if (answered) stream.close();
        else reject(new TypeError('Claude sent no answer.'));
      })
      .catch((e) => {
        signal?.removeEventListener('abort', onAbort);
        if (isAppError(e) && e.kind === 'noCredentials' && !answered) {
          // As the API would answer an unknown key, so the SDK stops instead of retrying.
          finished = true;
          resolve(errorResponse(401, 'authentication_error', e.message));
          return;
        }
        if (isAppError(e) && e.kind === 'cancelled') return fail(abortError());
        // A network failure: the SDK retries these.
        fail(new TypeError(errorMessage(e)));
      });
  });
}

function abortError() {
  return new DOMException('The request was stopped.', 'AbortError');
}

function errorResponse(status: number, type: string, message: string) {
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let client: Anthropic | null = null;

/** The SDK, set up to send everything through Rust. */
export function claude(): Anthropic {
  client ??= new Anthropic({
    apiKey: PLACEHOLDER_KEY,
    // Safe here: the page holds only the placeholder above, never the real key.
    dangerouslyAllowBrowser: true,
    fetch: assistantFetch,
    maxRetries: 3,
  });
  return client;
}

/** Where the assistant's credential comes from (see credentials.rs). */
export interface SignInStatus {
  source: 'saved' | 'envKey' | 'envToken' | 'ant' | 'none';
  keyEnding: string | null;
  antProblem: string | null;
}

export const signInStatus = () => invoke<SignInStatus>('assistant_sign_in_status');
export const saveApiKey = (key: string) => invoke<void>('assistant_save_key', { key });
export const clearApiKey = () => invoke<void>('assistant_clear_key');
