import { Search, X } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export function SearchField({
  value,
  onChange,
  label,
  className,
  ...props
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
} & Omit<ComponentProps<"input">, "value" | "onChange">) {
  return (
    <div
      className={cn(
        "flex h-9 items-center gap-2 rounded-lg border border-input bg-background/60 pl-2.5 pr-1 text-[13px] transition-shadow focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/30 max-md:h-11 max-md:text-base",
        className,
      )}
    >
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        {...props}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear"
          onClick={() => onChange("")}
          className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:size-10"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}
