// Runs one tool call for either engine (the API loop in loop.ts, or Claude Code in
// claudeCode.ts): checks the input, keeps edits waiting for an approved plan when the person
// wants one, shows the step in the panel, and turns failures into results Claude can read.
import { check } from './schema.ts';
import type { AgentEvent, StepStatus } from './loop.ts';
import type { AgentTool, Answer, Question, ToolContext, ToolOutput } from './types.ts';

export interface ToolRun {
  signal: AbortSignal;
  onEvent(e: AgentEvent): void;
  ask(question: Question, signal: AbortSignal): Promise<Answer>;
  askFirst(): boolean;
  /** Whether the person approved a plan for this message; set when they do. */
  plan: { approved: boolean };
}

/** Runs call `id` of tool `name` with `input`. Never throws. */
export async function runTool(tools: readonly AgentTool[], id: string, name: string, input: unknown, run: ToolRun): Promise<ToolOutput> {
  const emit = run.onEvent;
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { text: `There is no tool called ${name}.`, error: true };
  const problem = check(tool.input_schema, input);
  if (problem) {
    // Handed back as it came, so Claude can see what went wrong and send it again.
    return { text: JSON.stringify({ INVALID_INPUT: problem, received: input }), error: true };
  }
  let label = tool.name;
  try {
    label = tool.label(input);
  } catch {
    // A label is only for show.
  }
  if (tool.kind === 'edit' && run.askFirst() && !run.plan.approved) {
    return {
      text: 'Not done: the user approves a plan before the edit is changed. Call propose_plan with the steps you will take, then make the changes once it is approved.',
      error: true,
    };
  }
  if (run.signal.aborted) return { text: 'Stopped by the user before this ran.', error: true };

  emit({ type: 'step', id, tool: name, label, status: 'running' });
  const ctx: ToolContext = {
    signal: run.signal,
    progress: (text) => emit({ type: 'step', id, tool: name, label, status: 'running', progress: text }),
    ask: (q) => run.ask(q, run.signal),
    get planApproved() {
      return run.plan.approved;
    },
    set planApproved(v: boolean) {
      run.plan.approved = v;
    },
  };
  let out: ToolOutput;
  try {
    out = await tool.run(input, ctx);
  } catch (e) {
    out = run.signal.aborted ? { text: 'Stopped by the user.', error: true } : { text: errorText(e), error: true };
  }
  const status: StepStatus = run.signal.aborted ? 'stopped' : out.error ? 'error' : 'done';
  const images = out.images?.map((img) => `data:image/jpeg;base64,${img.data}`);
  emit({ type: 'step', id, tool: name, label, status, note: out.note ?? (out.error ? out.text : undefined), images });
  return out;
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string') return (e as { message: string }).message;
  return typeof e === 'string' ? e : 'Something went wrong.';
}
