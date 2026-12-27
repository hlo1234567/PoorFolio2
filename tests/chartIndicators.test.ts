import { describe, expect, it } from 'vitest';
import { instanceLabel } from '../src/indicators';
import { EMPTY_VIEW, applyView, editInView, removeFromView, strategyIndicators, toggleInView } from '../src/strategy/chartIndicators';
import { newStrategy, presetStrategies } from '../src/strategy/presets';
import type { Condition, Operand, Strategy } from '../src/strategy/types';

const sma = (length: number): Operand => ({ kind: 'indicator', defId: 'sma', params: { length }, output: 'ma' });
const c = (left: Operand, right: Operand): Condition => ({ id: 'x', left, op: 'gt', right });
const make = (): Strategy => ({
  ...newStrategy(),
  entry: { logic: 'and', conditions: [c(sma(10), sma(100))] },
  exit: { logic: 'and', conditions: [c(sma(100), sma(10)), c({ kind: 'price', field: 'close' }, { kind: 'value', value: 1 })] },
});
const labels = (l: Parameters<typeof instanceLabel>[0][]) => l.map(instanceLabel);

describe('圖表只顯示策略用到的指標', () => {
  it('進出場都用到的指標只列一次, 價格與數值不算', () => {
    const list = strategyIndicators(make());
    expect(list.map((x) => x.params.length)).toEqual([10, 100]);
    expect(list[0].colors).not.toEqual(list[1].colors);
    expect(strategyIndicators(make()).map((x) => x.uid)).toEqual(list.map((x) => x.uid));
  });

  it('雙標的策略也包含標的 B 的指標', () => {
    const s = make();
    s.pair = { symbolA: 'A', symbolB: 'B', entryB: { logic: 'and', conditions: [c(sma(33), sma(10))] }, exitB: { logic: 'and', conditions: [] } };
    expect(strategyIndicators(s).map((x) => x.params.length)).toEqual([10, 100, 33]);
  });

  it('所有內建策略都能列出指標, 空策略沒有指標', () => {
    for (const s of presetStrategies()) expect(strategyIndicators(s).length, s.name).toBeGreaterThan(0);
    expect(strategyIndicators({ ...make(), entry: { logic: 'and', conditions: [] }, exit: { logic: 'and', conditions: [] } })).toEqual([]);
  });

  it('隱藏、移除、改顏色、改參數都只影響圖表', () => {
    const base = strategyIndicators(make());
    let v = toggleInView(EMPTY_VIEW, base[0].uid, true);
    expect(applyView(base, v)[0].hidden).toBe(true);
    v = removeFromView(v, base[1].uid);
    expect(applyView(base, v)).toHaveLength(1);

    const key = Object.keys(base[0].colors)[0];
    v = editInView(EMPTY_VIEW, base[0], { ...base[0], colors: { [key]: '#123456' } });
    expect(applyView(base, v)[0].colors[key]).toBe('#123456');
    expect(v.extra).toEqual([]);

    v = editInView(EMPTY_VIEW, base[0], { ...base[0], params: { length: 30 } });
    expect(labels(applyView(base, v))).toEqual([base[1], { ...base[0], params: { length: 30 } }].map(instanceLabel));
    v = removeFromView(v, v.extra[0].uid);
    expect(applyView(base, v)).toHaveLength(1);
    expect(EMPTY_VIEW).toEqual({ tweaks: {}, extra: [] });
  });
});
