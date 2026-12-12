/**
 * A check of a value against analyzer-session.schema.json. Core's schemaProblems only reads schemas registered in
 * packages/core, and this one is not registered yet; this local check covers the keywords the schema uses and is
 * replaced by schemaProblems(value, 'analyzer-session.schema.json') once core registers it. An unknown keyword throws,
 * so the schema can never silently go unchecked.
 */
import schema from './analyzer-session.schema.json';

type Schema = Record<string, unknown>;

const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description']);
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');
const at = (path: string) => path || '(root)';

/** Problems found in `value` against the analyzer-session schema (empty when valid). */
export function sessionProblems(value: unknown): string[] {
  const out: string[] = [];
  check(value, schema as Schema, '', out);
  return out;
}

function check(v: unknown, s: Schema, path: string, out: string[]): void {
  for (const [k, rule] of Object.entries(s)) {
    if (ANNOTATIONS.has(k)) continue;
    switch (k) {
      case 'type': {
        const types = Array.isArray(rule) ? (rule as string[]) : [rule as string];
        if (!types.some((t) => isType(v, t))) out.push(`${at(path)}: expected ${types.join(' or ')}`);
        break;
      }
      case 'const':
        if (v !== rule) out.push(`${at(path)}: expected ${JSON.stringify(rule)}`);
        break;
      case 'enum':
        if (!(rule as unknown[]).includes(v)) out.push(`${at(path)}: not one of ${JSON.stringify(rule)}`);
        break;
      case 'pattern':
        if (typeof v === 'string' && !new RegExp(rule as string, 'u').test(v)) out.push(`${at(path)}: "${v}" does not match ${rule}`);
        break;
      case 'minimum':
        if (typeof v === 'number' && v < (rule as number)) out.push(`${at(path)}: below ${rule}`);
        break;
      case 'maximum':
        if (typeof v === 'number' && v > (rule as number)) out.push(`${at(path)}: above ${rule}`);
        break;
      case 'minItems':
        if (Array.isArray(v) && v.length < (rule as number)) out.push(`${at(path)}: fewer than ${rule} items`);
        break;
      case 'items':
        if (Array.isArray(v)) v.forEach((item, i) => check(item, rule as Schema, `${path}[${i}]`, out));
        break;
      case 'required':
        if (isType(v, 'object')) for (const r of rule as string[]) if (!(r in (v as object))) out.push(`${at(path)}: missing ${r}`);
        break;
      case 'properties':
        if (isType(v, 'object'))
          for (const [p, sub] of Object.entries(rule as Record<string, Schema>))
            if (p in (v as object)) check((v as Record<string, unknown>)[p], sub, `${path}/${p}`, out);
        break;
      case 'additionalProperties':
        if (rule === false && isType(v, 'object')) {
          const known = new Set(Object.keys((s.properties as object | undefined) ?? {}));
          for (const p of Object.keys(v as object)) if (!known.has(p)) out.push(`${at(path)}: unexpected ${p}`);
        }
        break;
      default:
        throw new Error(`Schema keyword ${k} is not supported by the session check`);
    }
  }
}
