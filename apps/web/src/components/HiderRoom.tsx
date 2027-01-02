import type { HiderPrompt } from "@searchlight/shared";
import {
  Check,
  CheckCircle2,
  Clock3,
  CloudSun,
  LocateFixed,
  LockKeyhole,
  MessagesSquare,
  Radar,
  Radio,
  Send,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { HiderWeatherMap } from "@/components/HiderWeatherMap";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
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

const panel = "rounded-2xl border border-white/10 bg-slate-900 p-5 shadow-xl sm:p-6";
const caption = "text-xs font-semibold uppercase tracking-[0.14em] text-slate-400";

function Deadline({ askedAt }: { askedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((askedAt + 300000 - now) / 1000));
  return (
    <span
      className={
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold tabular-nums " +
        (left <= 60
          ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
          : "border-sky-300/20 bg-sky-300/10 text-sky-200")
      }
    >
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
    <>
      <div className="mb-4 flex items-center justify-between gap-3 sm:mb-5">
        <span className="flex items-center gap-2 text-sm font-semibold text-sky-200">
          <CloudSun size={21} />
          {metric}
        </span>
        <Deadline askedAt={snapshot.askedAt} />
      </div>
      <h1 className="mb-5 whitespace-pre-line break-words font-poppins text-2xl font-semibold leading-tight tracking-tight sm:mb-7 sm:text-3xl">
        {question ?? "Is your " + metric.toLowerCase() + " higher or lower than ours?"}
      </h1>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(21rem,1fr)] lg:gap-6">
        <HiderWeatherMap
          snapshot={snapshot}
          weatherZones={weatherZones}
          point={value === undefined ? undefined : [Number(lat), Number(lng)]}
          place={([a, b]) => update(a.toFixed(6), b.toFixed(6))}
        />
        <div className="min-w-0 space-y-4">
          <section className={panel + " space-y-4"}>
            <div className="grid grid-cols-2 divide-x divide-slate-700">
              <div className="pr-3">
                <p className={caption}>Seekers</p>
                <p className="mt-1 font-poppins text-3xl font-semibold tabular-nums">
                  {snapshot.seeker}
                  <span className="text-base font-medium text-slate-300">{unit}</span>
                </p>
              </div>
              <div className="pl-5">
                <p className={caption}>You</p>
                <p className="mt-1 font-poppins text-3xl font-semibold tabular-nums text-teal-300">
                  {value ?? "—"}
                  {value !== undefined && <span className="text-base font-medium">{unit}</span>}
                </p>
              </div>
            </div>
            <Button
              onClick={locate}
              className="h-11 w-full rounded-xl border border-sky-300/25 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20"
            >
              <LocateFixed />
              Use my location
            </Button>
            {message && (
              <p role="status" className="text-sm text-sky-200">
                {message}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-medium text-slate-300">
                Latitude
                <RawInput
                  className="mt-1.5 rounded-lg bg-slate-950/60 tabular-nums"
                  autoComplete="off"
                  type="number"
                  step="any"
                  placeholder="e.g. 52.37"
                  value={lat}
                  onChange={(e) => update(e.target.value, lng)}
                />
              </label>
              <label className="text-xs font-medium text-slate-300">
                Longitude
                <RawInput
                  className="mt-1.5 rounded-lg bg-slate-950/60 tabular-nums"
                  autoComplete="off"
                  type="number"
                  step="any"
                  placeholder="e.g. 4.90"
                  value={lng}
                  onChange={(e) => update(lat, e.target.value)}
                />
              </label>
            </div>
            {lat && lng && (
              <p
                role="status"
                className={
                  "rounded-xl px-3 py-2.5 text-sm font-semibold " +
                  (value === undefined
                    ? "bg-amber-300/10 text-amber-200"
                    : "bg-teal-300/10 text-teal-200")
                }
              >
                {advice(snapshot, Number(lat), Number(lng))}
              </p>
            )}
            <p className="flex gap-2 text-xs leading-relaxed text-slate-400">
              <LockKeyhole size={14} className="mt-0.5 shrink-0" />
              Your coordinates and reading stay on this device. The map provider sees the area you
              view.
            </p>
          </section>
          {children ?? (
            <div className={panel + " flex items-start gap-3"}>
              <MessagesSquare className="shrink-0 text-sky-300" />
              <div>
                <h2 className="font-semibold">Tell the seekers directly</h2>
                <p className="mt-1 text-sm text-slate-300">
                  Share only Higher or Lower. On a tie, you choose.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="mt-5 space-y-1 text-xs leading-relaxed text-slate-400">
        <p>
          Frozen {new Date(snapshot.askedAt).toLocaleString()} · Rounded to {snapshot.step}
          {unit} ·{" "}
          <a className="underline" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo
          </a>
          {snapshot.metric === "air"
            ? " / CAMS"
            : snapshot.metric === "rain"
              ? " / DWD ICON · full-day rain estimate"
              : ""}
        </p>
        <p>Answer within 5 minutes. Draw 2 cards and keep 1 after answering.</p>
      </div>
    </>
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
  const Icon = error ? WifiOff : sent ? CheckCircle2 : Radio;
  return (
    <div
      className={"mx-auto mt-[10svh] max-w-lg overflow-hidden text-center " + panel}
      role={error ? "alert" : "status"}
    >
      <div className="relative mx-auto my-5 grid size-40 place-items-center rounded-full border border-sky-400/15 bg-[radial-gradient(circle,#0e749044,transparent_70%)]">
        <div className="absolute size-28 rounded-full border border-sky-400/25" />
        <div className="absolute right-6 top-8 size-2 rounded-full bg-sky-300 shadow-[0_0_12px_#38bdf8]" />
        <div className="absolute bottom-12 left-8 size-1.5 rounded-full bg-teal-300" />
        <div className="grid size-16 place-items-center rounded-full border border-sky-300/30 bg-sky-400/10 text-sky-200">
          <Icon size={30} />
        </div>
      </div>
      <h1 className="font-poppins text-xl font-semibold">
        {error ||
          (connecting ? "Connecting…" : sent ? "Answer sent" : "Waiting for the next question…")}
      </h1>
      {!error && !connecting && (
        <p className="mb-5 mt-2 text-sm text-slate-400">
          Keep this tab open. The next question will appear here.
        </p>
      )}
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
    <section className={panel + " space-y-4"}>
      <h2 className="font-semibold">Your answer</h2>
      {prompt.choices.length === 2 && prompt.choices.every((label) => label.length <= 16) ? (
        <div role="group" aria-label="Your answer" className="grid grid-cols-2 gap-2">
          {prompt.choices.map((label, i) => (
            <button
              key={i}
              disabled={busy}
              onClick={() => setChoice(String(i))}
              aria-pressed={choice === String(i)}
              className="flex min-h-12 items-center justify-center gap-1 rounded-xl border border-slate-700 px-2 text-sm font-medium text-slate-200 hover:bg-white/5 aria-pressed:border-teal-300 aria-pressed:bg-teal-300/10 aria-pressed:text-teal-200"
            >
              {choice === String(i) && <Check size={16} />}
              {label}
            </button>
          ))}
        </div>
      ) : (
        <select
          aria-label="Your answer"
          className="w-full rounded-xl border bg-background p-3"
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
      <Button
        className="h-12 w-full rounded-xl bg-teal-300 font-semibold text-slate-950 hover:bg-teal-200"
        disabled={busy || !choice}
        onClick={submit}
      >
        <Send />
        {busy ? "Sending…" : "Send answer"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-amber-200">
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
    <div className="mx-auto mt-[8svh] max-w-lg space-y-6">
      <p className={caption}>From the seekers</p>
      <h1 className="whitespace-pre-line break-words font-poppins text-2xl font-semibold">
        {prompt.text}
      </h1>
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
        <p role="alert" className="mb-4 text-amber-200">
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
    <div className="mx-auto max-w-6xl px-4 pb-10 sm:px-8">
      <header className="mb-6 flex items-center justify-between gap-2 border-b border-white/10 py-5 sm:mb-9 sm:py-7">
        <div className="flex items-center gap-2 font-poppins text-lg font-semibold tracking-tight">
          <Radar className="text-teal-300" size={26} />
          Searchlight
        </div>
        <div className="flex items-center gap-1.5 text-sm font-medium text-slate-300">
          <ShieldCheck size={17} className="text-teal-300" />
          {room ? "Hider room" : "Private lookup"}
        </div>
      </header>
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
