import type { FeatureEnabledFor } from "@searchlight/shared";

import { KIND_ICONS } from "@/components/creator/icons";
import { questionText } from "@/components/creator/panel/questionTexts";
import { Tooltip } from "@/components/ui/tooltip";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";

export function setKind({ id, enabledFor }: Layer, kind: FeatureEnabledFor, on: boolean): void {
  const kinds = on ? [...enabledFor, kind] : enabledFor.filter((k) => k !== kind);
  dispatch({ type: "layer/edit", id, patch: { enabledFor: kinds } });
}

/** One question kind of a row, on or off. On phones it only shows the state: it's too small to tap. */
export function KindToggle({ layer, kind }: { layer: Layer; kind: FeatureEnabledFor }) {
  const Icon = KIND_ICONS[kind];
  const on = layer.enabledFor.includes(kind);
  return (
    <Tooltip label={questionText(kind, layer)}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={questionText(kind, layer)}
        onClick={() => setKind(layer, kind, !on)}
        className="relative grid size-6 place-items-center rounded-md text-slate-600 outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-secondary aria-pressed:text-slate-200 aria-pressed:hover:bg-[#334155] max-md:pointer-events-none max-md:size-8"
      >
        <Icon className="size-[13px] max-md:size-[15px]" aria-hidden />
      </button>
    </Tooltip>
  );
}
