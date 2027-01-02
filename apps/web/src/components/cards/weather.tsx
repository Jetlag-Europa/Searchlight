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
import {
  advice,
  captureWeather,
  metrics,
  metricSchema,
  roundWeather,
  weatherLink,
  weatherUnit,
} from "@/lib/weather";
import { visiblePreview, weatherPreview } from "@/lib/weatherPreview";
import { shareWeatherZones } from "@/lib/weatherZones";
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
  const currentPreview = useStore(visiblePreview);
  const preview = currentPreview?.key === questionKey ? currentPreview : null;
  const settings = game?.definition.weatherSettings;
  const unit = weatherUnit(metric, settings?.temperatureUnit);
  async function capture(previewOnly: boolean) {
    if (!game || busy) return;
    setBusy(true);
    try {
      const frozen = await captureWeather(metric, game.bounds, lat, lng, settings);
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
      if (previewOnly) {
        weatherPreview.set({ key: questionKey, snapshot: frozen, mode: "Both" });
        return;
      }
      weatherPreview.set(null);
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
                let link: string;
                try {
                  setFallback("");
                  link = weatherLink(snapshot, await shareWeatherZones(questionKey, snapshot));
                } catch (e) {
                  toast.error(
                    e instanceof Error ? e.message : "Could not prepare the zone preview.",
                  );
                  return;
                }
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
            <p className="text-xs text-muted-foreground">
              Shares the frozen weather and remaining zone markers for both answers.
            </p>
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
              A zone stays if any part matches the answer or ties. Blue shows the latest visible
              answer.
            </p>
          </>
        ) : (
          <>
            <select
              aria-label="Weather metric"
              className="w-full rounded-md border bg-background p-2"
              disabled={busy}
              value={metric}
              onChange={(e) => {
                if (weatherPreview.get()?.key === questionKey) weatherPreview.set(null);
                questionModified((data.metric = metricSchema.parse(e.target.value)));
              }}
            >
              {metricSchema.options.map((m) => (
                <option key={m} value={m}>
                  {metrics[m].label} ({weatherUnit(m, settings?.temperatureUnit).trim()})
                  {asked.includes(m) ? " ✓ asked" : ""}
                </option>
              ))}
            </select>
            <p>
              Rounded to the nearest {settings?.[metric] ?? 1}
              {unit}. Set the seeker pin, then freeze the readings for both teams. Hiders have 5
              minutes.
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
            {preview ? (
              <div className="rounded-md border p-2 space-y-2">
                <p className="text-xs font-medium">
                  Preview · {new Date(preview.snapshot.askedAt).toLocaleTimeString()}
                </p>
                <p>
                  Seeker {preview.snapshot.seeker}
                  {unit} · Range{" "}
                  {roundWeather(Math.min(...preview.snapshot.values), preview.snapshot.step)}–
                  {roundWeather(Math.max(...preview.snapshot.values), preview.snapshot.step)}
                  {unit}
                </p>
                <div className="grid grid-cols-3 gap-1" role="group" aria-label="Preview answer">
                  {(["Both", "Lower", "Higher"] as const).map((mode) => (
                    <Button
                      key={mode}
                      size="sm"
                      variant={preview.mode === mode ? "default" : "outline"}
                      aria-pressed={preview.mode === mode}
                      onClick={() => weatherPreview.set({ ...preview, mode })}
                    >
                      {mode}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Open-Meteo{metric === "air" ? " / CAMS" : metric === "rain" ? " / DWD ICON" : ""}{" "}
                  · Only you see this. Asking fetches fresh readings.
                </p>
                <div className="flex justify-between">
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => capture(true)}>
                    Refresh
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => weatherPreview.set(null)}
                  >
                    Hide preview
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="outline"
                className="w-full"
                disabled={busy || !game || !data.enabled}
                onClick={() => capture(true)}
              >
                Preview weather
              </Button>
            )}
            <Button disabled={busy || !game} className="w-full" onClick={() => capture(false)}>
              {busy ? "Getting weather…" : "Ask and freeze weather"}
            </Button>
          </>
        )}
      </li>
    </QuestionCard>
  );
}
