// CSS rules by selector, for getStyle('css:<selector>', property).
//
// Each selector is looked up as written in a rule (".c-green"), not matched against elements. A property's
// value is the one the cascade picks among rules with that exact selector: an !important declaration over
// a plain one, else the later one. At-rules (@font-face, @media, ...) are skipped.

/** Splits `text` at `separator` outside quotes and parentheses. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function normalizeSelector(selector: string): string {
  return selector.trim().replace(/\s+/g, ' ');
}

interface Declaration {
  value: string;
  important: boolean;
}

export class StyleSheet {
  private readonly rules = new Map<string, Map<string, Declaration>>();

  /** Rules from CSS texts, in the order they apply (later ones override earlier ones). */
  constructor(texts: readonly string[] = []) {
    for (const text of texts) this.add(text);
  }

  /** The value of `property` (case ignored) in the rules for `selector`, without !important. */
  get(selector: string, property: string): string | undefined {
    return this.rules.get(normalizeSelector(selector))?.get(property.trim().toLowerCase())?.value;
  }

  private add(css: string): void {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const prelude = text.slice(i, open).trim();
      const close = this.blockEnd(text, open);
      if (!prelude.startsWith('@')) this.addRule(prelude, text.slice(open + 1, close));
      i = close + 1;
    }
  }

  /** Index of the "}" that closes the block opened at `open` (or the text's end). */
  private blockEnd(text: string, open: number): number {
    let depth = 0;
    let quote = '';
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return i;
    }
    return text.length;
  }

  private addRule(selectors: string, body: string): void {
    const declarations: [string, Declaration][] = [];
    for (const d of splitTopLevel(body, ';')) {
      const colon = d.indexOf(':');
      if (colon < 0) continue;
      const property = d.slice(0, colon).trim().toLowerCase();
      let value = d.slice(colon + 1).trim();
      const important = /!\s*important$/i.test(value);
      if (important) value = value.replace(/\s*!\s*important$/i, '');
      if (property) declarations.push([property, { value, important }]);
    }
    for (const s of splitTopLevel(selectors, ',')) {
      const selector = normalizeSelector(s);
      if (!selector) continue;
      let props = this.rules.get(selector);
      if (!props) this.rules.set(selector, (props = new Map<string, Declaration>()));
      for (const [property, declaration] of declarations) {
        if (props.get(property)?.important && !declaration.important) continue;
        props.set(property, declaration);
      }
    }
  }
}
