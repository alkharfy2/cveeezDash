import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
const XLSX = createRequire(import.meta.url)('xlsx') as typeof import('xlsx');
// xlsx does not recalculate formulas. Retain the original cached outputs and
// separately evaluate controlled, anonymous probes with this strict subset of Excel.
// Never serialize a worksheet, a name column, or an arbitrary string cell.
const workbookPath = process.argv[2];
if (!workbookPath) throw new Error('Usage: npx tsx scripts/extract-kpi-workbook.mts <workbook.xlsx>');
const workbook = XLSX.readFile(workbookPath, { cellFormula: true });
const names = new Map(workbook.Workbook?.Names?.map(n => [n.Name, n.Ref]) ?? []);
type Value = number | string | Value[];
type Overrides = Map<string, Value>;
const numeric = (v: Value): number => typeof v === 'number' ? v : 0;
const flat = (v: Value[]): Value[] => v.flat(Infinity) as Value[];
function evaluator(overrides: Overrides) {
  const memo = new Map<string, Value>();
  function cell(sheet: string, address: string): Value {
    address = address.replaceAll('$', '');
    const key = sheet + '!' + address;
    if (overrides.has(key)) return overrides.get(key)!;
    if (memo.has(key)) return memo.get(key)!;
    // Identity columns are only used by COUNTA in settings. Replace in memory.
    if (sheet === 'الفريق والأهداف' && /^A(?:[5-9]|10)$/.test(address)) return 'E' + (Number(address.slice(1)) - 4);
    const c = workbook.Sheets[sheet]?.[address];
    const value = c?.f ? formula(c.f, sheet) : c?.v ?? '';
    memo.set(key, value);
    return value;
  }
  function formula(source: string, sheet: string): Value {
    const tokens = source.match(/"[^"]*"|'[^']+'|\d+(?:\.\d+)?|[\p{L}_$][\p{L}\p{N}_.$]*|<=|>=|<>|[!():,+*/=<>-]/gu) ?? [];
    if (tokens.join('').replace(/\s/g, '') !== source.replace(/\s/g, '')) throw new Error('Unsupported formula token');
    let at = 0;
    const peek = () => tokens[at];
    const take = () => tokens[at++];
    function expression(min = 0): Value {
      let left = atom();
      const precedence: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '+': 2, '-': 2, '*': 3, '/': 3 };
      while ((precedence[peek()] ?? 0) > min) {
        const op = take(); const right = expression(precedence[op]);
        const a = numeric(left), b = numeric(right);
        const equal = left === right;
        left = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b
          : Number(op === '=' ? equal : op === '<>' ? !equal : op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b);
      }
      return left;
    }
    function atom(): Value {
      const token = take();
      if (token === '-') return -numeric(atom());
      if (token === '(') { const v = expression(); if (take() !== ')') throw new Error('Parenthesis'); return v; }
      if (/^\d/.test(token)) return Number(token);
      if (token.startsWith('"')) return token.slice(1, -1);
      if (peek() === '(') {
        take(); const args: Value[] = [];
        if (peek() !== ')') { do { args.push(expression()); } while (peek() === ',' && take()); }
        if (take() !== ')') throw new Error('Function parenthesis');
        const nums = flat(args).map(numeric);
        switch (token) {
          case 'IF': return numeric(args[0]) ? args[1] : args[2];
          case 'N': return numeric(args[0]);
          case 'COUNT': return flat(args).filter(v => typeof v === 'number').length;
          case 'COUNTA': return flat(args).filter(v => v !== '').length;
          case 'MIN': return Math.min(...nums);
          case 'MAX': return Math.max(...nums);
          case 'INT': return Math.floor(nums[0]);
          case 'SUM': return nums.reduce((a, b) => a + b, 0);
          case 'SUMPRODUCT': return (args[0] as Value[]).reduce<number>((sum, v, i) => sum + numeric(v) * numeric((args[1] as Value[])[i]), 0);
          case 'DATE': return Date.UTC(nums[0], nums[1] - 1, nums[2]) / 86400000 + 25569;
          case 'NETWORKDAYS.INTL': {
            let days = 0;
            for (let day = nums[0]; day <= nums[1]; day++) {
              const dow = new Date((day - 25569) * 86400000).getUTCDay();
              if ((args[2] as string)[(dow + 6) % 7] === '0') days++;
            }
            return days;
          }
          default: throw new Error('Unsupported Excel function: ' + token);
        }
      }
      let targetSheet = sheet, address = token;
      if (peek() === '!') { take(); targetSheet = token.replace(/^'|'$/g, ''); address = take(); }
      else if (names.has(token)) return formula(names.get(token)!, sheet);
      if (!/^\$?[A-Z]+\$?\d+$/.test(address)) throw new Error('Unsupported reference');
      if (peek() === ':') {
        take(); const end = take();
        const a = XLSX.utils.decode_cell(address.replaceAll('$', '')), b = XLSX.utils.decode_cell(end.replaceAll('$', ''));
        const values: Value[] = [];
        for (let row = a.r; row <= b.r; row++) for (let col = a.c; col <= b.c; col++) values.push(cell(targetSheet, XLSX.utils.encode_cell({ r: row, c: col })));
        return values;
      }
      return cell(targetSheet, address);
    }
    const value = expression();
    if (at !== tokens.length) throw new Error('Trailing formula tokens');
    return value;
  }
  return cell;
}
const inputKeys = ['collected', 'pmCopies', 'prAgreements', 'prContacts', 'crossSell', 'firstReplyMeanSec', 'activeMinutes', 'lateMinutes', 'customers', 'boughtCustomers', 'deliveries', 'delivered', 'followups', 'followed', 'review', 'courses', 'english', 'typing', 'platformTests'];
function output(row: number, read: (sheet: string, address: string) => Value) {
  const results = Array.from({ length: 21 }, (_, index) => read('النتائج', XLSX.utils.encode_cell({ r: row - 1, c: index + 1 })));
  if (results.some(v => typeof v !== 'number' && !['', 'ممتاز', 'جيد جدًا', 'مقبول', 'يحتاج تحسين', 'نعم', 'لا'].includes(v as string))) throw new Error('Unexpected output: refusing to serialize');
  return { achievements: results.slice(0, 13), compositeQuality: results[8], score: results[13], rating: results[14], salesMinimum: results[15],
    payroll: { commission: results[16], ratingBonus: results[17], lateDeduction: results[18], activeDeduction: results[19], finalSalary: results[20] } };
}
const baseRead = evaluator(new Map());
const settings = Object.fromEntries([...names].map(([name, ref]) => {
  const [sheet, address] = ref.split('!'); return [name, baseRead(sheet, address)];
}));
const employees = Array.from({ length: 6 }, (_, index) => {
  const row = index + 5;
  const raw = Object.fromEntries(inputKeys.map((key, col) => {
    const value = workbook.Sheets['الإدخال'][XLSX.utils.encode_cell({ r: row - 1, c: col + 1 })]?.v;
    if (value != null && value !== '' && typeof value !== 'number') throw new Error('Non-numeric input: refusing to serialize');
    return [key, typeof value === 'number' ? value : null];
  }));
  return { id: 'E' + (index + 1), raw, pmTargetPerDay: numeric(baseRead('الفريق والأهداف', 'G' + row)),
    cached: output(row, (sheet, address) => workbook.Sheets[sheet][address]?.v ?? ''),
    evaluated: output(row, baseRead) };
});
// Deterministic cases use the owner's actual formulas. They are synthetic,
// not fabricated employee results, and cover boundaries/caps/missing values.
const rawProbes = [
  [30000,54,5,40,15,80,8100,0,100,30,100,95,100,90,4,4,85,35,.85],
  [45000,100,9,80,30,100,9000,360,100,50,10,8,10,7,3,6,100,60,1],
  [10000,10,1,5,1,120,7000,180,100,5,0,0,0,0,0,1,40,20,.4],
  [30000,54,5,40,15,121,8100,0,100,30,100,95,100,90,4,4,85,35,.85],
  [30000,54,5,40,15,null,8100,0,0,0,100,95,100,90,4,null,null,null,null],
  [0,0,0,0,0,81,0,99999,0,0,0,0,0,0,0,0,0,0,0],
];
const probes = rawProbes.map((values, index) => {
  const overrides: Overrides = new Map(values.map((v, col) => ['الإدخال!' + XLSX.utils.encode_cell({ r: 4, c: col + 1 }), v ?? '']));
  return { id: 'probe-' + (index + 1), raw: Object.fromEntries(inputKeys.map((key, col) => [key, values[col]])), pmTargetPerDay: employees[0].pmTargetPerDay, output: output(5, evaluator(overrides)) };
});
const formulas = Object.fromEntries(Array.from({ length: 21 }, (_, col) => {
  const address = XLSX.utils.encode_cell({ r: 4, c: col + 1 }); return [address, workbook.Sheets['النتائج'][address].f];
}));
const fixture = { source: 'owner workbook, October 2026', calculation: 'cached original rows + strict Excel-subset evaluation of synthetic probes; not Excel application recalculation',
  settings, weights: Array.from({ length: 13 }, (_, i) => numeric(baseRead('الإعدادات', 'F' + (i + 4)))), caps: Array.from({ length: 13 }, (_, i) => numeric(baseRead('الإعدادات', 'G' + (i + 4)))), formulas, employees, probes };
const target = path.resolve('src/lib/__tests__/fixtures/kpi-workbook-oct2026.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(fixture, null, 2) + '\n');
console.log('Anonymous fixture extracted: ' + employees.length + ' empty/original rows, ' + probes.length + ' synthetic formula probes. No identity cells exported.');

