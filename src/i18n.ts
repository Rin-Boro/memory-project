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
  'Last change': 'Изменено',
  'not committed yet': 'ещё не закоммичено',
  'Line history': 'История строки',
  'File history': 'История файла',
  'newest first': 'новые сверху',
  'Written here': 'Написано тут',
  Decisions: 'Решения',
  'Part of': 'Часть',
  'Knows it best': 'Лучше знают',
  'What changed': 'Что изменилось',
  'since your last recap': 'с прошлого recap',
  'in the last two weeks': 'за последние две недели',
  since: 'с',
  'No commits.': 'Коммитов нет.',
  Dependencies: 'Зависимости',
  major: 'мажорное обновление',
  'Tried and taken back': 'Попробовали и откатили',
  'New notes in the code': 'Новые заметки в коде',
  'TODOs that are due': 'TODO, у которых подошёл срок',
  'Changed most': 'Менялось чаще всего',
  'Left unfinished': 'Осталось незаконченным',
  branch: 'ветка',
  'not committed': 'не закоммичено',
  'Nothing is broken.': 'Ничего не сломано.',
  'Worth a look': 'Стоит посмотреть',
  Broken: 'Сломано',
  'Nothing like that was tried before.': 'Такого раньше не пробовали.',
  'Nothing rejected or abandoned found.': 'Отвергнутого или брошенного не найдено.',
  'Tried before': 'Уже пробовали',
  'decision record': 'запись решения',
  'commit trailer': 'трейлер коммита',
  revert: 'откат',
  'abandoned branch': 'брошенная ветка',
  'Give the error text, or pipe it in.': 'Передай текст ошибки аргументом или через pipe.',
  'Nothing like it in the history.': 'В истории ничего похожего.',
  'Seen before': 'Уже встречалось',
  'A guess from matching words and files: open the commit before you trust it.':
    'Это догадка по совпадению слов и файлов: открой коммит, прежде чем доверять.',
  'These changes remove reasons someone wrote down:': 'Эти изменения удаляют причины, которые кто-то записал:',
  'the file is deleted': 'файл удаляется',
  'Fine if the reason is gone. If not, keep the comment, or say why in the commit message.':
    'Если причины больше нет — всё в порядке. Если есть — оставь комментарий или объясни в сообщении коммита.',
  'Hook written to': 'Хук записан в',
  'Hook removed from': 'Хук удалён из',
  'No rules in docs/rules yet. Start with: memory-project rules import':
    'В docs/rules пока нет правил. Начни с: memory-project rules import',
  'all projects': 'все проекты',
  rules: 'правил',
  'No rules found: no CLAUDE.md, AGENTS.md, .cursor/rules or copilot instructions.':
    'Правил не нашлось: нет CLAUDE.md, AGENTS.md, .cursor/rules и инструкций copilot.',
  'rules found': 'найдено правил',
  'after merging duplicates': 'после склейки повторов',
  'shared by all repos': 'общих для всех репо',
  'Rules every repo has were copied to each. Keep them in one place with --shared <dir>.':
    'Правила, которые есть во всех репо, скопированы в каждое. Держи их в одном месте через --shared <папка>.',
  'These rules contradict each other:': 'Эти правила противоречат друг другу:',
  'Edit them in docs/rules, then: memory-project rules sync': 'Правь их в docs/rules, потом: memory-project rules sync',
  'out of date': 'устарел',
  'up to date': 'актуален',
  'Nothing changed in the project memory.': 'В памяти проекта ничего не изменилось.',
  'No memory-project hook found.': 'Хука memory-project не найдено.',
  'replaced by': 'заменено решением',
  'via anchor': 'по якорю @decision',
  'via affects': 'по affects',
  'via link': 'по ссылке',
  'via commit': 'из коммита',
  'Nothing explains this yet.': 'Пока ничего это не объясняет.',
  'Add a WHY: comment above it, or a "Why:" line to the commit message.':
    'Добавь комментарий WHY: над строкой или строку "Why:" в сообщение коммита.',
};

const RU_FORMS: Record<string, [string, string, string]> = {
  commit: ['коммит', 'коммита', 'коммитов'],
  day: ['день', 'дня', 'дней'],
  file: ['файл', 'файла', 'файлов'],
  author: ['автор', 'автора', 'авторов'],
};

// 1 коммит, 3 коммита, 5 коммитов; 1 commit, 3 commits
export function count(n: number, word: string): string {
  if (current === 'ru' && RU_FORMS[word]) {
    const [one, few, many] = RU_FORMS[word];
    const m10 = n % 10;
    const m100 = n % 100;
    return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
  }
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function t(text: string): string {
  return current === 'ru' ? (RU[text] ?? text) : text;
}

// Reasons and limits are written in English by the scanners; these turn the known ones into Russian.
const RU_PATTERNS: [RegExp, string][] = [
  [/^expired on (.+)$/, 'срок истёк $1'],
  [/^due in (\d+) d \((.+)\)$/, 'срок через $1 дн. ($2)'],
  [/^due (.+)$/, 'срок $1'],
  [/^(.+) is (.+) now, the condition "(.+)" is met$/, '$1 уже $2, условие «$3» выполнено'],
  [/^waits for (\S+) (\S+) (\S+) \(now (.+)\)$/, 'ждёт $1 $2 $3 (сейчас $4)'],
  [/^(.+) is not a dependency$/, '$1 нет в зависимостях'],
  [/^waits for (.+), can't check offline$/, 'ждёт $1, без сети не проверить'],
  [/^no route in this project answers this call$/, 'в проекте нет маршрута, который отвечает на этот вызов'],
  [/^served by (.+)$/, 'обслуживает $1'],
  [/^no code we can see sets this value$/, 'не найдено кода, который ставит это значение'],
  [/^affects (.+), but no file matches any more$/, 'затрагивает $1, но таких файлов больше нет'],
  [/^links to \[\[(.+)\]\], which doesn't exist$/, 'ссылается на [[$1]], а такого решения нет'],
  [/^assumption no longer holds: (.+) \(now (.+)\)$/, 'допущение больше не выполняется: $1 (сейчас $2)'],
  [/^assumption no longer holds: (.+)$/, 'допущение больше не выполняется: $1'],
  [/^(.+) is a dependency$/, '$1 есть в зависимостях'],
  [/^the error message is in the commit$/, 'текст ошибки есть в коммите'],
  [/^right above line (\d+) from the stack$/, 'прямо над строкой $1 из стека'],
  [/^words: (.+)$/, 'слова: $1'],
  [/^names: (.+)$/, 'имена: $1'],
  [/^same files as the stack: (.+)$/, 'те же файлы, что в стеке: $1'],
  [/^changed (.+)$/, 'менял $1'],
  [/^no schema found for it$/, 'схема для неё не найдена'],
  [/^superseded$/, 'заменено'],
  [/^deprecated$/, 'устарело'],
  [/^(.+): @decision (.+) points at a decision that doesn't exist$/, '$1: @decision $2 указывает на решение, которого нет'],
  [/^product: no pages or endpoints found \(looked for (.+)\)$/, 'продукт: страниц и эндпоинтов не найдено (искали $1)'],
  [
    /^data: database calls found, but no Prisma schema or SQL migrations; tables are shown by the names the code uses$/,
    'данные: запросы к базе есть, а схемы Prisma и SQL-миграций нет; таблицы показаны по именам из кода',
  ],
  [/^git: only the last (\d+) commits were read$/, 'git: прочитаны только последние $1 коммитов'],
  [/^python files found: (.+)$/, 'найдены файлы Python: пока читаются только история git, комментарии в JS/TS и решения'],
  [/^contract: (.+) and its callers disagree on the body$/, 'контракт: $1 и вызывающий код расходятся в теле запроса'],
  [/^(.+) doesn't read it$/, '$1 это поле не читает'],
  [/^reads fields a caller doesn't send: (.+)$/, 'читает поля, которые вызывающий код не шлёт: $1'],
  [/^express: routers mounted with (.+) are shown without the prefix$/, 'express: роутеры, подключённые через $1, показаны без префикса'],
];

export function toRu(text: string): string {
  // a workspace prefixes notes with the repo name
  const repo = /^([\w.-]+): (?=product:|data:|git:|python|express:)/.exec(text);
  const body = repo ? text.slice(repo[0].length) : text;
  for (const [re, ru] of RU_PATTERNS) if (re.test(body)) return (repo ? repo[0] : '') + body.replace(re, ru);
  return text;
}

// a reason in the reader's language
export function tw(text: string | undefined): string {
  return text === undefined ? '' : current === 'ru' ? toRu(text) : text;
}
