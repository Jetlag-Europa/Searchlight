import { useStore } from "@nanostores/react";

import { MOD_KEY } from "@/components/creator/commands/keys";
import { DialogOrSheet } from "@/components/creator/finish/DialogOrSheet";
import { Switch } from "@/components/ui/switch";
import { $letterKeys, $ui } from "@/lib/creator/state/store";

const GROUPS: { title: string; keys: [name: string, ...keys: string[]][] }[] = [
  {
    title: "Anywhere",
    keys: [
      ["Search or do anything", `${MOD_KEY} K`, "/"],
      ["Undo", `${MOD_KEY} Z`],
      ["Redo", `${MOD_KEY} ⇧ Z`],
      ["Back", "Esc"],
      ["Shortcuts", "?"],
    ],
  },
  {
    title: "Tools",
    keys: [
      ["Select", "V"],
      ["Lasso select", "L"],
      ["Add a station", "S"],
      ["Add a place", "P"],
      ["Change play area", "A"],
    ],
  },
  {
    title: "Selection",
    keys: [
      ["Add to selection", "⇧ Click"],
      ["Box select", "⇧ Drag"],
      ["Select all in view", `${MOD_KEY} A`],
      ["Rename", "Enter", "F2"],
      ["Remove", "Del"],
      ["Move 10 m", "Alt ←↑↓→"],
      ["Move 100 m", "Alt ⇧ ←↑↓→"],
    ],
  },
  {
    title: "Map",
    keys: [
      ["Fit play area", "1"],
      ["Zoom to selection", "0"],
    ],
  },
];

export function ShortcutsDialog() {
  const letterKeys = useStore($letterKeys);
  return (
    <DialogOrSheet
      title="Shortcuts"
      onClose={() => $ui.setKey("dialog", null)}
      className="max-w-[680px]"
    >
      <div className="columns-2 gap-8 px-5 pb-2 max-md:columns-1">
        {GROUPS.map(({ title, keys }) => (
          <section key={title} className="mb-4 break-inside-avoid">
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{title}</h3>
            <dl>
              {keys.map(([name, ...combos]) => (
                <div
                  key={name}
                  className="flex min-h-8 items-center justify-between gap-4 text-[13px]"
                >
                  <dt>{name}</dt>
                  <dd className="flex gap-1.5">
                    {combos.map((combo) => (
                      <kbd
                        key={combo}
                        className="whitespace-nowrap rounded border bg-secondary/50 px-1.5 py-0.5 font-sans text-xs text-muted-foreground"
                      >
                        {combo}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <label className="flex min-h-14 items-center justify-between gap-4 border-t px-5 text-[13px]">
        Single-key shortcuts (e.g. S for station)
        <Switch checked={letterKeys} onCheckedChange={(on) => $letterKeys.set(on)} />
      </label>
    </DialogOrSheet>
  );
}
