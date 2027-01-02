import { useStore } from "@nanostores/react";
import { useState } from "react";
import { toast } from "react-toastify";

import { LatitudeLongitude } from "@/components/LatLngPicker";
import { Button } from "@/components/ui/button";
import { WeatherDetails } from "@/components/WeatherDetails";
import { compiledGameAtom } from "@/game-definition/store";
import { useBoard } from "@/hooks/useBoard";
import { sessionReadOnly } from "@/lib/activeSession";
import { askedVariants } from "@/lib/askedQuestions";
import { hiderMode, questionModified, questions } from "@/lib/context";
import { defaultQuestionLabel, questionName, setQuestionName } from "@/lib/questionNames";
import { advice, captureWeather, metrics, metricSchema, weatherLink } from "@/lib/weather";
import type { WeatherQuestion } from "@/maps/schema";

import { QuestionCard } from "./base";

export function WeatherCard({ data, questionKey }: { data: WeatherQuestion; questionKey: number }) {
  const [busy, setBusy] = useState(false);
  const [fallback, setFallback] = useState("");
  const game = useStore(compiledGameAtom);
  const hider = useStore(hiderMode);
  const label = useBoard((q) => defaultQuestionLabel(q, questionKey));
  const asked = useBoard((q) => [...askedVariants(q, "weather", questionKey)]);
  const { snapshot, metric, lat, lng } = data;
  async function capture() {
    if (!game || busy) return;
    setBusy(true);
    try {
      const frozen = await captureWeather(metric, game.bounds, lat, lng);
      if (
        compiledGameAtom.get() !== game ||
        sessionReadOnly.get() ||
        !questions.get().some((q) => q.key === questionKey && q.data === data) ||
        data.lat !== lat ||
        data.lng !== lng ||
        data.metric !== metric ||
        data.snapshot
      ) {
        toast.info("Question changed. Check the card before asking again.");
        return;
      }
      data.snapshot = frozen;
      data.drag = false;
      questionModified();
    } catch (e) {
      toast.error(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Could not get weather. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <QuestionCard
      questionKey={questionKey}
      label={label}
      sub={metrics[metric].label}
      name={questionName(data)}
      setName={(v) => questionModified(setQuestionName(data, v))}
      collapsed={data.collapsed}
      setCollapsed={(v) => {
        data.collapsed = v;
      }}
      enabled={data.enabled}
      setEnabled={(v) => questionModified((data.enabled = v))}
    >
      <li className="space-y-3 p-2 text-sm">
        {snapshot ? (
          <>
            <WeatherDetails snapshot={snapshot} />
            {hider && <p>Hider {advice(snapshot, hider.latitude, hider.longitude)}</p>}
            <Button
              className="w-full"
              variant="outline"
              onClick={async () => {
                const link = weatherLink(snapshot);
                try {
                  await navigator.clipboard.writeText(link);
                  toast.success("Private lookup link copied. Ask for a verbal reply.");
                } catch {
                  setFallback(link);
                }
              }}
            >
              Copy lookup link
            </Button>
            {fallback && (
              <input
                aria-label="Lookup link"
                readOnly
                value={fallback}
                onFocus={(e) => e.target.select()}
              />
            )}
            <div className="grid grid-cols-2 gap-2">
              {["Lower", "Higher"].map((v, i) => (
                <Button
                  key={v}
                  aria-pressed={data.higher === !!i}
                  variant={data.higher === !!i ? "default" : "outline"}
                  onClick={() => {
                    data.higher = !!i;
                    questionModified();
                  }}
                >
                  {v}
                </Button>
              ))}
            </div>
            <p className="text-xs">
              The latest visible answer adds a blue hint. Untinted areas can include ties. No zones
              are removed.
            </p>
          </>
        ) : (
          <>
            <select
              aria-label="Weather metric"
              className="w-full rounded-md border bg-background p-2"
              disabled={busy}
              value={metric}
              onChange={(e) => questionModified((data.metric = metricSchema.parse(e.target.value)))}
            >
              {metricSchema.options.map((m) => (
                <option key={m} value={m}>
                  {metrics[m].label} ({metrics[m].unit.trim()}){asked.includes(m) ? " ✓ asked" : ""}
                </option>
              ))}
            </select>
            <p>
              Set the seeker pin, then freeze the readings for both teams. Hiders have 5 minutes.
            </p>
            <LatitudeLongitude
              latitude={lat}
              longitude={lng}
              colorName={data.color}
              disabled={busy}
              onChange={(a, b) => {
                if (data.snapshot) return;
                data.lat = a ?? data.lat;
                data.lng = b ?? data.lng;
                questionModified();
              }}
            />
            <Button disabled={busy || !game} className="w-full" onClick={capture}>
              {busy ? "Getting weather…" : "Ask and freeze weather"}
            </Button>
          </>
        )}
      </li>
    </QuestionCard>
  );
}
