import type { HiderPrompt } from "@searchlight/shared";
import { Clock3, LocateFixed } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { HiderWeatherMap } from "@/components/HiderWeatherMap";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { roomApi } from "@/lib/roomApi";
import {
  advice,
  metrics,
  reading,
  readWeatherLink,
  type Snapshot,
  snapshotSchema,
  weatherUnit,
} from "@/lib/weather";

function Deadline({ askedAt }: { askedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((askedAt + 300000 - now) / 1000));
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums text-muted-foreground">
      <Clock3 size={14} />
      {left
        ? Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left"
        : "Time’s up"}
    </span>
  );
}

function PrivateLookup({
  snapshot,
  weatherZones,
  suggest,
  question,
  children,
}: {
  snapshot: Snapshot;
  weatherZones?: string;
  suggest?: (choice: string) => void;
  question?: string;
  children?: ReactNode;
}) {
  const [lat, setLat] = useState(""),
    [lng, setLng] = useState("");
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const unit = weatherUnit(snapshot.metric, snapshot.temperatureUnit);
  const metric = metrics[snapshot.metric].label;
  const value = lat && lng ? reading(snapshot, Number(lat), Number(lng)) : undefined;
  function update(a: string, b: string) {
    request.current++;
    setMessage("");
    setLat(a);
    setLng(b);
    const v = a && b ? reading(snapshot, Number(a), Number(b)) : undefined;
    suggest?.(v === undefined || v === snapshot.seeker ? "" : v > snapshot.seeker ? "1" : "0");
  }
  function locate() {
    if (!navigator.geolocation) {
      setMessage("GPS unavailable. Tap the map or enter coordinates.");
      return;
    }
    const id = ++request.current;
    setMessage("Locating…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (id === request.current) update(String(coords.latitude), String(coords.longitude));
      },
      () => {
        if (id === request.current)
          setMessage("Location unavailable. Tap the map or enter coordinates.");
      },
      { timeout: 12000, enableHighAccuracy: true },
    );
  }
  return (
    <div className="min-h-svh bg-sidebar text-sm text-sidebar-foreground md:w-[var(--panel-width)] md:border-r md:border-sidebar-border">
      <header className="space-y-2 px-4 py-3 md:space-y-3 md:py-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-poppins text-xl sm:text-2xl">
            {suggest ? "Hider room" : "Weather lookup"}
          </h1>
          <Deadline askedAt={snapshot.askedAt} />
        </div>
        <p className="whitespace-pre-line break-words">
          {question ?? "Is your " + metric.toLowerCase() + " higher or lower than ours?"}
        </p>
      </header>
      <HiderWeatherMap
        snapshot={snapshot}
        weatherZones={weatherZones}
        point={value === undefined ? undefined : [Number(lat), Number(lng)]}
        place={([a, b]) => update(a.toFixed(6), b.toFixed(6))}
      />
      <Separator />
      <div className="space-y-2 px-4 py-3 md:space-y-3 md:py-4">
        <dl className="space-y-1 tabular-nums">
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">Seekers</dt>
            <dd className="font-medium">
              {snapshot.seeker}
              {unit}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">You</dt>
            <dd role="status" className="text-right font-medium">
              {lat && lng ? advice(snapshot, Number(lat), Number(lng)) : "—"}
            </dd>
          </div>
        </dl>
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1 px-2" onClick={locate}>
            <LocateFixed />
            Use my location
          </Button>
          <Button
            variant={editing ? "secondary" : "outline"}
            className="px-3"
            aria-expanded={editing}
            aria-controls="coordinates"
            onClick={() => setEditing(!editing)}
          >
            Coordinates
          </Button>
        </div>
        {message && <p role="status">{message}</p>}
        <div id="coordinates" className={editing ? "grid grid-cols-2 gap-2" : "hidden"}>
          <Label>
            Latitude
            <RawInput
              className="mt-2"
              autoComplete="off"
              type="number"
              step="any"
              value={lat}
              onChange={(e) => update(e.target.value, lng)}
            />
          </Label>
          <Label>
            Longitude
            <RawInput
              className="mt-2"
              autoComplete="off"
              type="number"
              step="any"
              value={lng}
              onChange={(e) => update(lat, e.target.value)}
            />
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          Tap the map for a reading. Your location stays private.
        </p>
      </div>
      <Separator />
      <div className="space-y-2 px-4 py-3 md:space-y-3 md:py-4">
        {children ?? <p>Tell the seekers Higher or Lower. On a tie, you choose.</p>}
        <p className="text-xs text-muted-foreground">Draw 2 cards and keep 1 after answering.</p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1 hover:text-foreground">Weather details</summary>
          <p className="mt-1">
            Frozen {new Date(snapshot.askedAt).toLocaleString()} · Rounded to {snapshot.step}
            {unit} ·{" "}
            <a
              className="underline"
              href="https://open-meteo.com/"
              target="_blank"
              rel="noreferrer"
            >
              Open-Meteo
            </a>
            {snapshot.metric === "air"
              ? " / CAMS"
              : snapshot.metric === "rain"
                ? " / DWD ICON · full-day rain estimate"
                : ""}
          </p>
          <p className="mt-2">Answer within 5 minutes. The map provider sees the area you view.</p>
          {weatherZones !== undefined && (
            <p className="mt-2">
              Counts use answered game questions at sharing time. A zone stays if any part matches
              or ties.
            </p>
          )}
        </details>
      </div>
    </div>
  );
}

function RoomStatus({
  error,
  sent,
  connecting,
}: {
  error?: string;
  sent?: boolean;
  connecting?: boolean;
}) {
  return (
    <div
      className="flex min-h-svh items-center justify-center px-4 text-center"
      role={error ? "alert" : "status"}
    >
      <div className="max-w-md space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">Hider room</h1>
        <p>
          {error ||
            (connecting ? "Connecting…" : sent ? "Answer sent" : "Waiting for the next question…")}
        </p>
        {!error && !connecting && (
          <p className="text-sm text-muted-foreground">
            The next question will appear here automatically.
          </p>
        )}
      </div>
    </div>
  );
}

function Reply({
  token,
  prompt,
  onSent,
}: {
  token: string;
  prompt: HiderPrompt;
  onSent: () => void;
}) {
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const snapshot = useMemo(() => snapshotSchema.safeParse(prompt.snapshot), [prompt.snapshot]);
  async function submit() {
    setError("");
    setBusy(true);
    try {
      await roomApi("/hider/answer", "POST", { token, id: prompt.id, choice: Number(choice) });
      onSent();
    } catch {
      setError(
        "Could not send. Check your connection or ask the seekers if this question changed.",
      );
    } finally {
      setBusy(false);
    }
  }
  const controls = (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">Your answer</h2>
      {prompt.choices.length === 2 && prompt.choices.every((label) => label.length <= 16) ? (
        <div role="group" aria-label="Your answer" className="grid grid-cols-2 gap-2">
          {prompt.choices.map((label, i) => (
            <Button
              key={i}
              disabled={busy}
              onClick={() => setChoice(String(i))}
              aria-pressed={choice === String(i)}
              variant={choice === String(i) ? "default" : "outline"}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : (
        <select
          aria-label="Your answer"
          className="w-full rounded-md border bg-background p-2"
          value={choice}
          disabled={busy}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="" disabled>
            Choose your answer
          </option>
          {prompt.choices.map((v, i) => (
            <option key={i} value={i}>
              {v}
            </option>
          ))}
        </select>
      )}
      <Button className="w-full" disabled={busy || !choice} onClick={submit}>
        {busy ? "Sending…" : "Send answer"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
    </section>
  );
  return snapshot.success ? (
    <PrivateLookup
      weatherZones={prompt.weatherZones}
      snapshot={snapshot.data}
      suggest={setChoice}
      question={prompt.text}
    >
      {controls}
    </PrivateLookup>
  ) : (
    <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-5 px-4 py-8">
      <h1 className="font-poppins text-2xl">Hider room</h1>
      <p className="whitespace-pre-line break-words text-lg">{prompt.text}</p>
      <Separator />
      {controls}
    </div>
  );
}

function LiveRoom({ token }: { token: string }) {
  const [prompt, setPrompt] = useState<HiderPrompt | null>();
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  useEffect(() => {
    let stopped = false;
    let timer: number;
    let current: string | undefined;
    async function poll() {
      try {
        const data = await roomApi<{ prompt?: HiderPrompt | null }>("/hider/poll", "POST", {
          token,
          current,
        });
        if (stopped) return;
        if (data.prompt !== undefined) {
          current = data.prompt?.id;
          setPrompt(data.prompt);
        }
        setError("");
      } catch (e) {
        if (stopped) return;
        if ((e as { status?: number }).status === 404) {
          setPrompt(null);
          setError("This room is closed.");
          return;
        }
        setError("Connection lost. Retrying…");
      }
      if (!stopped) timer = window.setTimeout(poll, 3500);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [token]);
  if (!prompt || prompt.id === sent)
    return <RoomStatus error={error} connecting={prompt === undefined} sent={!!sent} />;
  return (
    <>
      {error && (
        <p role="alert" className="mb-4 text-destructive-text">
          {error}
        </p>
      )}
      <Reply key={prompt.id} token={token} prompt={prompt} onSent={() => setSent(prompt.id)} />
    </>
  );
}

export function HiderRoom() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const change = () => setHash(location.hash);
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get("room");
  const room = token && /^[\w-]{43}$/.test(token);
  const snapshot = readWeatherLink(params.get("weather") ?? "");
  return (
    <div className="[--panel-width:21rem]">
      {room ? (
        <LiveRoom key={token} token={token} />
      ) : snapshot ? (
        <PrivateLookup
          key={hash}
          weatherZones={params.get("zones") ?? undefined}
          snapshot={snapshot}
        />
      ) : (
        <RoomStatus error="Invalid link. Ask the seekers for a fresh link." />
      )}
    </div>
  );
}
