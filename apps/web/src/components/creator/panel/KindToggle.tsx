import type { FeatureEnabledFor } from "@searchlight/shared";

import { KIND_ICONS } from "@/components/creator/icons";
import { KINDS, kindsFor, questionText } from "@/components/creator/panel/questionTexts";
import { Tooltip } from "@/components/ui/tooltip";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";

/** One column per question kind; the list's header names them. */
export const KIND_COLUMNS =
  "grid shrink-0 grid-cols-[repeat(3,42px)] justify-items-center max-md:grid-cols-[repeat(3,44px)]";

export function setKind({ id, enabledFor }: Layer, kind: FeatureEnabledFor, on: boolean): void {
  const kinds = on ? [...enabledFor, kind] : enabledFor.filter((k) => k !== kind);
  dispatch({ type: "layer/edit", id, patch: { enabledFor: kinds } });
}

/** The question kinds that fit a subject, each to switch on or off. */
export function KindToggles({ layer, count }: { layer: Layer; count: number }) {
  const offered = kindsFor(layer, count);
  return (
    <div className={KIND_COLUMNS}>
      {KINDS.map((kind) =>
        offered.includes(kind) ? (
          <KindToggle key={kind} layer={layer} kind={kind} />
        ) : (
          <i key={kind} />
        ),
      )}
    </div>
  );
}

function KindToggle({ layer, kind }: { layer: Layer; kind: FeatureEnabledFor }) {
  const Icon = KIND_ICONS[kind];
  const on = layer.enabledFor.includes(kind);
  return (
    <Tooltip label={questionText(kind, layer)}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={questionText(kind, layer)}
        onClick={() => setKind(layer, kind, !on)}
        className="group/kind relative grid size-7 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
      >
        <span className="grid size-7 place-items-center rounded-md text-slate-500 transition-colors group-hover/kind:bg-secondary group-hover/kind:text-foreground group-aria-pressed/kind:bg-secondary group-aria-pressed/kind:text-slate-200 max-md:size-9">
          <Icon className="size-3.5 max-md:size-4" aria-hidden />
        </span>
      </button>
    </Tooltip>
  );
}
