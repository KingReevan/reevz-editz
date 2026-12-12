// What the assistant's tools look like. Each feature that can be edited by the assistant gives
// it a list of these (Edit video's are in src/features/edit-video/assistant/tools.ts).
import type { ObjectSchema } from './schema.ts';

/** A picture handed back to Claude, such as a grid of frames. */
export interface ToolImage {
  /** JPEG, base64 (no `data:` prefix). */
  data: string;
}

export interface ToolOutput {
  /** What Claude reads. */
  text: string;
  images?: ToolImage[];
  /** True when the tool couldn't do what was asked; `text` says why. */
  error?: boolean;
  /** One line for the person, under the step: what came of it. */
  note?: string;
}

/**
 * - look: reads the edit or the files, and changes nothing.
 * - edit: changes the edit. When the person wants to approve a plan first, these wait for one.
 * - ask: waits for the person (a question, a plan, a confirmation).
 * - other: anything else (remembering a preference, moving the playhead).
 */
export type ToolKind = 'look' | 'edit' | 'ask' | 'other';

/** Something the assistant asks the person, shown as a card in the panel. */
export interface Question {
  kind: 'plan' | 'question' | 'confirm';
  title: string;
  body?: string;
  /** A plan's steps. */
  steps?: string[];
  /** Answers to pick from; the person can also write their own. */
  options?: string[];
  /** The button that says yes, for a plan or a confirmation ("Go ahead", "Export"). */
  yes?: string;
}

export type Answer = { choice: 'yes' } | { choice: 'no' } | { choice: 'option'; option: string } | { choice: 'text'; text: string };

export interface ToolContext {
  signal: AbortSignal;
  /** Shows how far a slow tool has got, on its step ("Listening… 40%"). */
  progress(text: string): void;
  /** Shows the person a question and waits for their answer. */
  ask(question: Question): Promise<Answer>;
  /** Whether the person approved a plan for the request being worked on. */
  planApproved: boolean;
}

export interface AgentTool<I = any> {
  name: string;
  /** What Claude is told the tool does and when to use it. */
  description: string;
  input_schema: ObjectSchema;
  kind: ToolKind;
  /** The step's line in the panel, such as "Cut at 12.4 s". */
  label(input: I): string;
  run(input: I, ctx: ToolContext): Promise<ToolOutput>;
}
