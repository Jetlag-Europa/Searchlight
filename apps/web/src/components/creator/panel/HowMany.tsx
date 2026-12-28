import { StepSlider } from "@/components/creator/panel/fields";
import { Section } from "@/components/creator/panel/parts";
import { categoryOf } from "@/lib/creator/catalogue";
import type { Layer } from "@/lib/creator/state/doc";
import { dispatch } from "@/lib/creator/state/store";

const STEPS = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2500];

/** How many of the places to use, the best known first. Only downloaded ones are ranked. */
export function HowMany({ layer: { id, family, source, items, limit } }: { layer: Layer }) {
  if (family !== "points" || !source || !categoryOf(source.key)) return null;
  const total = items.filter((p) => p.enabled || p.off === "limit").length;
  if (total <= STEPS[1]) return null;
  const value = Math.min(limit ?? total, total);
  return (
    <Section>
      <div className="flex items-baseline justify-between text-[13px]">
        <h3 className="font-medium">How many</h3>
        <span className="tabular-nums text-muted-foreground">
          {value === total ? `All ${total}` : `The ${value} best known of ${total}`}
        </span>
      </div>
      <StepSlider
        aria-label="How many"
        aria-valuetext={`${value} of ${total}`}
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
