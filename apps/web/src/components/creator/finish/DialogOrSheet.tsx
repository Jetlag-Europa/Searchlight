import { X } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "@/components/creator/panel/parts";
import { useReturnFocus } from "@/components/creator/useReturnFocus";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

const TITLE = "font-poppins text-xl font-semibold tracking-normal";

/** Not the close button, whose tooltip would open too, nor a field, which brings the keyboard. */
function focusItself(e: Event): void {
  e.preventDefault();
  (e.currentTarget as HTMLElement).focus();
}

/** A dialog in the middle of the map, or a sheet from the bottom on phones. */
export function DialogOrSheet({
  title,
  onClose,
  className,
  children,
}: {
  title: ReactNode;
  /** None: something has to be chosen. */
  onClose?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const onOpenChange = (open: boolean) => {
    if (!open) onClose?.();
  };
  const returnFocus = useReturnFocus();
  const close = onClose && (
    <IconButton label="Close" onClick={onClose}>
      <X />
    </IconButton>
  );
  if (useIsMobile()) {
    return (
      <Drawer
        open
        onOpenChange={onOpenChange}
        shouldScaleBackground={false}
        dismissible={Boolean(onClose)}
      >
        <DrawerContent
          aria-describedby={undefined}
          onOpenAutoFocus={focusItself}
          onCloseAutoFocus={returnFocus}
          overlayClassName="bg-black/50"
          className="max-h-[92dvh] rounded-t-[20px] outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 pb-2 pl-5 pr-3 pt-3">
            <DrawerTitle className={cn(TITLE, "leading-tight")}>{title}</DrawerTitle>
            {close}
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
            {children}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        closeIcon={false}
        onOpenAutoFocus={focusItself}
        onCloseAutoFocus={returnFocus}
        overlayClassName="bg-black/50"
        className={cn(
          "flex max-h-[calc(100dvh-2rem)] max-w-[520px] flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-2xl outline-none sm:rounded-2xl",
          className,
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 py-4 pl-5 pr-3">
          <DialogTitle className={cn(TITLE, "min-w-0 truncate")}>{title}</DialogTitle>
          {close}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
