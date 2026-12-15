/**
 * Accessible text prompt dialog, replacing native browser prompts for names and tags.
 */

import { useId, useRef, useState, type FormEvent } from 'react';
import { Dialog } from './Dialog';

interface PromptDialogProps {
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptDialog({
  title,
  label,
  initialValue = '',
  placeholder,
  confirmLabel = 'Save',
  onSubmit,
  onCancel,
}: PromptDialogProps) {
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initialValue);
  const trimmed = value.trim();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trimmed) return;
    onSubmit(trimmed);
  }

  return (
    <Dialog
      title={title}
      onClose={onCancel}
      className="modal--confirm"
      initialFocusRef={inputRef}
      footer={
        <>
          <button type="button" className="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" form={formId} className="button button--primary" disabled={!trimmed}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <form id={formId} className="dialog__form" onSubmit={handleSubmit}>
        <label className="field">
          <span className="field__label">{label}</span>
          <input
            ref={inputRef}
            className="input"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </form>
    </Dialog>
  );
}
