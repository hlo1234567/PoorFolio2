import { useState } from 'react';
import type { LogicIssue } from '../strategy/logic';
import { Modal } from './IndicatorDialogs';

interface Props {
  name: string; // 有未儲存修改的策略
  suggestedName: string; // 另存時預設的名稱
  closing: boolean; // 使用者剛剛想關閉程式 (而不是切換策略)
  errors: LogicIssue[]; // 條件不合理時不能儲存
  onSave(): void;
  onSaveAs(name: string): void;
  onDiscard(): void;
  onCancel(): void;
}

/** 離開有未儲存修改的策略之前, 問要儲存、另存新策略, 還是不儲存 */
export default function UnsavedDialog({ name, suggestedName, closing, errors, onSave, onSaveAs, onDiscard, onCancel }: Props) {
  const [newName, setNewName] = useState<string | null>(null); // null = 還沒選「另存新策略」
  const blocked = errors.length > 0;
  const trimmed = newName?.trim();
  return (
    <Modal
      title="策略還沒儲存"
      onClose={onCancel}
      footer={
        newName == null ? (
          <>
            <button className="btn" onClick={onCancel}>取消</button>
            <button className="btn danger" onClick={onDiscard}>不儲存</button>
            <button className="btn" disabled={blocked} onClick={() => setNewName(suggestedName)}>另存新策略</button>
            <button className="btn primary" disabled={blocked} onClick={onSave}>儲存</button>
          </>
        ) : (
          <>
            <button className="btn" onClick={() => setNewName(null)}>返回</button>
            <button className="btn primary" disabled={!trimmed} onClick={() => trimmed && onSaveAs(trimmed)}>另存</button>
          </>
        )
      }
    >
      <p>「{name || '(未命名)'}」有還沒儲存的修改。</p>
      {closing && <p className="muted">選好之後就可以放心關閉 PoorFolio。</p>}
      {blocked && (
        <div className="warn">
          買賣條件不合理，所以不能儲存。按「取消」回去修正，或選「不儲存」放棄修改：
          {errors.map((x, i) => <div key={i}>• {x.message}</div>)}
        </div>
      )}
      {newName != null && (
        <label className="save-as-name">
          新策略的名稱
          <input className="text" autoFocus value={newName} onFocus={(e) => e.target.select()} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && trimmed && onSaveAs(trimmed)} />
          <span className="muted">「{name || '(未命名)'}」會維持上次儲存的內容</span>
        </label>
      )}
    </Modal>
  );
}
