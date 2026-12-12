// Opens Settings at one section from anywhere in the app, such as the assistant's panel.
const EVENT = 'reevz:open-settings';

export function openSettings(section: string) {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: section }));
}

/** Calls `fn` with the section whenever something asks for Settings. Returns the way to stop. */
export function onOpenSettings(fn: (section: string) => void): () => void {
  const listener = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
