// SPDX-License-Identifier: AGPL-3.0-only
// Some names in what agents send are chosen on the monitored side: whoever makes a container
// writes its labels, whoever is root there an account's name. One that is too long, or that holds a
// character PostgreSQL doesn't keep, costs itself and never the whole report: else a server could be
// made to go silent with a name (ADR-355).

type Schema = {
  type?: string;
  maxLength?: number;
  pattern?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
};

/** JSON without zero characters, which it writes as \u0000. */
export function withoutZeros(json: string): string {
  return json.includes('\\u0000')
    ? json.replace(/(?<!\\)((?:\\\\)*)\\u0000/g, (_, before: string) => `${before}\\ufffd`)
    : json;
}

/**
 * Cuts each free text to what its schema allows, in place. A text with a pattern is a word of the
 * agent's own, and stays as it is.
 */
export function fit(schema: Schema, value: unknown): unknown {
  if (typeof value === 'string') {
    const max = schema.maxLength;
    if (schema.type !== 'string' || schema.pattern || !max || value.length <= max) return value;
    const letters = Array.from(value);
    return letters.length <= max ? value : `${letters.slice(0, max - 1).join('')}…`;
  }
  if (Array.isArray(value)) {
    const items = (schema.anyOf?.find((s) => s.type === 'array') ?? schema).items;
    if (items) value.forEach((v, i) => (value[i] = fit(items, v)));
  } else if (value && typeof value === 'object' && schema.properties) {
    const at = value as Record<string, unknown>;
    for (const [key, s] of Object.entries(schema.properties))
      if (Object.hasOwn(at, key)) at[key] = fit(s, at[key]);
  }
  return value;
}
