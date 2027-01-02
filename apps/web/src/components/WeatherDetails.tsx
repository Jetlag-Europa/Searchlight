import { metrics, type Snapshot, weatherUnit } from "@/lib/weather";

export function WeatherDetails({ snapshot: s }: { snapshot: Snapshot }) {
  const { label } = metrics[s.metric];
  const unit = weatherUnit(s.metric, s.temperatureUnit);
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">
        {label} · Seeker {s.seeker}
        {unit}
      </p>
      <p>
        Asked {new Date(s.askedAt).toLocaleString()} · Due{" "}
        {new Date(s.askedAt + 300000).toLocaleTimeString()}
      </p>
      <p>5 minutes · Draw 2, keep 1 after answering. Ties allow either answer.</p>
      <p className="text-xs text-muted-foreground">
        Frozen estimates from{" "}
        <a className="underline" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
          Open-Meteo
        </a>
        {s.metric === "air"
          ? " / CAMS"
          : s.metric === "rain"
            ? " / DWD ICON · share of forecasts with ≥0.1 mm of rain today"
            : ""}
        . Rounded to the nearest {s.step}
        {unit}.
      </p>
    </div>
  );
}
