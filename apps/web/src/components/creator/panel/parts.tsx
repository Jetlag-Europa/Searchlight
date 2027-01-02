import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { layerIcon } from "@/components/creator/icons";
import { inkOn } from "@/components/creator/panel/colors";
import { Tooltip } from "@/components/ui/tooltip";
import type { Layer } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/** An icon-only button; `label` is its tooltip and its name for screen readers. */
export function IconButton({
  label,
  keys,
  className,
  ...props
}: { label: string; keys?: string } & ComponentProps<"button">) {
  return (
    <Tooltip label={label} keys={keys}>
      <button
        type="button"
        aria-label={label}
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4 [@media(pointer:coarse)]:size-11",
          FOCUS,
          className,
        )}
        {...props}
      />
    </Tooltip>
  );
}

/** A rounded button for one of several choices, or to add one (`dashed`). */
export function Chip({
  on,
  dashed,
  className,
  ...props
}: { on?: boolean; dashed?: boolean } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-input px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-muted-foreground/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:px-3.5 [@media(pointer:coarse)]:text-sm",
        on && "border-[#3b4d6b] bg-secondary text-foreground",
        dashed && "border-dashed",
        FOCUS,
        className,
      )}
      {...props}
    />
  );
}

/** One of a few, shown side by side. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; name: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex gap-0.5 overflow-x-auto rounded-lg border bg-background/60 p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex h-7 min-w-fit flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-[13px]",
            FOCUS,
            "focus-visible:ring-offset-0",
          )}
        >
          {o.name}
          {o.count !== undefined && <Count>{o.count}</Count>}
        </button>
      ))}
    </div>
  );
}

export const Count = ({ children }: { children: number }) => (
  <span className="font-normal tabular-nums text-muted-foreground">
    {children.toLocaleString("en")}
  </span>
);

/** A block of the panel. */
export const Section = ({ className, ...props }: ComponentProps<"section">) => (
  <section
    className={cn("border-b px-3.5 py-3 last:border-b-0 max-md:px-4", className)}
    {...props}
  />
);

/** The colored square with a question's icon. */
export const IconTile = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    className={cn(
      "grid size-[26px] shrink-0 place-items-center rounded-[7px] bg-secondary/70 text-white max-md:size-[30px] [&_svg]:size-[15px]",
      className,
    )}
    {...props}
  />
);

/** The tile of a question, in its color. */
export function LayerTile({
  layer,
  className,
}: {
  layer: Pick<Layer, "color" | "family" | "icon" | "name">;
  className?: string;
}) {
  const Icon = layerIcon(layer);
  return (
    <IconTile
      className={cn("ring-1 ring-inset ring-white/15", className)}
      style={{ background: layer.color, color: inkOn(layer.color) }}
    >
      <Icon aria-hidden />
    </IconTile>
  );
}

/** A row that opens something. */
export function LinkRow({
  icon,
  detail,
  children,
  className,
  ...props
}: { icon?: ReactNode; detail?: ReactNode } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "group flex min-h-11 w-full items-center gap-2.5 px-3.5 text-left text-[13px] transition-colors hover:bg-accent/60 max-md:px-4 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        FOCUS,
        "focus-visible:ring-inset focus-visible:ring-offset-0",
        className,
      )}
      {...props}
    >
      {icon}
      <span className="shrink-0 font-medium">{children}</span>
      <span className="ml-auto min-w-0 truncate text-muted-foreground">{detail}</span>
      <ChevronRight aria-hidden />
    </button>
  );
}

/** A page of the panel with a way back; everything below its title scrolls. */
export function SubPanel({
  title,
  actions,
  onBack,
  children,
  footer,
}: {
  title: ReactNode;
  actions?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <>
      <header className="flex min-h-[52px] shrink-0 items-center gap-1.5 border-b px-2">
        <IconButton label="Back" onClick={onBack ?? (() => openPanel({ id: "home" }))}>
          <ChevronLeft />
        </IconButton>
        {/* Not an h2, which may not hold the field that some titles are. */}
        <div
          role="heading"
          aria-level={2}
          className="flex min-w-0 flex-1 items-center gap-2 font-poppins text-base font-semibold"
        >
          {title}
        </div>
        {actions}
      </header>
      <ScrollArea>{children}</ScrollArea>
      {footer && <footer className="shrink-0 border-t">{footer}</footer>}
    </>
  );
}

/** Says what is loading, or what didn't load. */
export function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="flex min-h-9 items-center gap-2.5 px-3.5 py-2 text-[13px] max-md:px-4">
      <span
        role="status"
        className={cn("min-w-0", onRetry ? "text-amber-400" : "text-muted-foreground")}
      >
        {text}
      </span>
      {onRetry && (
        <Chip className="ml-auto shrink-0" onClick={onRetry}>
          <RotateCw aria-hidden /> Try again
        </Chip>
      )}
    </div>
  );
}

/** What scrolls in the panel; long lists look for it. */
export const ScrollArea = ({ children }: { children: ReactNode }) => (
  <div
    data-scroll
    className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)] [scrollbar-color:hsl(var(--border))_transparent] [scrollbar-width:thin]"
  >
    <div>{children}</div>
  </div>
);
