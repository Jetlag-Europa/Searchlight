import { useStore } from "@nanostores/react";

import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { Button } from "@/components/ui/button";
import { $isElsewhere, keepAsCopy, loadTheirs } from "@/lib/creator/state/saving";

/** Asks which version to go on with once another tab changed the open map. */
export function ChangedElsewhere() {
  if (!useStore($isElsewhere)) return null;
  return (
    <DialogOrSheet title="Changed in another tab" className="max-w-[420px]">
      <div className="space-y-4 px-5 pb-5 text-sm">
        <p>
          This map was changed in another tab of this browser. Which one do you want to go on with?
        </p>
        <div className="flex flex-col gap-2 [&_button]:h-11">
          <Button onClick={() => void loadTheirs()}>Load the other one</Button>
          <Button variant="outline" onClick={keepAsCopy}>
            Keep this one as a copy
          </Button>
        </div>
      </div>
    </DialogOrSheet>
  );
}
