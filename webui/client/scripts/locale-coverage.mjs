// Audit direct, literal UI translations separately from generated desktop settings.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const messages = new Set();
function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) scan(path);
    else if (/\.tsx?$/.test(path) && !/\.(gen|test|d)\.tsx?$/.test(path)) {
      const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
      function visit(node) {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const [first, second] = node.arguments;
          const name = node.expression.text;
          if (first && ts.isStringLiteralLike(first)) {
            if (name === 't' || name === 'tn') messages.add(first.text);
            if (name === 'tc' && second && ts.isStringLiteralLike(second))
              messages.add(first.text + '\u0004' + second.text);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
    }
  }
}

scan('src');
const read = (name) => JSON.parse(readFileSync('public/locales/' + name + '.json', 'utf8'));
const missing = new Set(messages);
for (const { code } of read('index').languages) {
  const catalog = read(code);
  if (catalog.language !== code || catalog.format !== 1) throw new Error('Invalid catalog ' + code);
  if (code === 'en') continue;
  let found = 0;
  for (const key of messages) {
    const translation = catalog.messages[key];
    if (
      typeof translation === 'string'
        ? translation.trim()
        : Array.isArray(translation) &&
          translation.length === catalog.nplurals &&
          translation.every((form) => form.trim())
    ) {
      found++;
      missing.delete(key);
    }
  }
  console.log(code, found, '/', messages.size);
  if (process.argv.includes('--strict') && found !== messages.size) process.exitCode = 1;
}
console.log('Absent from all target languages', missing.size);
if (process.argv.includes('--missing')) console.log([...missing].sort().join('\n'));
