import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HardDrive, Trash2 } from 'lucide-react';

interface StackDeleteMenuProps {
  title?: string;
  /** Text beside the icon; omitted renders the compact icon-only button. */
  label?: string;
  disabled?: boolean;
  /** `keepVolumes` picks the second entry, which leaves the volumes behind. */
  onDelete: (keepVolumes: boolean) => void | Promise<void>;
}

interface MenuPosition {
  top: number;
  right: number;
}

const itemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 'var(--space-8)',
  textAlign: 'left',
  fontFamily: 'inherit',
  padding: 'var(--space-8) var(--space-12)',
  background: 'transparent',
  border: 'var(--border-width) solid transparent',
  borderRadius: 'var(--radius-sm)',
  cursor: 'pointer',
  transition:
    'background var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard)',
};

/**
 * The single stack delete control: opens a menu offering a delete that removes
 * the stack's own volumes and one that keeps them.
 *
 * The menu is a portal with fixed positioning because the stack list renders
 * rows in a card with `overflow: hidden`; an absolutely positioned dropdown
 * would be clipped for the last row.
 */
export const StackDeleteMenu: React.FC<StackDeleteMenuProps> = ({
  title = 'Delete stack',
  label,
  disabled = false,
  onDelete,
}) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    // The menu is fixed-positioned from the button's rect, so any scroll or
    // resize would leave it floating away from the button.
    const onLayoutChange = () => setOpen(false);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onLayoutChange, true);
    window.addEventListener('resize', onLayoutChange);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onLayoutChange, true);
      window.removeEventListener('resize', onLayoutChange);
    };
  }, [open]);

  // The stack list can be taller than the viewport, so a menu opened from the
  // last rows would land off screen. Measure it after it renders — before
  // paint, so there is no visible jump — and flip it above the button when it
  // does not fit below.
  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current?.getBoundingClientRect();
    const menu = menuRef.current?.getBoundingClientRect();
    if (!button || !menu) return;
    if (button.bottom + 6 + menu.height <= window.innerHeight - 8) return;
    const top = Math.max(8, button.top - menu.height - 6);
    setPosition((current) => (current && current.top !== top ? { ...current, top } : current));
  }, [open, position]);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    setOpen(true);
  };

  const pick = (keepVolumes: boolean) => {
    setOpen(false);
    void onDelete(keepVolumes);
  };

  const labelled = label !== undefined;

  return (
    <div style={{ display: 'inline-flex' }}>
      <button
        ref={buttonRef}
        className={labelled ? 'btn btn-danger' : 'btn btn-secondary btn-icon'}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        style={{ opacity: disabled ? 0.5 : 1 }}
      >
        <Trash2 size={15} color={labelled ? 'currentColor' : 'var(--text-bright)'} />
        {labelled && <span>{label}</span>}
      </button>

      {open &&
        position &&
        createPortal(
          <div
            ref={menuRef}
            className="stack-delete-menu"
            role="menu"
            aria-label={title}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: position.top,
              right: position.right,
              zIndex: 'var(--z-dropdown)',
              width: '272px',
              background: 'var(--bg-card)',
              border: 'var(--border-width) solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-modal)',
              padding: 'var(--space-6)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-2)',
              backdropFilter: 'var(--glass-blur)',
            }}
          >
            <div
              style={{
                fontSize: '0.72rem',
                fontWeight: 600,
                color: 'var(--text-dim)',
                padding: 'var(--space-4) var(--space-6)',
                textTransform: 'var(--text-transform-headers)',
                letterSpacing: '0.06em',
                whiteSpace: 'nowrap',
                textAlign: 'center',
              }}
            >
              Delete stack
            </div>
            <div
              style={{
                height: 'var(--border-width)',
                background: 'var(--border-subtle)',
                margin: '0 var(--space-2) var(--space-2)',
              }}
            />
            <button
              role="menuitem"
              style={itemStyle}
              onClick={(e) => {
                e.stopPropagation();
                pick(false);
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--accent-tint)';
                e.currentTarget.style.borderColor = 'var(--accent-border)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.borderColor = 'transparent';
              }}
            >
              <Trash2 size={14} color="var(--status-error)" style={{ marginTop: '2px', flexShrink: 0 }} />
              <span>
                <span style={{ display: 'block', fontSize: '0.82rem', fontWeight: 500, color: 'var(--status-error)' }}>
                  Delete and remove volumes
                </span>
                <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-dim)', lineHeight: 1.4 }}>
                  Removes the volumes only this stack uses.
                </span>
              </span>
            </button>
            <button
              role="menuitem"
              style={itemStyle}
              onClick={(e) => {
                e.stopPropagation();
                pick(true);
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--accent-tint)';
                e.currentTarget.style.borderColor = 'var(--accent-border)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.borderColor = 'transparent';
              }}
            >
              <HardDrive size={14} color="var(--primary)" style={{ marginTop: '2px', flexShrink: 0 }} />
              <span>
                <span style={{ display: 'block', fontSize: '0.82rem', fontWeight: 500, color: 'var(--text-main)' }}>
                  Delete, keep volumes
                </span>
                <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-dim)', lineHeight: 1.4 }}>
                  Leaves the volumes on the host.
                </span>
              </span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};

export default StackDeleteMenu;
