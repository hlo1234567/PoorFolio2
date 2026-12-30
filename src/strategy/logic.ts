import { INDICATOR_MAP } from '../indicators';
import { OP_LABEL, PRICE_LABEL, type Condition, type Operand, type RuleGroup, type Strategy } from './types';

/*
 * 買賣條件的邏輯檢查: 不看行情資料, 只看條件本身, 找出不可能成立、永遠成立、互相矛盾的設定.
 * 做法: 每個條件化成「a < b」或「a ≤ b」的大小關係 (穿越 = 前一根 + 這一根兩個關係),
 * 再加上已知的事實 (RSI 在 0~100、最低價 ≤ 收盤價 ...). 關係繞成一圈又含有 < 就是矛盾.
 * 只有能證明不合理時才回報 error, 不會用猜的; 證明不了但很可能不是本意的列為 warn.
 */

export type RulePlace = 'entry' | 'exit' | 'entryB' | 'exitB' | 'trend';
export interface LogicIssue {
  level: 'error' | 'warn'; // error = 不能儲存, 也不回測
  place: RulePlace;
  conditionIds: string[]; // 有問題的條件; 空的 = 整組的問題
  message: string;
}

// 常見的正反向槓桿 ETF 配對
export const INVERSE_PAIRS: Record<string, string> = {
  SOXL: 'SOXS', TQQQ: 'SQQQ', UPRO: 'SPXU', SPXL: 'SPXS', TNA: 'TZA', LABU: 'LABD', FAS: 'FAZ', NUGT: 'DUST', TECL: 'TECS', YINN: 'YANG', NVDL: 'NVDD', TSLL: 'TSLQ',
};
export const inverseOf = (sym: string) =>
  INVERSE_PAIRS[sym] ?? Object.keys(INVERSE_PAIRS).find((k) => INVERSE_PAIRS[k] === sym) ?? '';

// ---------- 大小關係 ----------

/** 某個時間點的一個數值. ago = 幾根之前 (0 = 這一根) */
interface Term { o: Operand; ago: number }
/** a < b (strict) 或 a ≤ b */
interface Rel { a: Term; b: Term; strict: boolean }

// 有些線用不到全部參數 (例如 +DI 跟 ADX 平滑無關), 參數不同也是同一條線
const USED_PARAMS: Record<string, string[]> = { 'macd.macd': ['fast', 'slow'], 'dmi.plus': ['length'], 'dmi.minus': ['length'], 'kd.k': ['length', 'k'], 'vol.vol': [] };

function operandKey(o: Operand): string {
  if (o.kind === 'value') return `#${o.value}`;
  if (o.kind === 'price') return `price.${o.field}`;
  if (o.defId === 'vol' && o.output === 'vol') return 'price.volume';
  const def = INDICATOR_MAP[o.defId];
  const id = `${o.defId}.${o.output}`;
  const params = (USED_PARAMS[id] ?? def?.params.map((p) => p.key) ?? []).map((k) => o.params[k] ?? def?.params.find((p) => p.key === k)?.default);
  return `${id}(${params.join(',')})`;
}
const termKey = (t: Term) => (t.o.kind === 'value' ? operandKey(t.o) : `${operandKey(t.o)}@${t.ago}`);

const BOUNDS: Record<string, [number, number]> = {
  'rsi.rsi': [0, 100], 'kd.k': [0, 100], 'kd.d': [0, 100], 'stoch.k': [0, 100], 'stoch.d': [0, 100],
  'willr.r': [-100, 0], 'dmi.plus': [0, 100], 'dmi.minus': [0, 100], 'dmi.adx': [0, 100],
  'atr.atr': [0, Infinity], 'vol.ma': [0, Infinity], 'tower.dir': [-1, 1],
};

/** 這些數值之間本來就成立的關係 */
function facts(terms: Term[]): Rel[] {
  const out: Rel[] = [];
  const le = (a: Term, b: Term) => out.push({ a, b, strict: false });
  const num = (v: number): Term => ({ o: { kind: 'value', value: v }, ago: 0 });
  for (const t of terms) {
    if (t.o.kind === 'value') continue;
    const [lo, hi] = t.o.kind === 'price' ? [0, Infinity] : BOUNDS[`${t.o.defId}.${t.o.output}`] ?? [-Infinity, Infinity];
    if (isFinite(lo)) le(num(lo), t);
    if (isFinite(hi)) le(t, num(hi));
    const at = (o: Operand): Term => ({ o, ago: t.ago });
    if (t.o.kind === 'price' && t.o.field !== 'volume') {
      le(at({ kind: 'price', field: 'low' }), t);
      le(t, at({ kind: 'price', field: 'high' }));
    } else if (t.o.kind === 'indicator') {
      const line = (output: string) => at({ ...(t.o as Extract<Operand, { kind: 'indicator' }>), output });
      if (t.o.defId === 'bb') {
        le(line('lower'), line('basis'));
        le(line('basis'), line('upper'));
      } else if (t.o.defId === 'closeRange') {
        const close = at({ kind: 'price', field: 'close' });
        le(line('low'), close);
        le(close, line('high'));
        for (const u of terms) {
          // N 越大, 最低越低、最高越高
          if (u.ago !== t.ago || u.o.kind !== 'indicator' || u.o.defId !== 'closeRange' || u.o.output !== t.o.output || !(u.o.params.length > t.o.params.length)) continue;
          if (t.o.output === 'low') le(u, t);
          else le(t, u);
        }
      }
    }
  }
  return out;
}

/** 這些關係有沒有可能同時成立 */
function possible(rels: Rel[]): boolean {
  const all = [...rels, ...facts(rels.flatMap((r) => [r.a, r.b]))];
  const idx = new Map<string, number>();
  const consts: { i: number; v: number }[] = [];
  const node = (t: Term) => {
    const k = termKey(t);
    let i = idx.get(k);
    if (i == null) {
      idx.set(k, (i = idx.size));
      if (t.o.kind === 'value') consts.push({ i, v: t.o.value });
    }
    return i;
  };
  const edges = all.map((r) => ({ a: node(r.a), b: node(r.b), w: r.strict ? 2 : 1 }));
  for (const x of consts) for (const y of consts) if (x.v < y.v) edges.push({ a: x.i, b: y.i, w: 2 });
  const n = idx.size;
  const m = Array.from({ length: n }, () => new Array<number>(n).fill(0)); // 0 = 不知道, 1 = ≤, 2 = <
  for (const e of edges) m[e.a][e.b] = Math.max(m[e.a][e.b], e.w);
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++) if (m[i][k]) for (let j = 0; j < n; j++) if (m[k][j]) m[i][j] = Math.max(m[i][j], m[i][k], m[k][j]);
  return m.every((row, i) => row[i] < 2);
}

// ---------- 條件 -> 大小關係 ----------

/** MACD 柱狀體跟 0 比, 等於 DIF 跟 DEA 比 */
function normalize(c: Condition): { l: Operand; r: Operand } {
  const isHist = (o: Operand): o is Extract<Operand, { kind: 'indicator' }> => o.kind === 'indicator' && o.defId === 'macd' && o.output === 'hist';
  const isZero = (o: Operand) => o.kind === 'value' && o.value === 0;
  const { left: l, right: r } = c;
  if (isHist(l) && isZero(r)) return { l: { ...l, output: 'macd' }, r: { ...l, output: 'signal' } };
  if (isZero(l) && isHist(r)) return { l: { ...r, output: 'signal' }, r: { ...r, output: 'macd' } };
  return { l, r };
}

/** 條件成立 = 這些關係全部成立 */
function relsOf(c: Condition, ago = 0): Rel[] {
  const { l, r } = normalize(c);
  const lt = (a: Operand, b: Operand, strict: boolean, back = 0): Rel => ({ a: { o: a, ago: ago + back }, b: { o: b, ago: ago + back }, strict });
  switch (c.op) {
    case 'gt': return [lt(r, l, true)];
    case 'lt': return [lt(l, r, true)];
    case 'gte': return [lt(r, l, false)];
    case 'lte': return [lt(l, r, false)];
    case 'crossAbove': return [lt(l, r, false, 1), lt(r, l, true)];
    case 'crossBelow': return [lt(r, l, false, 1), lt(l, r, true)];
  }
}
const negate = (r: Rel): Rel => ({ a: r.b, b: r.a, strict: !r.strict });

/** 「或」的清單, 每一項是一組「且」的關係 */
type Cases = Rel[][];
const LIMIT = 5000; // 組合太多就不判斷 (當作證明不了)
const both = (x: Cases, y: Cases): Cases | null => (x.length * y.length > LIMIT ? null : x.flatMap((a) => y.map((b) => [...a, ...b])));

function whenTrue(g: RuleGroup, ago = 0): Cases {
  if (!g.conditions.length) return [];
  const each = g.conditions.map((c) => relsOf(c, ago));
  return g.logic === 'and' ? [each.flat()] : each;
}
function whenFalse(g: RuleGroup, ago = 0): Cases | null {
  if (!g.conditions.length) return [[]];
  const each: Cases[] = g.conditions.map((c) => relsOf(c, ago).map((r) => [negate(r)]));
  if (g.logic === 'and') return each.flat();
  let out: Cases | null = [[]];
  for (const e of each) out = out && both(out, e);
  return out;
}
/** 證明得了「不可能發生」才是 true */
const impossible = (x: Cases | null, y: Cases | null = [[]]) => {
  const all = x && y && both(x, y);
  return !!all && !all.some(possible);
};
/** a 成立時 b 一定也成立 */
const implies = (a: RuleGroup, b: RuleGroup) => impossible(whenTrue(a), whenFalse(b));

// ---------- 說明文字 ----------

function describeOperand(o: Operand): string {
  if (o.kind === 'price') return PRICE_LABEL[o.field];
  if (o.kind === 'value') return String(o.value);
  const def = INDICATOR_MAP[o.defId];
  if (!def) return o.defId;
  const params = def.params.map((p) => o.params[p.key]).join(',');
  const line = def.outputs.length > 1 ? ' ' + def.outputs.find((x) => x.key === o.output)?.label : '';
  return `${def.name}${params ? `(${params})` : ''}${line}`;
}
export const describeCondition = (c: Condition) => `${describeOperand(c.left)} ${OP_LABEL[c.op]} ${describeOperand(c.right)}`;

// ---------- 檢查 ----------

/** 「收盤價 < 0」這種寫法是刻意的開關 (永遠不做 / 永遠都做), 不是設錯 */
const isSwitch = (c: Condition) => {
  const offs = (a: Operand, b: Operand) => a.kind === 'price' && b.kind === 'value' && b.value <= 0;
  return offs(c.left, c.right) || offs(c.right, c.left);
};

/** 檢查單獨一組條件. 回傳 true = 這組沒有問題, 可以再跟其他組比對 */
function checkGroup(g: RuleGroup, place: RulePlace, name: string, out: LogicIssue[]): boolean {
  const before = out.length;
  const add = (conditionIds: string[], message: string) => out.push({ level: 'error', place, conditionIds, message });
  for (const c of g.conditions) {
    if (isSwitch(c)) continue;
    const one: RuleGroup = { logic: 'and', conditions: [c] };
    const { l, r } = normalize(c);
    const same = operandKey(l) === operandKey(r) ? ', 左右兩邊是同一個數值' : '';
    if (impossible(whenTrue(one))) add([c.id], `「${describeCondition(c)}」永遠不會成立${same}`);
    else if (impossible(whenFalse(one))) add([c.id], `「${describeCondition(c)}」永遠都成立${same}, 等於沒有設定`);
  }
  if (g.conditions.some(isSwitch)) return false; // 刻意關掉的那組不用再比對
  if (out.length > before || g.conditions.length < 2) return out.length === before;
  const ids = g.conditions.map((c) => c.id);
  if (impossible(whenTrue(g))) {
    // 盡量指出是哪兩個條件衝突
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const [a, b] = [g.conditions[i], g.conditions[j]];
        if (impossible([[...relsOf(a), ...relsOf(b)]])) {
          add([a.id, b.id], `「${describeCondition(a)}」和「${describeCondition(b)}」不可能同時成立, 所以${name}永遠不會觸發`);
          return false;
        }
      }
    add(ids, `這幾個條件不可能同時成立, 所以${name}永遠不會觸發`);
  } else if (impossible(whenFalse(g))) add(ids, `這幾個條件隨時都至少有一個成立, 所以${name}每一根都會觸發, 等於沒有條件`);
  return out.length === before;
}

export function checkStrategy(s: Strategy): LogicIssue[] {
  const out: LogicIssue[] = [];
  const pair = s.pair ?? null;
  const [buy, sell] = s.direction === 'short' && !pair ? ['放空', '回補'] : ['買進', '賣出'];
  const A = pair ? `${pair.symbolA || 'A'} ` : '';
  const B = pair ? `${pair.symbolB || 'B'} ` : '';

  const leg = (entry: RuleGroup, exit: RuleGroup, places: [RulePlace, RulePlace], name: string) => {
    const okEntry = checkGroup(entry, places[0], `${name}${buy}`, out);
    const okExit = checkGroup(exit, places[1], `${name}${sell}`, out);
    if (okEntry && okExit && entry.conditions.length && exit.conditions.length && implies(entry, exit))
      out.push({ level: 'error', place: places[0], conditionIds: [], message: `${name}${buy}條件成立時, ${sell}條件一定也成立. 兩個同時成立就不會${buy}, 所以${name || '這個策略'}永遠不會有交易` });
    else return okEntry && okExit;
    return false;
  };
  const okA = leg(s.entry, s.exit, ['entry', 'exit'], A);
  if (!pair) return out;
  const okB = leg(pair.entryB, pair.exitB, ['entryB', 'exitB'], B);
  if (pair.trend) checkGroup(pair.trend.when, 'trend', '順勢條件', out);

  // 兩檔看同一份 K 線時, 才能比對彼此的條件
  const sameData = !!pair.bUsesA || (!!pair.symbolA && pair.symbolA === pair.symbolB);
  if (!okA || !okB || !sameData || !s.entry.conditions.length || !pair.entryB.conditions.length) return out;
  const bMeansA = implies(pair.entryB, s.entry);
  const aMeansB = implies(s.entry, pair.entryB);
  if (!bMeansA && !aMeansB) return out;
  const issue = (level: LogicIssue['level'], message: string) => out.push({ level, place: 'entryB', conditionIds: [], message });
  if (inverseOf(pair.symbolA) && inverseOf(pair.symbolA) === pair.symbolB)
    issue('error', `${A}和 ${B}漲跌相反, 但兩檔的買進條件是同一個方向 (${bMeansA ? `${B}要買時 ${A}也一定要買` : `${A}要買時 ${B}也一定要買`}). ${B}的買賣條件應該跟 ${A}相反`);
  else if (bMeansA && neverBuysB(s)) issue('error', `${B}要買的時候 ${A}一定也要買, 而同時出現時優先買 ${A}, 所以 ${B}永遠不會買進`);
  else if (bMeansA) issue('warn', `${B}要買的時候 ${A}一定也要買, 而空手時優先買 ${A}, 所以 ${B}只有在持有 ${A}時才會換過去`);
  return out;
}

/**
 * 已知 B 要買時 A 也要買. B 只剩「持有 A 時反手」這條路:
 * 如果 B 的訊號出現的前一根, A 的賣出條件一定成立, 那時手上已經沒有 A, 這條路也不通.
 */
function neverBuysB(s: Strategy): boolean {
  const { entryB } = s.pair!;
  if (!s.exit.conditions.length || !impossible(whenTrue(entryB), whenTrue(s.exit))) return false;
  // 前一根「剛好相等」的機率可以忽略, 當成 <
  const cases = whenTrue(entryB).map((rels) => rels.map((r) => (r.a.ago > 0 && r.a.o.kind === 'indicator' ? { ...r, strict: true } : r)));
  return impossible(cases, whenFalse(s.exit, 1));
}
