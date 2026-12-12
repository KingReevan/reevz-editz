// The shapes of tool inputs, written as JSON Schema (what Claude is shown), and a check that an
// input has that shape before a tool runs. Claude's tool inputs stream in as they are written, so
// one cut off or garbled arrives here as it is: it must be checked, not trusted.
//
// Only the parts of JSON Schema the tools use are here.

export type Schema = ObjectSchema | ArraySchema | StringSchema | NumberSchema | BooleanSchema;

export interface ObjectSchema {
  type: 'object';
  properties: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  description?: string;
}

export interface ArraySchema {
  type: 'array';
  items: Schema;
  minItems?: number;
  maxItems?: number;
  description?: string;
}

export interface StringSchema {
  type: 'string';
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  description?: string;
}

export interface NumberSchema {
  type: 'number' | 'integer';
  minimum?: number;
  maximum?: number;
  description?: string;
}

export interface BooleanSchema {
  type: 'boolean';
  description?: string;
}

/** The first way `value` doesn't fit `schema`, or null when it fits. */
export function check(schema: Schema, value: unknown, at = 'input'): string | null {
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${at} should be an object`;
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (record[key] === undefined) return `${at}.${key} is missing`;
      }
      for (const [key, v] of Object.entries(record)) {
        const inner = schema.properties[key];
        if (!inner) {
          if (schema.additionalProperties === false) return `${at}.${key} isn't one of this tool's inputs`;
          continue;
        }
        if (v === undefined || (v === null && !schema.required?.includes(key))) continue;
        const problem = check(inner, v, `${at}.${key}`);
        if (problem) return problem;
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(value)) return `${at} should be a list`;
      if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} needs at least ${schema.minItems} item(s)`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} can have at most ${schema.maxItems} items`;
      for (let i = 0; i < value.length; i++) {
        const problem = check(schema.items, value[i], `${at}[${i}]`);
        if (problem) return problem;
      }
      return null;
    }
    case 'string': {
      if (typeof value !== 'string') return `${at} should be text`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} should be one of ${schema.enum.map((x) => JSON.stringify(x)).join(', ')}`;
      if (schema.minLength !== undefined && value.length < schema.minLength) return `${at} is too short`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} is too long (at most ${schema.maxLength} characters)`;
      return null;
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${at} should be a number`;
      if (schema.type === 'integer' && !Number.isInteger(value)) return `${at} should be a whole number`;
      if (schema.minimum !== undefined && value < schema.minimum) return `${at} should be at least ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum) return `${at} should be at most ${schema.maximum}`;
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${at} should be true or false`;
  }
}
