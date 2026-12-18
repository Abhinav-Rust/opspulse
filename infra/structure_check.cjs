// Minimal YAML structural sanity check (no deps): tab-indent, bracket balance,
// and duplicate keys within the SAME mapping (scope-aware via indent stack).
const fs = require('fs');
let failed = false;
for (const f of ['infra/template.yaml', 'infra/customer-onboarding-role.yaml']) {
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  const stack = []; // [{ indent, keys:Set }]
  let flow = 0;
  lines.forEach((raw, i) => {
    const ln = raw.replace(/\s+$/, '');
    if (!ln.trim() || /^\s*#/.test(ln)) return;
    if (/^\t/.test(ln)) { console.log(`${f}:${i + 1} FAIL tab indent`); failed = true; }
    for (const ch of ln) { if (ch === '{' || ch === '[') flow++; if (ch === '}' || ch === ']') flow--; }
    if (flow < 0) { console.log(`${f}:${i + 1} FAIL unbalanced close`); failed = true; }
    const m = ln.match(/^(\s*)(?:- )?([A-Za-z_][\w.]*|'[^']+'|"[^"]+")\s*:(\s|$|\{|\[)/);
    if (!m || flow !== 0) return;
    const indent = m[1].length, key = m[2];
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (!stack.length || stack[stack.length - 1].indent < indent) stack.push({ indent, keys: new Set() });
    const top = stack[stack.length - 1];
    if (top.keys.has(key)) { console.log(`${f}:${i + 1} FAIL duplicate key '${key}' in same mapping`); failed = true; }
    top.keys.add(key);
  });
  if (flow !== 0) { console.log(`${f} FAIL unbalanced brackets at EOF (${flow})`); failed = true; }
  console.log(`${f}: structural scan complete`);
}
console.log(failed ? 'STRUCTURE FAILED' : 'STRUCTURE OK');
process.exit(failed ? 1 : 0);
