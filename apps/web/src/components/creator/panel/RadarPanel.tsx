import type { DistanceUnit } from "@searchlight/shared";
import { Plus, X } from "lucide-react";
import { useState } from "react";

import { ProblemBubble, SwitchRow } from "@/components/creator/panel/fields";
import { Chip, Section, SubPanel } from "@/components/creator/panel/parts";
import { checkDistance, RADAR_SIZES, RADAR_STEPS, showDistance } from "@/lib/creator/distance";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { dispatch, useDoc } from "@/lib/creator/state/store";

const setRadars = (radars: CreatorDoc["radars"]) => dispatch({ type: "set", patch: { radars } });

/** Which radar sizes players can ask. */
export function RadarPanel() {
  const radars = useDoc((doc) => doc.radars);
  const unit = useDoc((doc) => doc.unit);
  const sizes = Array.isArray(radars) ? radars : [];
  const setSizes = (next: number[]) =>
    setRadars(next.length ? [...new Set(next)].sort((a, b) => a - b) : false);
  const unused = RADAR_STEPS[unit].filter((size) => !sizes.includes(size));

  return (
    <SubPanel title="Radar">
      <Section className="py-1.5">
        <SwitchRow
          checked={radars !== false}
          onCheckedChange={(on) => setRadars(on && RADAR_STEPS[unit].slice(0, 5))}
        >
          Radar questions
        </SwitchRow>
        {radars !== false && (
          <SwitchRow
            checked={radars === true}
            onCheckedChange={(any) => setRadars(any || RADAR_STEPS[unit].slice(0, 5))}
          >
            Any size
          </SwitchRow>
        )}
      </Section>
      {radars !== true && (
        <Section className="grid gap-2.5">
          {sizes.length > 0 && (
            <div role="group" aria-label="Sizes" className="flex flex-wrap gap-1.5">
              {sizes.map((size) => (
                <Chip
                  key={size}
                  on
                  aria-label={`Remove ${showDistance(size, unit)}`}
                  onClick={() => setSizes(sizes.filter((s) => s !== size))}
                >
                  {showDistance(size, unit)}
                  <X aria-hidden className="text-muted-foreground" />
                </Chip>
              ))}
            </div>
          )}
          <div role="group" aria-label="Add a size" className="flex flex-wrap gap-1.5">
            {unused.map((size) => (
              <Chip key={size} dashed onClick={() => setSizes([...sizes, size])}>
                <Plus aria-hidden />
                {showDistance(size, unit)}
              </Chip>
            ))}
            <OtherSize unit={unit} onAdd={(size) => setSizes([...sizes, size])} />
          </div>
        </Section>
      )}
    </SubPanel>
  );
}

function OtherSize({ unit, onAdd }: { unit: DistanceUnit; onAdd: (size: number) => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<{ text: string; at: HTMLElement } | null>(null);

  const add = (at: HTMLElement) => {
    const checked = checkDistance(text, unit, RADAR_SIZES);
    if ("problem" in checked) return setProblem({ text: checked.problem, at });
    onAdd(checked.value);
    setText("");
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) add(e.currentTarget);
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Another size"
        placeholder="Other"
        inputMode="decimal"
        enterKeyHint="done"
        className="h-7 w-20 rounded-full border border-dashed border-input bg-transparent px-2.5 text-xs outline-none placeholder:text-muted-foreground focus:border-solid focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 max-md:h-11 max-md:text-base"
      />
      {problem && (
        <ProblemBubble at={problem.at} onClose={() => setProblem(null)}>
          {problem.text}
        </ProblemBubble>
      )}
    </form>
  );
}
