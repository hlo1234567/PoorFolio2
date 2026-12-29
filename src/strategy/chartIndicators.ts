import { INDICATOR_MAP, createInstance, type IndicatorInstance } from '../indicators';
import type { Operand, Strategy } from './types';

/** 使用者在「只顯示策略指標」時對圖表做的調整 (每個策略各一份, 不影響策略條件) */
export interface StrategyView {
  tweaks: Record<string, { hidden?: boolean; colors?: Record<string, string>; removed?: boolean }>; // key = 策略指標的 uid
  extra: IndicatorInstance[]; // 另外加上去的指標
}

export const EMPTY_VIEW: StrategyView = { tweaks: {}, extra: [] };

/** 策略條件 (含雙標的的 B) 用到的指標, 相同指標與參數只列一次. uid 由指標與參數決定, 所以重算後不變 */
export function strategyIndicators(s: Strategy): IndicatorInstance[] {
  const out: IndicatorInstance[] = [];
  const groups = [s.entry, s.exit, s.pair?.entryB, s.pair?.exitB, s.pair?.trend?.when];
  const lamp = s.pair?.lamp;
  const lampMas = (lamp ? [lamp.fast, lamp.slow] : []).map((length): Operand => ({ kind: 'indicator', defId: 'sma', params: { length }, output: 'ma' }));
  for (const o of [...groups.flatMap((g) => g?.conditions ?? []).flatMap((c) => [c.left, c.right]), ...lampMas]) {
    const def = o.kind === 'indicator' ? INDICATOR_MAP[o.defId] : undefined;
    if (o.kind !== 'indicator' || !def) continue;
    const params = Object.fromEntries(def.params.map((p) => [p.key, o.params[p.key] ?? p.default]));
    const uid = `strategy:${o.defId}:${Object.values(params).join(',')}`;
    if (!out.some((x) => x.uid === uid)) out.push({ ...createInstance(o.defId, out, params), uid });
  }
  return out;
}

const isOwn = (view: StrategyView, uid: string) => view.extra.some((x) => x.uid === uid);
const tweak = (view: StrategyView, uid: string, t: StrategyView['tweaks'][string]): StrategyView => ({
  ...view,
  tweaks: { ...view.tweaks, [uid]: { ...view.tweaks[uid], ...t } },
});

export function applyView(base: IndicatorInstance[], view: StrategyView): IndicatorInstance[] {
  const shown = base
    .filter((x) => !view.tweaks[x.uid]?.removed)
    .map((x) => {
      const t = view.tweaks[x.uid];
      return t ? { ...x, hidden: t.hidden ?? x.hidden, colors: { ...x.colors, ...t.colors } } : x;
    });
  return [...shown, ...view.extra];
}

export function removeFromView(view: StrategyView, uid: string): StrategyView {
  return isOwn(view, uid) ? { ...view, extra: view.extra.filter((x) => x.uid !== uid) } : tweak(view, uid, { removed: true });
}

export function toggleInView(view: StrategyView, uid: string, hidden: boolean): StrategyView {
  return isOwn(view, uid) ? { ...view, extra: view.extra.map((x) => (x.uid === uid ? { ...x, hidden } : x)) } : tweak(view, uid, { hidden });
}

/** 改顏色只是外觀; 改參數就不再是策略的指標, 換成一個另外加上的指標 */
export function editInView(view: StrategyView, before: IndicatorInstance, after: IndicatorInstance): StrategyView {
  if (isOwn(view, before.uid)) return { ...view, extra: view.extra.map((x) => (x.uid === before.uid ? after : x)) };
  if (Object.keys(after.params).every((k) => after.params[k] === before.params[k])) return tweak(view, before.uid, { colors: after.colors });
  const fresh = createInstance(after.defId, [], after.params);
  return { ...removeFromView(view, before.uid), extra: [...view.extra, { ...after, uid: fresh.uid }] };
}
