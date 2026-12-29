import { StepSlider } from "@/components/creator/panel/fields";
import { Section } from "@/components/creator/panel/parts";
import { Tooltip } from "@/components/ui/tooltip";
import { categoryOf } from "@/lib/creator/catalogue";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";

const STEPS = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2500];

const RANKING = "Ranked by Wikipedia coverage, size and details such as opening hours";

/** How many of the places to use, the best ranked first. Only downloaded ones are ranked. */
export function HowMany({ layer: { id, family, source, items, limit } }: { layer: Layer }) {
  if (family !== "points" || !source || !categoryOf(source.key)) return null;
  const total = items.filter((p) => p.enabled || p.off === "limit").length;
  if (total <= STEPS[1]) return null;
  const value = Math.min(limit ?? total, total);
  return (
    <Section>
      <Tooltip label={RANKING} side="top">
        <div className="flex items-baseline justify-between text-[13px]">
          <h3 className="font-medium">How many</h3>
          <span className="tabular-nums text-muted-foreground">
            {value === total ? `All ${total}` : `Top ${value} of ${total}`}
          </span>
        </div>
      </Tooltip>
      <StepSlider
        aria-label="How many"
        aria-valuetext={`${value} of ${total}`}
        aria-description={RANKING}
        steps={[...STEPS.filter((s) => s < total), total]}
        value={value}
        onChange={(n, group) =>
          dispatch(
            { type: "layer/edit", id, patch: { limit: n === total ? undefined : n } },
            { group },
          )
        }
      />
    </Section>
  );
}
