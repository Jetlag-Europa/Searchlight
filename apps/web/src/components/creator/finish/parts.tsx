import { Check } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "react-toastify";

import { IconTile } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Something to do with the finished map. */
export function Row({
  icon,
  title,
  detail,
  children,
  className,
}: {
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-16 items-center gap-3 px-5 py-2.5", className)}>
      <IconTile className="size-9 text-foreground max-md:size-9 [&_svg]:size-4">{icon}</IconTile>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <div className="text-xs text-muted-foreground">{detail}</div>
      </div>
      {children}
    </div>
  );
}

const DONE_MS = 2500;

/** A button that says when it is done, as a download or copy shows nothing by itself. */
export function DoneButton({
  icon,
  label,
  done,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  done: string;
  onClick: () => Promise<void> | void;
}) {
  const [isDone, setIsDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const run = async () => {
    try {
      await onClick();
    } catch {
      toast.error("That didn't work.");
      return;
    }
    setIsDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setIsDone(false), DONE_MS);
  };
  return (
    <Button
      variant="outline"
      className="h-9 px-3 text-[13px] [@media(pointer:coarse)]:h-11"
      onClick={() => void run()}
    >
      {isDone ? <Check className="text-emerald-400" /> : icon}
      <span aria-live="polite">{isDone ? done : label}</span>
    </Button>
  );
}
