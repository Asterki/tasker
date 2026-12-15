/**
 * Base modal dialog: portal-rendered, focus-trapped and wired into the shared
 * Escape stack so nested dialogs close one at a time.
 */

import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { FiX } from 'react-icons/fi';
import { useFocusTrap, useModalEscape } from './modal';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
  initialFocusRef?: RefObject<HTMLElement>;
  className?: string;
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  busy = false,
  initialFocusRef,
  className,
}: DialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(onClose);
  busyRef.current = busy;
  closeRef.current = onClose;

  useModalEscape(true, () => {
    if (!busyRef.current) closeRef.current();
  });
  useFocusTrap(true, dialogRef, initialFocusRef);

  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`modal${className ? ` ${className}` : ''}`}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal__header">
          <span className="modal__title" id={titleId}>
            {title}
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close dialog"
          >
            <FiX aria-hidden="true" />
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
