import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** A setting shown as its value; click for the controls. */
export function Disclosure({
  title,
  value,
  isOpen,
  children,
}: {
  title: ReactNode;
  value?: ReactNode;
  /** From the start. */
  isOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={isOpen} className="group/details border-b">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3.5 py-1.5 text-[13px] font-medium outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:min-h-12 max-md:px-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{title}</span>
        <span className="ml-auto shrink-0 font-normal tabular-nums text-muted-foreground">
          {value}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open/details:rotate-90 motion-reduce:transition-none"
        />
      </summary>
      <div className="px-3.5 pb-3 text-[13px] max-md:px-4">{children}</div>
    </details>
  );
}
