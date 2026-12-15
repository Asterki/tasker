/**
 * Shared modal stack and focus trap: Escape closes only the top-most dialog
 * and does not leak to app-level shortcuts or stacked dialogs.
 */

import { useEffect, useRef, type RefObject } from 'react';

interface ModalEntry {
  onClose: () => void;
}

const stack: ModalEntry[] = [];
const focusStack: symbol[] = [];
let listening = false;

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const top = stack[stack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  top.onClose();
}

function listen(): void {
  if (listening || typeof window === 'undefined') return;
  window.addEventListener('keydown', onKeyDown, true);
  listening = true;
}

function unlisten(): void {
  if (!listening) return;
  window.removeEventListener('keydown', onKeyDown, true);
  listening = false;
}

export function useModalEscape(active: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const entry: ModalEntry = { onClose: () => closeRef.current() };
    stack.push(entry);
    listen();
    return () => {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      if (stack.length === 0) unlisten();
    };
  }, [active]);
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useFocusTrap(
  active: boolean,
  ref: RefObject<HTMLElement>,
  initialFocusRef?: RefObject<HTMLElement>,
): void {
  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const token = Symbol('focus-trap');
    focusStack.push(token);
    const previous = document.activeElement as HTMLElement | null;
    const initial = initialFocusRef?.current;
    if (initial && initial.isConnected) {
      initial.focus();
    } else if (!node.contains(document.activeElement)) {
      node.focus();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !ref.current) return;
      if (focusStack[focusStack.length - 1] !== token) return;
      const focusable = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (focusable.length === 0) {
        event.preventDefault();
        ref.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (!focusable.includes(current as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const index = focusStack.indexOf(token);
      if (index >= 0) focusStack.splice(index, 1);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [active, ref, initialFocusRef]);
}
