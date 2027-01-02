import { useEffect, useState } from 'react';
import { INDICATORS, INDICATOR_MAP } from '../indicators';
import { inverseOf, type LogicIssue, type RulePlace } from '../strategy/logic';
import { pairRoles } from '../strategy/roles';
import { cond, ind, price, value } from '../strategy/presets';
import SymbolInput from './SymbolInput';
import { OP_LABEL, PRICE_LABEL, type CompareOp, type Condition, type Operand, type PriceField, type RuleGroup, type Strategy, type Wave } from '../strategy/types';

/** 數字輸入框: 打字過程中保留原字串, 合法時才回傳 */
export function NumInput({
  value: v,
  onChange,
  step,
  min,
  width = 70,
  disabled,
}: {
  value: number;
  onChange(v: number): void;
  step?: number;
  min?: number;
  width?: number;
  disabled?: boolean;
}) {
  const [text, setText] = useState(String(v));
  useEffect(() => {
    if (Number(text) !== v) setText(String(v));
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      className="num"
      type="number"
      style={{ width }}
      value={text}
      step={step}
      min={min}
      disabled={disabled}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && isFinite(n) && (min == null || n >= min)) onChange(n);
      }}
      onBlur={() => setText(String(v))}
    />
  );
}

function operandSelectValue(o: Operand) {
  if (o.kind === 'price') return `price:${o.field}`;
  if (o.kind === 'value') return o.value === 0 ? 'zero' : 'value';
  return `ind:${o.defId}`;
}

function OperandEditor({ operand, onChange }: { operand: Operand; onChange(o: Operand): void }) {
  const select = (
    <select
      value={operandSelectValue(operand)}
      onChange={(e) => {
        const [kind, id] = e.target.value.split(':');
        if (kind === 'price') onChange(price(id as PriceField));
        else if (kind === 'zero') onChange(value(0));
        else if (kind === 'value') onChange(value(operand.kind === 'value' && operand.value !== 0 ? operand.value : 50));
        else onChange(ind(id));
      }}
    >
      <optgroup label="價格">
        {Object.entries(PRICE_LABEL).map(([k, label]) => (
          <option key={k} value={`price:${k}`}>{label}</option>
        ))}
      </optgroup>
      <optgroup label="數值">
        <option value="zero">0 軸</option>
        <option value="value">固定數值</option>
      </optgroup>
      <optgroup label="技術指標">
        {INDICATORS.map((d) => (
          <option key={d.id} value={`ind:${d.id}`}>{d.title}</option>
        ))}
      </optgroup>
    </select>
  );

  if (operand.kind === 'value' && operand.value !== 0) {
    return (
      <span className="operand">
        {select}
        <NumInput value={operand.value} step={0.1} width={80} onChange={(v) => onChange({ ...operand, value: v })} />
      </span>
    );
  }
  if (operand.kind === 'price' || operand.kind === 'value') return <span className="operand">{select}</span>;

  const def = INDICATOR_MAP[operand.defId];
  return (
    <span className="operand">
      {select}
      {def.outputs.length > 1 && (
        <select value={operand.output} onChange={(e) => onChange({ ...operand, output: e.target.value })}>
          {def.outputs.map((o) => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>
      )}
      {def.params.map((p) => (
        <span key={p.key} className="param" title={p.label}>
          <span className="param-label">{p.label.replace(/\s*\(.*\)/, '')}</span>
          <NumInput
            value={operand.params[p.key]}
            step={p.step}
            min={p.min}
            width={52}
            onChange={(v) => onChange({ ...operand, params: { ...operand.params, [p.key]: v } })}
          />
        </span>
      ))}
    </span>
  );
}

function ConditionRow({ c, bad, onChange, onRemove }: { c: Condition; bad: boolean; onChange(c: Condition): void; onRemove(): void }) {
  return (
    <div className={`cond-row ${bad ? 'bad' : ''}`}>
      <OperandEditor operand={c.left} onChange={(left) => onChange({ ...c, left })} />
      <select className="op" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as CompareOp })}>
        {Object.entries(OP_LABEL).map(([k, label]) => (
          <option key={k} value={k}>{label}</option>
        ))}
      </select>
      <OperandEditor operand={c.right} onChange={(right) => onChange({ ...c, right })} />
      <button className="icon-btn danger" title="刪除條件" onClick={onRemove}>✕</button>
    </div>
  );
}

function RuleGroupEditor({ title, hint, group, issues, onChange }: { title: string; hint: string; group: RuleGroup; issues: LogicIssue[]; onChange(g: RuleGroup): void }) {
  return (
    <section className={`rule-group ${issues.some((x) => x.level === 'error') ? 'bad' : ''}`}>
      <div className="rule-head">
        <span className="rule-title">{title}</span>
        <span className="muted">{hint}</span>
        <span className="spacer" />
        {group.conditions.length > 1 && (
          <div className="seg">
            <button className={group.logic === 'and' ? 'on' : ''} onClick={() => onChange({ ...group, logic: 'and' })}>全部符合 (AND)</button>
            <button className={group.logic === 'or' ? 'on' : ''} onClick={() => onChange({ ...group, logic: 'or' })}>任一符合 (OR)</button>
          </div>
        )}
      </div>
      {group.conditions.length === 0 && <div className="muted empty-rule">尚無條件</div>}
      {group.conditions.map((c, i) => (
        <div key={c.id}>
          {i > 0 && <div className="logic-tag">{group.logic === 'and' ? '且' : '或'}</div>}
          <ConditionRow
            c={c}
            bad={issues.some((x) => x.conditionIds.includes(c.id))}
            onChange={(nc) => onChange({ ...group, conditions: group.conditions.map((x) => (x.id === c.id ? nc : x)) })}
            onRemove={() => onChange({ ...group, conditions: group.conditions.filter((x) => x.id !== c.id) })}
          />
        </div>
      ))}
      {issues.map((x, i) => (
        <div key={i} className={x.level === 'error' ? 'logic-error' : 'warn'}>{x.level === 'error' ? '⛔' : '⚠'} {x.message}</div>
      ))}
      <button
        className="add-cond"
        onClick={() => onChange({ ...group, conditions: [...group.conditions, cond(ind('sma', { length: 5 }), 'crossAbove', ind('sma', { length: 20 }))] })}
      >
        ＋ 新增條件
      </button>
    </section>
  );
}

function OptionalPct({ label, v, onChange }: { label: string; v: number | null; onChange(v: number | null): void }) {
  return (
    <label className="field">
      <input type="checkbox" checked={v != null} onChange={(e) => onChange(e.target.checked ? 10 : null)} />
      <span>{label}</span>
      <NumInput value={v ?? 10} min={0.1} step={0.5} width={64} disabled={v == null} onChange={onChange} />
      <span className="muted">%</span>
    </label>
  );
}

/** 大波段: 主要買賣之外, 另外撥一部分資金長抱 B. 用句子把規則寫清楚, 數字可以直接改 */
function WaveEditor({ pair, wave: w, onChange }: { pair: NonNullable<Strategy['pair']>; wave: Wave; onChange(w: Wave | null): void }) {
  const a = pair.symbolA || 'A';
  const b = pair.symbolB || 'B';
  const num = (key: keyof Wave, max: number) => <NumInput value={w[key]} min={1} width={60} onChange={(v) => onChange({ ...w, [key]: Math.min(Math.round(v), max) })} />;
  return (
    <section className="rule-group wave-rules">
      <div className="rule-head">
        <span className="rule-title">大波段：另外撥一部分資金長抱 {b}</span>
        <span className="spacer" />
        <button className="link-btn" title="拿掉後只剩主要的買賣；儲存之前都可以用「放棄修改」復原" onClick={() => onChange(null)}>移除大波段</button>
      </div>
      <div className="muted">目的是大漲時抱得住，不會被短線訊號洗出去。和下面的買賣條件分開計算，兩邊可以同時持有 {b}。</div>
      <ol>
        <li>資金：用總資產的 {num('pct', 100)} %，現金不夠就用剩下的</li>
        <li>買進：{a} 收盤價高於 {num('lookback', 2000)} 根 K 棒之前 (日線 252 根約一年){pair.lamp && '，而且不是紅燈'}</li>
        <li>賣出：{b} 收盤價從最高點回落 {num('trailPct', 100)} %，或第 2 點不再成立</li>
        <li>回落賣出後，{b} 收盤價創 {num('reentry', 2000)} 根 K 棒新高才再買回</li>
      </ol>
      <div className="muted">右邊的停損、停利不會用在這部分。圖上的買賣點以「波段買」「波段賣」標示。</div>
    </section>
  );
}

export default function StrategyEditor({ strategy: s, issues, onChange, chartSymbol }: { strategy: Strategy; issues: LogicIssue[]; onChange(s: Strategy): void; chartSymbol: string }) {
  const set = <K extends keyof Strategy>(k: K, v: Strategy[K]) => onChange({ ...s, [k]: v });
  const sell = s.direction === 'long' ? '賣出' : '回補';
  const buy = s.direction === 'long' ? '買進' : '放空';
  const pair = s.pair ?? null;
  const at = (place: RulePlace) => issues.filter((x) => x.place === place);
  const setPair = (p: Partial<NonNullable<Strategy['pair']>>) => onChange({ ...s, pair: { ...pair!, ...p } });
  const enablePair = () =>
    onChange({
      ...s,
      direction: 'long',
      pair: {
        symbolA: chartSymbol,
        symbolB: inverseOf(chartSymbol),
        entryB: { logic: 'and', conditions: [] },
        exitB: { logic: 'and', conditions: [] },
      },
    });

  const roles = pairRoles(s);
  return (
    <div className="strategy-editor">
      <div className="editor-rules">
        <div className="field-row">
          <label className="field">
            <span>策略名稱</span>
            <input className="text" value={s.name} onChange={(e) => set('name', e.target.value)} />
          </label>
          <div className="seg" title="一檔: 看哪檔就買賣哪檔。兩檔: 用一檔看訊號、買賣另一檔，或兩檔輪流買賣 (共用一筆資金、同時只持有一檔)">
            <button className={!pair ? 'on' : ''} onClick={() => set('pair', null)}>一檔股票</button>
            <button className={pair ? 'on' : ''} onClick={() => !pair && enablePair()}>兩檔股票</button>
          </div>
          {!pair && (
            <div className="seg">
              <button className={s.direction === 'long' ? 'on' : ''} onClick={() => set('direction', 'long')}>做多</button>
              <button className={s.direction === 'short' ? 'on' : ''} onClick={() => set('direction', 'short')}>做空</button>
            </div>
          )}
        </div>
        {!pair && (
          <>
            <RuleGroupEditor title={`${buy}條件`} hint={`空手時，K 棒收盤符合條件就${buy}`} group={s.entry} issues={at('entry')} onChange={(g) => set('entry', g)} />
            <RuleGroupEditor title={`${sell}條件`} hint={`持有時，K 棒收盤符合條件就${sell}`} group={s.exit} issues={at('exit')} onChange={(g) => set('exit', g)} />
          </>
        )}
        {pair && (
          <>
            <label className="check" title="每天收盤用 A 的兩條均線判斷燈號, 決定能不能買、用多少資金">
              <input type="checkbox" checked={!!pair.lamp} onChange={(e) => setPair({ lamp: e.target.checked ? { fast: 50, slow: 200, yellowPct: 25 } : null })} /> 用 {pair.symbolA || 'A'} 的紅綠燈控制買進資金
            </label>
            {pair.lamp && (
              <>
                <div className="field-row">
                  <label className="field">
                    <span>短均線</span>
                    <NumInput value={pair.lamp.fast} min={1} width={64} onChange={(v) => setPair({ lamp: { ...pair.lamp!, fast: Math.round(v) } })} />
                  </label>
                  <label className="field">
                    <span>長均線</span>
                    <NumInput value={pair.lamp.slow} min={1} width={64} onChange={(v) => setPair({ lamp: { ...pair.lamp!, slow: Math.round(v) } })} />
                  </label>
                  <label className="field">
                    <span>黃燈使用資金</span>
                    <NumInput value={pair.lamp.yellowPct} min={0} step={5} width={64} onChange={(v) => setPair({ lamp: { ...pair.lamp!, yellowPct: Math.min(v, 100) } })} />
                    <span className="muted">%</span>
                  </label>
                </div>
                <div className="muted">
                  🟢 短均線在長均線之上：用右邊「每次下單」的資金。🟡 短均線在長均線之下、但收盤站上短均線：改用黃燈資金。🔴 短均線在長均線之下、收盤也低於短均線：不買進，有持股就賣出。
                </div>
              </>
            )}
            {/* 大波段只給已經用到它的策略 (內建 / 匯入的) 看與調整, 不開放新增: 換到半導體以外的市場, 進場時機沒有比隨機好 */}
            {pair.wave && <WaveEditor pair={pair} wave={pair.wave} onChange={(wave) => setPair({ wave })} />}
            <div className="pair-note muted">
              兩檔共用一筆資金、同時只持有一檔 (只做多)。持有其中一檔時，另一檔的買進訊號一出現就先賣出、再用賣出所得買進另一檔；
              空手時哪一檔的買進條件成立就買哪一檔。條件預設各自用該檔自己的 K 線與指標計算，也可以勾選讓 B 改用 A 的指標。
              A 不設買進條件時只當訊號來源，買進持有改以 B 比較。
            </div>
            <div className="pair-leg">
              <div className="pair-leg-head">
                <span className="rule-title">標的 A</span>
                <SymbolInput value={pair.symbolA} onChange={(v) => setPair({ symbolA: v })} />
                <span className="role-tag">{roles!.aTrades ? '會買賣' : roles!.aSignals ? '只看訊號，不買賣' : '沒有用到'}</span>
              </div>
              <RuleGroupEditor title={`${pair.symbolA || 'A'} 買進`} hint="以 A 的 K 線計算" group={s.entry} issues={at('entry')} onChange={(g) => set('entry', g)} />
              <RuleGroupEditor title={`${pair.symbolA || 'A'} 賣出`} hint="持有 A 時，條件成立即賣出" group={s.exit} issues={at('exit')} onChange={(g) => set('exit', g)} />
            </div>
            <div className="pair-leg">
              <div className="pair-leg-head">
                <span className="rule-title">標的 B</span>
                <SymbolInput value={pair.symbolB} onChange={(v) => setPair({ symbolB: v })} />
                <span className="role-tag">{roles!.bTrades ? '會買賣' : '還沒有買進條件'}</span>
                <label className="check" title="勾選後, B 的買賣條件改用 A 的 K 線與指標計算 (例如 SOXS 的買賣看 SOXL 的均線)">
                  <input type="checkbox" checked={!!pair.bUsesA} onChange={(e) => setPair({ bUsesA: e.target.checked })} /> 用 {pair.symbolA || 'A'} 的指標判斷
                </label>
              </div>
              <RuleGroupEditor title={`${pair.symbolB || 'B'} 買進`} hint={pair.bUsesA ? `以 ${pair.symbolA || 'A'} 的 K 線計算` : '以 B 的 K 線計算'} group={pair.entryB} issues={at('entryB')} onChange={(g) => setPair({ entryB: g })} />
              <RuleGroupEditor title={`${pair.symbolB || 'B'} 賣出`} hint="持有 B 時，條件成立即賣出" group={pair.exitB} issues={at('exitB')} onChange={(g) => setPair({ exitB: g })} />
              <label className="check" title="沒有買賣訊號、手上空著的時候, 只要趨勢成立就用部分資金持有 B; 主要的買進訊號一出現會先賣掉, 再照常買進">
                <input
                  type="checkbox"
                  checked={!!pair.trend}
                  onChange={(e) =>
                    setPair({ trend: e.target.checked ? { pct: 30, when: { logic: 'and', conditions: [cond(ind('sma', { length: 10 }), 'gt', ind('sma', { length: 100 }))] }, trailPct: 30 } : null })
                  }
                />{' '}
                空手時順勢持有 {pair.symbolB || 'B'}
              </label>
              {pair.trend && (
                <>
                  <RuleGroupEditor title="順勢條件" hint={`條件成立期間持有，以 ${pair.symbolB || 'B'} 的 K 線計算`} group={pair.trend.when} issues={at('trend')} onChange={(when) => setPair({ trend: { ...pair.trend!, when } })} />
                  <div className="field-row">
                    <label className="field">
                      <span>使用資金</span>
                      <NumInput value={pair.trend.pct} min={1} step={5} width={64} onChange={(v) => setPair({ trend: { ...pair.trend!, pct: Math.min(v, 100) } })} />
                      <span className="muted">%</span>
                    </label>
                    <OptionalPct label="從高點回落賣出" v={pair.trend.trailPct} onChange={(v) => setPair({ trend: { ...pair.trend!, trailPct: v } })} />
                  </div>
                  <div className="muted">回落以收盤價計算；賣出後要再創新高，或趨勢重新成立才買回。右邊的停損、停利不套用在順勢買進。</div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      <div className="editor-settings">
        <div className="settings-block">
          <div className="block-title">風險控管</div>
          <OptionalPct label="停損" v={s.stopLossPct} onChange={(v) => set('stopLossPct', v)} />
          <OptionalPct label="停利" v={s.takeProfitPct} onChange={(v) => set('takeProfitPct', v)} />
        </div>

        <div className="settings-block">
          <div className="block-title">資金</div>
          <label className="field">
            <span>初始資金</span>
            <NumInput value={s.initialCapital} min={1} step={10000} width={110} onChange={(v) => set('initialCapital', v)} />
          </label>
          <label className="field">
            <span>每次下單</span>
            <select value={s.sizing.mode} onChange={(e) => set('sizing', { mode: e.target.value as Strategy['sizing']['mode'], value: { percent: 100, shares: 1000, amount: 100000, vol: 80 }[e.target.value as Strategy['sizing']['mode']] })}>
              <option value="percent">資金比例 %</option>
              <option value="shares">固定股數</option>
              <option value="amount">固定金額</option>
              <option value="vol">依波動率 (目標 %)</option>
            </select>
            <NumInput value={s.sizing.value} min={0} width={90} onChange={(v) => set('sizing', { ...s.sizing, value: v })} />
          </label>
          {s.sizing.mode === 'vol' && (
            <div className="muted">資金比例 = 目標 ÷ 近 20 根年化波動率，最多 100%；進場時決定，持有期間不調整</div>
          )}
        </div>

        <div className="settings-block">
          <div className="block-title">
            交易成本
            <span className="spacer" />
            <button className="link-btn" onClick={() => onChange({ ...s, feePct: 0.1425, minFee: 20, taxPct: 0.3 })}>台股</button>
            <button className="link-btn" onClick={() => onChange({ ...s, feePct: 0, minFee: 0, taxPct: 0 })}>美股/免手續費</button>
          </div>
          <label className="field">
            <span>手續費</span>
            <NumInput value={s.feePct} min={0} step={0.01} width={72} onChange={(v) => set('feePct', v)} />
            <span className="muted">%　最低</span>
            <NumInput value={s.minFee} min={0} width={56} onChange={(v) => set('minFee', v)} />
          </label>
          <label className="field">
            <span>交易稅 (賣出)</span>
            <NumInput value={s.taxPct} min={0} step={0.05} width={72} onChange={(v) => set('taxPct', v)} />
            <span className="muted">%</span>
          </label>
        </div>

        <div className="settings-block">
          <div className="block-title">執行</div>
          <label className="field">
            <span>成交價</span>
            <select value={s.fillAt} onChange={(e) => set('fillAt', e.target.value as Strategy['fillAt'])}>
              <option value="nextOpen">下一根開盤價</option>
              <option value="close">訊號當根收盤價</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
