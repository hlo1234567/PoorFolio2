/** 買賣條件的邏輯檢查 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../src/api';
import { runBacktest } from '../src/strategy/engine';
import { checkStrategy } from '../src/strategy/logic';
import { cond, ind, newStrategy, missingBuiltins, price, value } from '../src/strategy/presets';
import type { Condition, PairSettings, Strategy } from '../src/strategy/types';

const and = (...conditions: Condition[]) => ({ logic: 'and' as const, conditions });
const or = (...conditions: Condition[]) => ({ logic: 'or' as const, conditions });
const dif = () => ind('macd', {}, 'macd');
const dea = () => ind('macd', {}, 'signal');
const hist = () => ind('macd', {}, 'hist');
const plus = () => ind('dmi', {}, 'plus');
const minus = () => ind('dmi', {}, 'minus');
const rsi = () => ind('rsi');
const ma = (length: number) => ind('sma', { length });

const make = (entry: Strategy['entry'], exit: Strategy['exit'] = and(), pair?: Partial<PairSettings>): Strategy => ({
  ...newStrategy(), entry, exit,
  ...(pair ? { pair: { symbolA: 'SOXL', symbolB: 'SOXS', bUsesA: true, entryB: and(), exitB: and(), ...pair } } : {}),
});
const brief = (s: Strategy) => checkStrategy(s).map((x) => `${x.level}:${x.place}`);
const text = (s: Strategy) => checkStrategy(s).map((x) => x.message).join('\n');

describe('單一條件', () => {
  it('自己跟自己比', () => {
    const c = cond(plus(), 'lt', plus());
    const [x, ...rest] = checkStrategy(make(and(), and(cond(dif(), 'lt', dea()), c)));
    expect(rest).toEqual([]);
    expect(x).toMatchObject({ level: 'error', place: 'exit', conditionIds: [c.id] });
    expect(x.message).toContain('永遠不會成立');
    expect(x.message).toContain('同一個數值');
    for (const op of ['gt', 'crossAbove', 'crossBelow'] as const) expect(text(make(and(cond(rsi(), op, rsi()))))).toContain('永遠不會成立');
    for (const op of ['gte', 'lte'] as const) expect(text(make(and(cond(rsi(), op, rsi()))))).toContain('永遠都成立');
  });
  it('參數不同但其實是同一條線', () => {
    expect(brief(make(and(cond(ind('dmi', { adx: 14 }, 'plus'), 'gt', ind('dmi', { adx: 20 }, 'plus')))))).toEqual(['error:entry']);
    expect(brief(make(and(cond(ma(10), 'gt', ma(20)))))).toEqual([]);
  });
  it('超出指標範圍', () => {
    expect(text(make(and(cond(rsi(), 'gt', value(100)))))).toContain('永遠不會成立');
    expect(text(make(and(cond(rsi(), 'crossAbove', value(120)))))).toContain('永遠不會成立');
    expect(text(make(and(cond(ind('willr'), 'gt', value(20)))))).toContain('永遠不會成立');
    expect(text(make(and(cond(rsi(), 'gte', value(0)))))).toContain('永遠都成立');
    expect(brief(make(and(cond(rsi(), 'lt', value(30)))))).toEqual([]);
  });
  it('價格和通道的固定順序', () => {
    expect(text(make(and(cond(price('close'), 'gt', price('high')))))).toContain('永遠不會成立');
    expect(text(make(and(cond(ind('bb', {}, 'lower'), 'gt', ind('bb', {}, 'upper')))))).toContain('永遠不會成立');
    expect(text(make(and(cond(price('close'), 'lt', ind('closeRange', { length: 3 }, 'low')))))).toContain('永遠不會成立');
    expect(brief(make(and(cond(price('close'), 'lte', ind('closeRange', { length: 3 }, 'low')))))).toEqual([]);
  });
});

describe('整組條件', () => {
  it('互相矛盾', () => {
    const s = make(and(cond(ma(5), 'gt', ma(20)), cond(rsi(), 'lt', value(30)), cond(rsi(), 'gt', value(70))));
    const [x] = checkStrategy(s);
    expect(x.message).toContain('不可能同時成立');
    expect(x.conditionIds).toEqual([s.entry.conditions[1].id, s.entry.conditions[2].id]);
    expect(brief(make(and(cond(hist(), 'gt', value(0)), cond(dif(), 'lt', dea()))))).toEqual(['error:entry']);
    expect(brief(make(and(cond(ma(5), 'gt', ma(10)), cond(ma(10), 'gt', ma(20)), cond(ma(20), 'gt', ma(5)))))).toEqual(['error:entry']);
  });
  it('改成「任一」就不矛盾', () => {
    expect(brief(make(or(cond(rsi(), 'lt', value(30)), cond(rsi(), 'gt', value(70)))))).toEqual([]);
  });
  it('任一符合但隨時都成立', () => {
    expect(text(make(or(cond(dif(), 'gt', dea()), cond(dif(), 'lte', dea()))))).toContain('每一根都會觸發');
  });
  it('穿越 + 0 軸下是合理的', () => {
    expect(brief(make(and(cond(dif(), 'crossAbove', dea()), cond(value(0), 'gt', dif()))))).toEqual([]);
  });
  it('買進時賣出也一定成立', () => {
    const s = make(and(cond(rsi(), 'lt', value(30))), and(cond(rsi(), 'lt', value(50))));
    expect(text(s)).toContain('永遠不會有交易');
    const candles: Candle[] = Array.from({ length: 300 }, (_, i) => {
      const c = 100 + 20 * Math.sin(i / 7);
      return { time: i * 86400, open: c, high: c + 1, low: c - 1, close: c, volume: 1 };
    });
    expect(runBacktest(s, candles).trades).toEqual([]);
    expect(brief(make(and(cond(rsi(), 'lt', value(30))), and(cond(rsi(), 'gt', value(50)))))).toEqual([]);
    expect(brief(make(and(cond(rsi(), 'lt', value(50))), and(cond(rsi(), 'lt', value(30)))))).toEqual([]);
  });
});

describe('雙標的', () => {
  const imported = (exit: Strategy['exit'], syms: Partial<PairSettings> = {}) =>
    make(and(cond(dif(), 'gt', dea())), exit, {
      entryB: and(cond(dif(), 'crossAbove', dea()), cond(value(0), 'gt', dif())),
      exitB: and(cond(dif(), 'crossBelow', dea())),
      ...syms,
    });
  it('反向 ETF 卻同方向買進', () => {
    const s = imported(and(cond(dif(), 'lt', dea()), cond(plus(), 'lt', minus())));
    expect(brief(s)).toEqual(['error:entryB']);
    expect(text(s)).toContain('漲跌相反');
  });
  it('B 永遠輪不到 / 只能反手', () => {
    const syms = { symbolA: 'QQQ', symbolB: 'TQQQ' };
    expect(text(imported(and(cond(dif(), 'lt', dea())), syms))).toContain('永遠不會買進');
    expect(brief(imported(and(cond(dif(), 'lt', dea()), cond(plus(), 'lt', minus())), syms))).toEqual(['warn:entryB']);
  });
  it('方向相反、或各看各的 K 線都沒問題', () => {
    const opposite = { entryB: and(cond(dif(), 'lt', dea())), exitB: and(cond(dif(), 'gt', dea())) };
    expect(brief(make(and(cond(dif(), 'gt', dea())), and(cond(dif(), 'lt', dea())), opposite))).toEqual([]);
    expect(brief(imported(and(cond(dif(), 'lt', dea())), { bUsesA: false }))).toEqual([]);
  });
  it('順勢條件也要檢查', () => {
    expect(brief(make(and(), and(), { trend: { pct: 30, trailPct: 30, when: and(cond(ma(10), 'gt', ma(10))) } }))).toEqual(['error:trend']);
  });
});

it('內建策略和空白策略都不會被擋', () => {
  const all = missingBuiltins([]);
  expect(all.some((s) => s.name.startsWith('60分 只做 SOXS'))).toBe(true); // 用「收盤價 < 0」關掉 A
  for (const s of [...all, newStrategy()]) expect([s.name, checkStrategy(s)]).toEqual([s.name, []]);
});
