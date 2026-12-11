import { ChevronDown, ChevronUp } from "lucide-react";
import {
  type KeyboardEventHandler,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { Button } from "./Button";
import styles from "./Popover.module.css";

const CHEVRON_SIZE = 14;
const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;

export type PopoverPlacement = "auto" | "top" | "bottom";
export type PopoverTrigger = "text" | "icon" | "chevron";

type PopoverProps = {
  label: string;
  triggerIcon?: ReactNode;
  trigger?: PopoverTrigger;
  showChevron?: boolean;
  placement?: PopoverPlacement;
  triggerClassName?: string;
  contentClassName?: string;

  open: boolean;
  onOpenChange: (open: boolean) => void;

  triggerRef?: RefObject<HTMLButtonElement>;
  role?: "menu" | "dialog";
  onTriggerKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onContentKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onContentMouseDown?: MouseEventHandler<HTMLDivElement>;

  children: ReactNode;
};

export function Popover({
  label,
  triggerIcon,
  trigger = "text",
  showChevron = trigger === "text",
  placement = "auto",
  triggerClassName,
  contentClassName,
  open,
  onOpenChange,
  triggerRef,
  role = "dialog",
  onTriggerKeyDown,
  onContentKeyDown,
  onContentMouseDown,
  children,
}: PopoverProps) {
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const anchorRef = triggerRef ?? internalTriggerRef;

  const iconOnly = trigger !== "text";
  const hasChevron = trigger === "chevron" || showChevron;

  // Present the popup in the browser's top layer and position it
  // relative to the trigger without affecting the surrounding layout.
  useLayoutEffect(() => {
    if (!open) return;

    const anchor = anchorRef.current;
    const popup = popupRef.current;

    if (!anchor || !popup) return;

    popup.popover = "manual";

    if (!popup.matches(":popover-open")) {
      popup.showPopover();
    }

    const updatePlacement = () => {
      const rect = anchor.getBoundingClientRect();

      const spaceAbove = rect.top - POPOVER_GAP - VIEWPORT_MARGIN;
      const spaceBelow =
        window.innerHeight - rect.bottom - POPOVER_GAP - VIEWPORT_MARGIN;

      popup.style.removeProperty("--popover-available-height");

      const height = popup.getBoundingClientRect().height;

      const direction =
        placement === "auto"
          ? height > spaceBelow && spaceAbove > spaceBelow
            ? "top"
            : "bottom"
          : placement;

      const available = direction === "top" ? spaceAbove : spaceBelow;

      popup.style.setProperty(
        "--popover-available-height",
        `${Math.max(0, available)}px`,
      );

      popup.style.right = `${window.innerWidth - rect.right}px`;

      popup.style.top =
        direction === "bottom" ? `${rect.bottom + POPOVER_GAP}px` : "auto";

      popup.style.bottom =
        direction === "top"
          ? `${window.innerHeight - rect.top + POPOVER_GAP}px`
          : "auto";
    };

    updatePlacement();

    window.addEventListener("resize", updatePlacement);

    return () => {
      window.removeEventListener("resize", updatePlacement);
    };
  }, [open, placement, anchorRef]);

  // Native popovers remain in their original DOM hierarchy,
  // so containment checks also include the popup content.
  useEffect(() => {
    if (!open) return;

    const container = containerRef.current;

    const dismissOutside = (event: Event) => {
      if (!container?.contains(event.target as Node)) {
        onOpenChange(false);
      }
    };

    document.addEventListener("pointerdown", dismissOutside);
    const dismissOnFocusOut = (event: FocusEvent) => {
      if (!container?.contains(event.relatedTarget as Node | null)) {
        onOpenChange(false);
      }
    };

    // Menus also dismiss when focus leaves the document, such as Tab into browser chrome.
    if (role === "menu") {
      container?.addEventListener("focusout", dismissOnFocusOut);
    } else {
      document.addEventListener("focusin", dismissOutside);
    }

    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      if (role === "menu") {
        container?.removeEventListener("focusout", dismissOnFocusOut);
      } else {
        document.removeEventListener("focusin", dismissOutside);
      }
    };
  }, [open, onOpenChange, role]);

  const dismissOnEscape: KeyboardEventHandler = (event) => {
    if (!open || event.key !== "Escape") return;

    event.preventDefault();
    event.stopPropagation();

    onOpenChange(false);
    anchorRef.current?.focus();
  };

  return (
    <div ref={containerRef} className={styles.popover}>
      <Button
        ref={anchorRef}
        variant={iconOnly && !showChevron ? "icon" : "text"}
        className={triggerClassName}
        aria-label={label}
        aria-haspopup={role}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={iconOnly ? label : undefined}
        onClick={(event) => {
          // Pointer clicks do not focus buttons in every browser.
          if (!open && role === "dialog") {
            event.currentTarget.focus({ preventScroll: true });
          }
          onOpenChange(!open);
        }}
        onKeyDown={(event) => {
          onTriggerKeyDown?.(event);

          if (open) event.stopPropagation();

          if (!event.defaultPrevented) {
            dismissOnEscape(event);
          }
        }}
      >
        {trigger !== "chevron" && triggerIcon}
        {trigger === "text" && <span>{label}</span>}

        {hasChevron &&
          (open ? (
            <ChevronUp size={CHEVRON_SIZE} aria-hidden="true" />
          ) : (
            <ChevronDown size={CHEVRON_SIZE} aria-hidden="true" />
          ))}
      </Button>

      {open && (
        // biome-ignore lint/a11y/noStaticElementInteractions: The popup delegates keyboard interaction to its content.
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: The role is restricted to menu or dialog.
        <div
          id={panelId}
          ref={popupRef}
          className={[styles.popup, contentClassName].filter(Boolean).join(" ")}
          role={role}
          tabIndex={role === "dialog" ? -1 : undefined}
          aria-label={label}
          onMouseDown={onContentMouseDown}
          onKeyDown={(event) => {
            onContentKeyDown?.(event);

            // Prevent keyboard interactions inside the popup
            // from reaching the canvas shortcuts.
            event.stopPropagation();

            if (!event.defaultPrevented) {
              dismissOnEscape(event);
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
