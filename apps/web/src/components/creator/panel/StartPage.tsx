import { ChevronLeft } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { IconButton } from "@/components/creator/panel/parts";

/** A page of the start screen with a way back, also with Escape. */
export function StartPage({
  title,
  onBack,
  children,
}: {
  title: ReactNode;
  onBack: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Radix has taken the key when it closed a dialog on top.
      if (e.key === "Escape" && !e.defaultPrevented) onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack]);

  return (
    <>
      <div className="-ml-2 mb-3 flex items-center gap-1">
        <IconButton label="Back" onClick={onBack}>
          <ChevronLeft />
        </IconButton>
        <h1 className="font-poppins text-xl font-semibold">{title}</h1>
      </div>
      {children}
    </>
  );
}
