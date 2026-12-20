// Terminal output speaks the reader's language; JSON stays English for scripts and agents.

export type Lang = 'en' | 'ru';
let current: Lang = 'en';

export function detectLang(flag?: string): Lang {
  const pick = (s?: string) => (s && /^ru\b|^ru[-_]/i.test(s) ? 'ru' : s && /^en\b|^en[-_]/i.test(s) ? 'en' : undefined);
  return (
    pick(flag) ??
    pick(process.env.MEMORY_PROJECT_LANG) ??
    pick(process.env.LC_ALL) ??
    pick(process.env.LANG) ??
    pick(Intl.DateTimeFormat().resolvedOptions().locale) ??
    'en'
  );
}

export const setLang = (l: Lang) => (current = l);

const RU: Record<string, string> = {
  files: 'файлов',
  'source files': 'файлов кода',
  commits: 'коммитов',
  Knowledge: 'Знания',
  Product: 'Продукт',
  Data: 'Данные',
  decisions: 'решений',
  'rejected attempts': 'отвергнутых попыток',
  expired: 'просрочено',
  'due soon': 'скоро срок',
  pages: 'страниц',
  endpoints: 'эндпоинтов и действий',
  tables: 'таблиц',
  'personal data': 'персональные данные',
  secrets: 'секреты',
  'Not found / limits': 'Не найдено / ограничения',
  'scanned in': 'просканировано за',
  'no git': 'нет git',
  'nothing found': 'ничего не найдено',
  'Graph saved to': 'Граф сохранён в',
  'Graph is open at': 'Граф открыт на',
  'Ctrl+C to stop': 'Ctrl+C — остановить',
  'No TODOs with a deadline or a condition.': 'TODO со сроком или условием нет.',
  'TODOs with a deadline or a condition': 'TODO со сроком или условием',
};

export function t(text: string): string {
  return current === 'ru' ? (RU[text] ?? text) : text;
}
