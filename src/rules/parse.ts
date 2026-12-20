// Rules people already wrote for their AI tools, read as plain Markdown: list items and short
// paragraphs are rules, headings are their topics, code blocks belong to the rule above them.

export interface Rule {
  text: string;
  topic: string;
  source: string;
  line: number;
  // where it applies: from a nested CLAUDE.md, or the globs of a .cursor/rules file
  applies?: string[];
}

const SKIP_TOPIC = /^(table of contents|contents|содержание|links|ссылки)$/i;

export function parseRules(text: string, source: string, applies?: string[]): Rule[] {
  const rules: Rule[] = [];
  let topic = '';
  let inCode = false;
  let current: Rule | null = null;
  let body = text;
  // .mdc and some AGENTS.md files start with frontmatter
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  let offset = 0;
  if (front) {
    body = text.slice(front[0].length);
    offset = front[0].split('\n').length - 1;
    const globs = /^globs:\s*(.+)$/m.exec(front[1])?.[1];
    if (globs && !applies) {
      const list = globs
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((g) => g.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
      if (list.length) applies = list;
    }
  }
  const lines = body.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      if (current) current.text += `\n${line.trim()}`;
      return;
    }
    if (inCode) {
      if (current && current.text.length < 1500) current.text += `\n${line}`;
      return;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      topic = heading[1].replace(/[*_`]/g, '').trim();
      current = null;
      return;
    }
    if (SKIP_TOPIC.test(topic)) return;
    // CLAUDE.md often only pulls in another file: @AGENTS.md
    if (/^@[\w./-]+$/.test(line.trim())) return;
    const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (item) {
      // a nested item adds to its parent rule instead of standing alone
      if (item[1].length >= 2 && current) {
        current.text += `\n- ${item[2].trim()}`;
        return;
      }
      current = { text: item[2].trim(), topic, source, line: i + 1 + offset, ...(applies ? { applies } : {}) };
      rules.push(current);
      return;
    }
    if (!line.trim()) {
      current = null;
      return;
    }
    if (current) {
      current.text += ` ${line.trim()}`;
      return;
    }
    // a short paragraph that reads like an instruction is a rule too; long prose is context
    if (line.length <= 300 && !/^[>|<!]/.test(line.trim())) {
      current = { text: line.trim(), topic, source, line: i + 1 + offset, ...(applies ? { applies } : {}) };
      rules.push(current);
    }
  });
  return rules.filter((r) => r.text.replace(/[`*_]/g, '').trim().length >= 8);
}

const NEG = /\b(never|don't|do not|avoid|no|not|without|не|нельзя|никогда|запрещено|без)\b/giu;

// "Use pnpm" and "use pnpm, not npm." are the same rule; the words decide, not the punctuation
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(NEG, ' ')
    .split(/[^\p{L}\d]+/u)
    .filter((w) => w.length > 2);
}

export function similarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / (x.size + y.size - common);
}

export const negated = (text: string) => new RegExp(NEG.source, 'iu').test(text);
