import { describe, expect, it } from 'vitest';
import { missingBuiltins, newStrategy, qqqDipSoxlStrategy, SOXL_TOP } from '../src/strategy/presets';
import { contentKey, exportFileName, exportStrategies, mergeStrategies, parseStrategyFile, sameStrategy } from '../src/strategy/share';

const file = (strategies: unknown[], extra = {}) => JSON.stringify({ app: 'poorfolio', type: 'strategies', version: 1, strategies, ...extra });

describe('匯出 / 匯入策略', () => {
  it('所有內建策略匯出再讀回, 名稱與規則都不變', () => {
    const all = missingBuiltins([]);
    const r = parseStrategyFile('\ufeff' + exportStrategies(all));
    expect(r.errors).toEqual([]);
    expect(r.strategies.map((x) => x.name)).toEqual(all.map((x) => x.name));
    const strip = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'id' || v === null ? undefined : v)));
    r.strategies.forEach((x, i) => expect(strip(x)).toMatchObject(strip(all[i])));
  });
  it('不是策略檔 / 版本太新: 整個拒絕', () => {
    expect(() => parseStrategyFile('abc')).toThrow('損壞');
    expect(() => parseStrategyFile('[]')).toThrow('不是 PoorFolio');
    expect(() => parseStrategyFile(file([], { version: 99 }))).toThrow('較新');
  });
  it('不認得的指標只擋那一個策略; 錯誤的數值改用預設值', () => {
    const ok = { ...qqqDipSoxlStrategy(), initialCapital: 'x', startDate: '亂寫', feePct: -5 };
    const bad = JSON.parse(JSON.stringify(SOXL_TOP[6][1]()));
    for (const id of ['nope', 'constructor']) {
      bad.entry.conditions[0].left.defId = id;
      const r = parseStrategyFile(file([bad, ok, null]));
      expect(r.strategies.map((x) => x.name)).toEqual([ok.name]);
      expect(r.errors).toHaveLength(2);
      expect(r.errors[0]).toContain(id);
      expect(r.strategies[0]).toMatchObject({ initialCapital: 1_000_000, startDate: null, feePct: 0.1425 });
    }
  });
  it('加進清單不覆蓋: 內容相同略過, 同名不同內容改名, 重複匯入不會越來越多', () => {
    const mine = SOXL_TOP[6][1]();
    const theirs = { ...SOXL_TOP[6][1](), startDate: '2020-01-01' };
    const first = mergeStrategies([mine], [SOXL_TOP[6][1](), theirs]);
    expect(first.list[0]).toBe(mine);
    expect(first.added.map((x) => x.name)).toEqual([mine.name + ' (匯入)']);
    expect(first.skipped).toEqual([mine.name]);
    const again = mergeStrategies(first.list, [theirs]);
    expect(again.added).toEqual([]);
    expect(again.list).toBe(first.list);
  });
  it('檔名去掉 Windows 不允許的字元', () => {
    expect(exportFileName([newStrategy('SMA10/100: 測試?')])).toBe('PoorFolio-SMA10_100_ 測試_.json');
  });
  it('是否有未儲存修改: 改回原值就不算修改', () => {
    const s = SOXL_TOP[6][1]();
    expect(sameStrategy({ ...s, endDate: null, pair: null }, s)).toBe(true);
    expect(sameStrategy({ ...s, startDate: '2017-01-01' }, s)).toBe(false);
    expect(sameStrategy({ ...s, name: 'x' }, s)).toBe(false);
    expect(contentKey({ ...s, name: 'x' })).toBe(contentKey(s));
  });
});
