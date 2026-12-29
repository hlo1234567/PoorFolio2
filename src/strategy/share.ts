import type { Timeframe } from '../api';
import { INDICATOR_MAP } from '../indicators';
import { newStrategy, uid } from './presets';
import { OP_LABEL, PRICE_LABEL, type CompareOp, type Condition, type Operand, type PriceField, type RuleGroup, type Strategy } from './types';

// 策略檔: 匯出成 .json 給別台電腦用. 檔案可能來自別人, 讀進來時每個欄位都重新檢查, 不直接信任內容.
// 2 = 有用到「空手時順勢持有」, 3 = 有用到紅綠燈, 4 = 有用到大波段部位. 只有用到的檔案才標成 2 / 3 / 4, 讓舊版明確拒絕, 而不是默默少掉這些規則
const FILE_VERSION = 4;
const versionOf = (s: Strategy) => (s.pair?.wave ? FILE_VERSION : s.pair?.lamp ? 3 : s.pair?.trend ? 2 : 1);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

const num = (v: unknown, fallback: number, min = 0) => (typeof v === 'number' && isFinite(v) && v >= min ? v : fallback);
const optPct = (v: unknown) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);
const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : null);
const time = (v: unknown) => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);

function readOperand(v: unknown): Operand {
  if (isObj(v)) {
    if (v.kind === 'price' && hasOwn(PRICE_LABEL, String(v.field))) return { kind: 'price', field: v.field as PriceField };
    if (v.kind === 'value' && typeof v.value === 'number' && isFinite(v.value)) return { kind: 'value', value: v.value };
    if (v.kind === 'indicator') {
      const def = hasOwn(INDICATOR_MAP, String(v.defId)) ? INDICATOR_MAP[String(v.defId)] : null;
      if (!def) throw new Error(`用到這個版本沒有的指標「${String(v.defId)}」, 請先更新 PoorFolio`);
      if (!def.outputs.some((o) => o.key === v.output)) throw new Error(`指標 ${def.name} 沒有「${String(v.output)}」這條線, 請先更新 PoorFolio`);
      const given = isObj(v.params) ? v.params : {};
      const params = Object.fromEntries(def.params.map((p) => [p.key, num(given[p.key], p.default, p.min ?? -Infinity)]));
      return { kind: 'indicator', defId: def.id, params, output: v.output as string };
    }
  }
  throw new Error('條件內容看不懂');
}

function readGroup(v: unknown): RuleGroup {
  if (!isObj(v) || !Array.isArray(v.conditions)) throw new Error('缺少買賣條件');
  const conditions = v.conditions.map((c: unknown): Condition => {
    if (!isObj(c) || !hasOwn(OP_LABEL, String(c.op))) throw new Error('條件內容看不懂');
    return { id: uid(), left: readOperand(c.left), op: c.op as CompareOp, right: readOperand(c.right) };
  });
  return { logic: v.logic === 'or' ? 'or' : 'and', conditions };
}

/** 檢查並重建一個策略: 欄位順序固定, 缺的補預設值, id 全部重新產生. 條件有問題就丟出錯誤 */
export function readStrategy(v: unknown): Strategy {
  if (!isObj(v)) throw new Error('不是策略');
  const b = newStrategy();
  const intraday = isObj(v.intraday) ? v.intraday : {};
  const sizing = isObj(v.sizing) ? v.sizing : {};
  const pair = isObj(v.pair) ? v.pair : null;
  return {
    id: uid(),
    name: typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 200) : '(未命名)',
    timeframe: oneOf<Timeframe>(v.timeframe, ['1M', '1W', '1D', '60m', '5m'], b.timeframe),
    intraday: { flatAtClose: intraday.flatAtClose === true, entryStart: time(intraday.entryStart), entryEnd: time(intraday.entryEnd) },
    direction: oneOf(v.direction, ['long', 'short'] as const, 'long'),
    entry: readGroup(v.entry),
    exit: readGroup(v.exit),
    stopLossPct: optPct(v.stopLossPct),
    takeProfitPct: optPct(v.takeProfitPct),
    initialCapital: num(v.initialCapital, b.initialCapital, 1),
    sizing: { mode: oneOf(sizing.mode, ['percent', 'shares', 'amount', 'vol'] as const, 'percent'), value: num(sizing.value, 100) },
    feePct: num(v.feePct, b.feePct),
    minFee: num(v.minFee, b.minFee),
    taxPct: num(v.taxPct, b.taxPct),
    dayTradeTaxPct: num(v.dayTradeTaxPct, b.dayTradeTaxPct),
    fillAt: oneOf(v.fillAt, ['nextOpen', 'close'] as const, 'nextOpen'),
    startDate: date(v.startDate),
    endDate: date(v.endDate),
    pair: pair && {
      symbolA: String(pair.symbolA ?? '').trim().toUpperCase().slice(0, 30),
      symbolB: String(pair.symbolB ?? '').trim().toUpperCase().slice(0, 30),
      entryB: readGroup(pair.entryB),
      exitB: readGroup(pair.exitB),
      bUsesA: pair.bUsesA === true,
      ...(isObj(pair.trend) // 沒設定就不寫這個欄位, 內容比對的結果才會跟舊版一致
        ? { trend: { pct: Math.min(num(pair.trend.pct, 30), 100), when: readGroup(pair.trend.when), trailPct: optPct(pair.trend.trailPct) } }
        : {}),
      ...(isObj(pair.wave)
        ? {
            wave: {
              pct: Math.min(num(pair.wave.pct, 30), 100),
              lookback: Math.round(num(pair.wave.lookback, 252, 1)),
              trailPct: Math.min(num(pair.wave.trailPct, 30, 1), 100),
              reentry: Math.round(num(pair.wave.reentry, 100, 1)),
            },
          }
        : {}),
      ...(isObj(pair.lamp)
        ? { lamp: { fast: Math.round(num(pair.lamp.fast, 50, 1)), slow: Math.round(num(pair.lamp.slow, 200, 1)), yellowPct: Math.min(num(pair.lamp.yellowPct, 25), 100) } }
        : {}),
    },
  };
}

/** 規則內容 (不含 id 與名稱): 兩個策略內容相同就會得到相同字串, 不受欄位順序或缺少的選填欄位影響 */
export function contentKey(s: Strategy): string {
  let x = s;
  try {
    x = readStrategy(s);
  } catch {
    /* 舊存檔裡有看不懂的條件: 直接用原內容比較 */
  }
  return JSON.stringify({ ...x, name: null }, (k, v) => (k === 'id' ? undefined : v));
}

/** 編輯中的內容跟已儲存的是否相同 */
export const sameStrategy = (a: Strategy, b: Strategy) => a === b || (a.name === b.name && contentKey(a) === contentKey(b));

export function exportStrategies(list: Strategy[]): string {
  return JSON.stringify({ app: 'poorfolio', type: 'strategies', version: Math.max(1, ...list.map(versionOf)), strategies: list }, null, 2);
}

export function exportFileName(list: Strategy[]): string {
  const label = list.length === 1 ? list[0].name : `${list.length}個策略`;
  return `PoorFolio-${label.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim().slice(0, 80)}.json`;
}

/** 讀策略檔. 整個檔案不能用就丟出錯誤; 只有部分策略有問題時, 其他的照樣讀進來 */
export function parseStrategyFile(text: string): { strategies: Strategy[]; errors: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    throw new Error('檔案內容損壞或不是策略檔');
  }
  if (!isObj(data) || data.app !== 'poorfolio' || data.type !== 'strategies' || !Array.isArray(data.strategies)) throw new Error('不是 PoorFolio 匯出的策略檔');
  if (typeof data.version === 'number' && data.version > FILE_VERSION) throw new Error('這個檔案來自較新的版本, 請先更新 PoorFolio');
  const strategies: Strategy[] = [];
  const errors: string[] = [];
  for (const x of data.strategies as unknown[]) {
    try {
      strategies.push(readStrategy(x));
    } catch (e) {
      errors.push(`「${isObj(x) ? String(x.name ?? '(未命名)') : '?'}」${(e as Error).message}`);
    }
  }
  return { strategies, errors };
}

/** 加進清單: 不覆蓋原有策略. 規則相同的略過; 同名但規則不同的改名後加入 */
export function mergeStrategies(list: Strategy[], incoming: Strategy[]): { list: Strategy[]; added: Strategy[]; skipped: string[] } {
  const keys = new Set(list.map(contentKey));
  const names = new Set(list.map((x) => x.name));
  const added: Strategy[] = [];
  const skipped: string[] = [];
  for (const x of incoming) {
    const key = contentKey(x);
    if (keys.has(key)) {
      skipped.push(x.name);
      continue;
    }
    let name = x.name;
    for (let n = 1; names.has(name); n++) name = `${x.name} (匯入${n > 1 ? ' ' + n : ''})`;
    keys.add(key);
    names.add(name);
    added.push({ ...x, id: uid(), name });
  }
  return { list: added.length ? [...list, ...added] : list, added, skipped };
}
