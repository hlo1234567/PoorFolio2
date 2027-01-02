import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  title?: string;
  disabled?: boolean;
  danger?: boolean;
  onClick(): void;
}

/** 下拉選單. groups 之間以分隔線隔開 */
export default function DropdownMenu({ label, title, groups }: { label: React.ReactNode; title: string; groups: MenuItem[][] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 面板在畫面底部, 下方放不下就往上開
  useLayoutEffect(() => {
    if (!open) return;
    const b = btnRef.current!.getBoundingClientRect();
    const m = menuRef.current!;
    const below = window.innerHeight - b.bottom - 12;
    const above = b.top - 12;
    const down = m.scrollHeight <= below || below >= above;
    setPos({
      left: Math.max(8, Math.min(b.left, window.innerWidth - m.offsetWidth - 8)),
      maxHeight: down ? below : above,
      ...(down ? { top: b.bottom + 4 } : { bottom: window.innerHeight - b.top + 4 }),
    });
    m.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close();
    };
    window.addEventListener('mousedown', outside);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', outside);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      setOpen(false);
      btnRef.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = [...menuRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    }
  };

  return (
    <>
      <button
        ref={btnRef}
        className="tool-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen(!open)}
      >
        {label} ▾
      </button>
      {open && (
        <div ref={menuRef} className="strategy-menu" role="menu" style={pos} onKeyDown={onKeyDown}>
          {groups.map((items, g) => (
            <div key={g} className="menu-group" role="group">
              {items.map((x) => (
                <button
                  key={x.label}
                  role="menuitem"
                  className={x.danger ? 'danger' : ''}
                  title={x.title}
                  disabled={x.disabled}
                  onClick={() => {
                    setOpen(false);
                    x.onClick();
                  }}
                >
                  {x.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
