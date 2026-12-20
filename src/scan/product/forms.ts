import ts from 'typescript';
import { lineOf, literal, parse, sourceFiles, TEST_RE, type Context } from '../../context.js';

export interface FormField {
  file: string;
  line: number;
  name: string;
  // email, password, tel… from the input's type, when it says
  type?: string;
}

const INPUTS = new Set(['input', 'select', 'textarea', 'Input', 'Select', 'Textarea', 'TextField', 'Checkbox', 'RadioGroup']);
// fields that are form machinery, not data the user gives
const SKIP = /^(csrfToken|_csrf|redirect|callbackUrl|submit)$/;

function attr(el: ts.JsxOpeningLikeElement, name: string): string | undefined {
  for (const a of el.attributes.properties) {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== name || !a.initializer) continue;
    if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
    if (ts.isJsxExpression(a.initializer)) return literal(a.initializer.expression);
  }
  return undefined;
}

export function scanForms(ctx: Context): Map<string, FormField[]> {
  const byFile = new Map<string, FormField[]>();
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file)) continue;
    const sf = parse(ctx, file);
    const fields: FormField[] = [];
    const add = (node: ts.Node, name: string | undefined, type?: string) => {
      if (name && !SKIP.test(name) && !fields.some((f) => f.name === name))
        fields.push({ file, line: lineOf(sf, node.getStart()), name, type });
    };
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && INPUTS.has(node.tagName.getText(sf))) {
        const type = attr(node, 'type');
        if (type !== 'submit' && type !== 'hidden' && type !== 'button') add(node, attr(node, 'name') ?? attr(node, 'id'), type);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        // formData.get('email') in a server action or a route
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'get' && /form/i.test(callee.expression.getText(sf)))
          add(node, literal(node.arguments[0]));
        // react-hook-form
        if (ts.isIdentifier(callee) && callee.text === 'register') add(node, literal(node.arguments[0]));
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (fields.length) byFile.set(file, fields);
  }
  return byFile;
}
