import { useStore } from "@nanostores/react";
import { FolderOpen, LoaderCircle } from "lucide-react";

import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { ChooseFile } from "@/components/creator/import/ChooseFile";
import { $import, type ImportState, leaveImport } from "@/components/creator/import/importState";
import { NameList } from "@/components/creator/import/NameList";
import { Review } from "@/components/creator/import/Review";
import { useFileDrop } from "@/components/creator/import/useFileDrop";

/** Opening a file or a My Maps link: dropped anywhere, chosen, or pasted. */
export function ImportReview() {
  const state = useStore($import);
  const isDragging = useFileDrop();
  return (
    <>
      {state && <ImportDialog state={state} />}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-[1060] grid place-items-center bg-background/70 p-4 backdrop-blur-sm animate-in fade-in-0 motion-reduce:animate-none">
          <div className="grid size-full place-items-center rounded-3xl border-2 border-dashed border-blue-500">
            <p className="flex items-center gap-3 font-poppins text-2xl font-semibold">
              <FolderOpen className="size-7" />
              Drop to open
            </p>
          </div>
        </div>
      )}
    </>
  );
}

function ImportDialog({ state }: { state: ImportState }) {
  if (state.step === "review") {
    return (
      <DialogOrSheet title={state.name} onClose={leaveImport} className="max-w-[980px]">
        <Review {...state} />
      </DialogOrSheet>
    );
  }
  if (state.step === "names") {
    return (
      <DialogOrSheet title="Open a list" onClose={leaveImport} className="max-w-[560px]">
        <NameList {...state} />
      </DialogOrSheet>
    );
  }
  return (
    <DialogOrSheet title="Open a file" onClose={leaveImport} className="max-w-[440px]">
      {state.step === "reading" ? (
        <p role="status" className="flex items-center gap-3 px-5 pb-8 pt-4 text-muted-foreground">
          <LoaderCircle className="size-5 animate-spin" />
          Reading
        </p>
      ) : (
        <ChooseFile {...state} />
      )}
    </DialogOrSheet>
  );
}
