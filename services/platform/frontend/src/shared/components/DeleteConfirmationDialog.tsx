import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useDialogFocus } from "../hooks/useDialogFocus";

type DeleteConfirmationState = {
  title: string;
  message: string;
  confirmLabel: string;
  tone: "danger" | "primary";
};

type DeleteConfirmationOptions = {
  message: string;
  confirmLabel?: string;
  title?: string;
  tone?: "danger" | "primary";
};

export function useDeleteConfirmation() {
  const dialogId = useId();
  const [state, setState] = useState<DeleteConfirmationState | null>(null);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const close = useCallback((confirmed: boolean) => {
    resolverRef.current?.(confirmed);
    resolverRef.current = null;
    setState(null);
  }, []);

  useEffect(() => () => {
    resolverRef.current?.(false);
    resolverRef.current = null;
  }, []);

  const confirmAction = useCallback(({ message, confirmLabel = "Confirm", title = "Confirm action", tone = "primary" }: DeleteConfirmationOptions) =>
    new Promise<boolean>((resolve) => {
      if (resolverRef.current) { resolve(false); return; }
      resolverRef.current = resolve;
      setState({ title, message, confirmLabel, tone });
    }), []);
  const confirmDelete = useCallback(({ message, confirmLabel = "Delete", title = "Confirm deletion" }: DeleteConfirmationOptions) =>
    confirmAction({ message, confirmLabel, title, tone: "danger" }), [confirmAction]);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: Boolean(state),
    onClose: () => close(false)
  });

  const confirmationDialog = state && typeof document !== "undefined"
    ? createPortal(
      <div className="modal-backdrop delete-confirmation-backdrop" onClick={() => close(false)} role="presentation">
        <div
          aria-labelledby={`${dialogId}-title`}
          aria-describedby={`${dialogId}-description`}
          aria-modal="true"
          className={`modal-card delete-confirmation-modal is-${state.tone}`}
          onClick={(event) => event.stopPropagation()}
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
        >
          <div className="resource-modal-header">
            <div className="resource-modal-title">
              <div className="modal-title-info-row">
                <h2 className="dialog-title" id={`${dialogId}-title`}>{state.title}</h2>
              </div>
            </div>
          </div>
          <div className="delete-confirmation-body">
            {state.tone === "danger" && <span className="delete-confirmation-icon" aria-hidden="true"><IconAlertTriangle size={17} /></span>}
            <p id={`${dialogId}-description`}>{state.message}</p>
          </div>
          <div className="delete-confirmation-actions">
            <button className="ghost-button" onClick={() => close(false)} type="button">
              Cancel
            </button>
            <button className={state.tone === "danger" ? "primary-button danger-button" : "primary-button"} onClick={() => close(true)} type="button">
              {state.confirmLabel}
            </button>
          </div>
        </div>
      </div>,
      document.body
    )
    : null;

  return { confirmAction, confirmDelete, confirmationDialog };
}
