import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

interface DeleteButtonProps {
  title?: string;
  confirmTitle?: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  size?: number;
  /** Text beside the icon. Omitted keeps the icon-only button. */
  label?: string;
  /** Only applies when `label` is set; icon-only buttons stay secondary. */
  variant?: 'secondary' | 'danger';
}

const ARM_TIMEOUT_MS = 3000;

export const DeleteButton: React.FC<DeleteButtonProps> = ({
  title = 'Delete',
  confirmTitle = 'Click again to confirm',
  onConfirm,
  disabled = false,
  size = 14,
  label,
  variant = 'secondary',
}) => {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const disarm = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setArmed(false);
  };

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled || busy) return;

    if (!armed) {
      setArmed(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setArmed(false), ARM_TIMEOUT_MS);
      return;
    }

    disarm();
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  const isDisabled = disabled || busy;
  const labelled = label !== undefined;

  return (
    <button
      className={labelled ? `btn btn-${variant}` : 'btn btn-secondary btn-icon'}
      title={armed ? confirmTitle : title}
      onClick={handleClick}
      onBlur={disarm}
      disabled={isDisabled}
      style={{ opacity: isDisabled && !armed ? 0.5 : 1 }}
    >
      <Trash2
        size={size}
        color={labelled ? 'currentColor' : armed ? 'var(--status-error)' : 'var(--text-bright)'}
      />
      {labelled && <span>{armed ? 'Confirm' : label}</span>}
    </button>
  );
};

export default DeleteButton;
