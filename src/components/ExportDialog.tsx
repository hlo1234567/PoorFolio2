import { useState } from 'react';
import type { Strategy } from '../strategy/types';
import { Modal } from './IndicatorDialogs';

interface Props {
  strategies: Strategy[];
  activeId: string | null;
  dirtyIds: Set<string>;
  onExport(list: Strategy[]): void;
  onClose(): void;
}

export default function ExportDialog({ strategies, activeId, dirtyIds, onExport, onClose }: Props) {
  const [picked, setPicked] = useState(() => new Set(activeId ? [activeId] : []));
  const list = strategies.filter((x) => picked.has(x.id));
  const all = list.length === strategies.length;
  const toggle = (id: string) =>
    setPicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Modal
      title="匯出策略"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!list.length} onClick={() => onExport(list)}>匯出 {list.length} 個</button>
        </>
      }
    >
      <div className="muted">選好後會下載一個檔案。在另一台電腦把檔案拖進 PoorFolio 畫面，或放進 PoorFolio 的 strategies 資料夾再打開即可。</div>
      <label className="export-item export-all">
        <input type="checkbox" checked={all} onChange={() => setPicked(new Set(all ? [] : strategies.map((x) => x.id)))} />
        全選
      </label>
      {strategies.map((x) => (
        <label key={x.id} className="export-item">
          <input type="checkbox" checked={picked.has(x.id)} onChange={() => toggle(x.id)} />
          <span>{x.name || '(未命名)'}</span>
          {dirtyIds.has(x.id) && <span className="warn">有未儲存的修改，會匯出儲存過的版本</span>}
        </label>
      ))}
    </Modal>
  );
}
