import type { UserCard } from "@searchlight/shared";
import { useState } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

function Avatar({ url, name }: { url: string; name: string }) {
  // Saved at login, so a picture changed since may be gone.
  const [broken, setBroken] = useState(false);
  if (!url || broken) {
    return (
      <span
        aria-hidden="true"
        className="grid size-10 shrink-0 place-items-center rounded-full bg-muted font-semibold uppercase text-muted-foreground"
      >
        {Array.from(name)[0]}
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      className="size-10 shrink-0 rounded-full object-cover"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

/** A user's name that shows who they are on hover, tap or Enter. Plain text without a `card`. */
export function UserName({ name, card }: { name: string; card: UserCard | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (!card) return <>{name}</>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        className="rounded-sm underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
        onClick={(e) => {
          // Keeps a <summary> around it from toggling, and Radix from closing
          // the card a mouse has already opened by hovering.
          e.preventDefault();
          if ((e.nativeEvent as PointerEvent).pointerType !== "mouse") setOpen(!open);
        }}
      >
        {name}
      </PopoverTrigger>
      {/* The focus stays where it is: hovering mustn't move it. */}
      <PopoverContent
        aria-label={name}
        className="flex w-auto max-w-72 items-center gap-3 [animation-delay:150ms] [animation-fill-mode:backwards]"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <Avatar key={card.avatarUrl} url={card.avatarUrl} name={card.displayName || name} />
        <div className="min-w-0">
          {card.displayName && <p className="break-words font-medium">{card.displayName}</p>}
          <p className="break-words text-xs text-muted-foreground">{name}</p>
          {card.servers.length > 0 && (
            <p className="mt-1 break-words text-xs">{card.servers.join(", ")}</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
