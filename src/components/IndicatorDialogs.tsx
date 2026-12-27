import { useEffect, useState } from 'react';
import { INDICATORS, INDICATOR_MAP, type IndicatorInstance } from '../indicators';

export function Modal({ title, onClose, children, footer }: { title: string; onClose(): void; children: React.ReactNode; footer?: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function IndicatorPicker({ onAdd, onClose, current }: { onAdd(defId: string): void; onClose(): void; current: IndicatorInstance[] }) {
  const [q, setQ] = useState('');
  const list = INDICATORS.filter((d) => (d.title + d.name).toLowerCase().includes(q.toLowerCase()));
  const group = (overlay: boolean) => list.filter((d) => d.overlay === overlay);
  const count = (id: string) => current.filter((x) => x.defId === id).length;
  const renderItem = (d: (typeof INDICATORS)[number]) => (
    <div key={d.id} className="picker-item" onClick={() => onAdd(d.id)}>
      <span>{d.title}</span>
      {count(d.id) > 0 && <span className="badge">{count(d.id)}</span>}
    </div>
  );
  return (
    <Modal title="技術指標" onClose={onClose}>
      <input className="picker-search" autoFocus placeholder="搜尋指標" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="picker-list">
        {group(true).length > 0 && <div className="picker-group">疊加於主圖</div>}
        {group(true).map(renderItem)}
        {group(false).length > 0 && <div className="picker-group">副圖指標</div>}
        {group(false).map(renderItem)}
      </div>
    </Modal>
  );
}

export function IndicatorSettings({ inst, onSave, onClose }: { inst: IndicatorInstance; onSave(i: IndicatorInstance): void; onClose(): void }) {
  const def = INDICATOR_MAP[inst.defId];
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(inst.params).map(([k, v]) => [k, String(v)]))
  );
  const [colors, setColors] = useState(inst.colors);

  const save = () => {
    const parsed: Record<string, number> = {};
    for (const p of def.params) {
      let v = Number(params[p.key]);
      if (!isFinite(v)) v = p.default;
      if (p.min != null) v = Math.max(p.min, v);
      if (p.max != null) v = Math.min(p.max, v);
      if ((p.step ?? 1) >= 1) v = Math.round(v);
      parsed[p.key] = v;
    }
    onSave({ ...inst, params: parsed, colors });
  };

  return (
    <Modal
      title={def.title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={save}>確定</button>
        </>
      }
    >
      {def.params.length > 0 && <div className="settings-section">參數</div>}
      {def.params.map((p) => (
        <label key={p.key} className="settings-row">
          <span>{p.label}</span>
          <input
            type="number"
            value={params[p.key]}
            step={p.step}
            min={p.min}
            max={p.max}
            onChange={(e) => setParams({ ...params, [p.key]: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        </label>
      ))}
      <div className="settings-section">樣式</div>
      {def.outputs.filter((o) => o.style !== 'histogram' && o.style !== 'tower').map((o) => (
        <label key={o.key} className="settings-row">
          <span>{o.label}</span>
          <input type="color" value={colors[o.key] ?? o.color} onChange={(e) => setColors({ ...colors, [o.key]: e.target.value })} />
        </label>
      ))}
    </Modal>
  );
}
