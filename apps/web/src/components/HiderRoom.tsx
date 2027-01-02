import type { HiderPrompt } from "@searchlight/shared";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { WeatherDetails } from "@/components/WeatherDetails";
import { roomApi } from "@/lib/roomApi";
import { advice, reading, readWeatherLink, type Snapshot, snapshotSchema } from "@/lib/weather";

function PrivateLookup({
  snapshot,
  suggest,
}: {
  snapshot: Snapshot;
  suggest?: (choice: string) => void;
}) {
  const [lat, setLat] = useState(""),
    [lng, setLng] = useState("");
  const [message, setMessage] = useState("");
  function update(a: string, b: string) {
    setLat(a);
    setLng(b);
    const value = a && b ? reading(snapshot, Number(a), Number(b)) : undefined;
    suggest?.(
      value === undefined || value === snapshot.seeker ? "" : value > snapshot.seeker ? "1" : "0",
    );
  }
  function locate() {
    if (!navigator.geolocation) {
      setMessage("GPS unavailable. Enter coordinates below.");
      return;
    }
    setMessage("Locating…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        update(String(coords.latitude), String(coords.longitude));
        setMessage("");
      },
      () => setMessage("Location unavailable. Enter coordinates below."),
      { timeout: 12000, enableHighAccuracy: true },
    );
  }
  return (
    <div className="space-y-3">
      <WeatherDetails snapshot={snapshot} />
      <p className="text-sm">
        Your coordinates and reading stay on this device. Only share Higher or Lower.
      </p>
      <Button variant="outline" onClick={locate}>
        Use my location
      </Button>
      {message && <p>{message}</p>}
      <div className="grid grid-cols-2 gap-2">
        <label>
          Latitude
          <RawInput
            autoComplete="off"
            type="number"
            step="any"
            value={lat}
            onChange={(e) => update(e.target.value, lng)}
          />
        </label>
        <label>
          Longitude
          <RawInput
            autoComplete="off"
            type="number"
            step="any"
            value={lng}
            onChange={(e) => update(lat, e.target.value)}
          />
        </label>
      </div>
      {lat && lng && (
        <p role="status" className="rounded-md bg-muted p-3 font-semibold">
          {advice(snapshot, Number(lat), Number(lng))}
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
  const snapshot = snapshotSchema.safeParse(prompt.snapshot);
  async function submit() {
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
  return (
    <>
      <p className="whitespace-pre-line break-words text-lg">{prompt.text}</p>
      {snapshot.success && <PrivateLookup snapshot={snapshot.data} suggest={setChoice} />}
      <div className="space-y-3">
        <select
          aria-label="Your answer"
          className="w-full rounded-md border bg-background p-3"
          value={choice}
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
        <Button className="w-full" disabled={busy || !choice} onClick={submit}>
          Send answer
        </Button>
        {error && <p role="alert">{error}</p>}
      </div>
    </>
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
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {prompt && prompt.id !== sent ? (
        <Reply key={prompt.id} token={token} prompt={prompt} onSent={() => setSent(prompt.id)} />
      ) : (
        !error && (
          <p>
            {sent && "Answer sent. "}
            {prompt === undefined ? "Connecting…" : "Waiting for the next question…"}
          </p>
        )
      )}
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
  if (token && /^[\w-]{43}$/.test(token)) return <LiveRoom key={token} token={token} />;
  const snapshot = readWeatherLink(params.get("weather") ?? "");
  return snapshot ? (
    <>
      <PrivateLookup key={hash} snapshot={snapshot} />
      <p>Tell the seekers your answer directly.</p>
    </>
  ) : (
    <p>Invalid link. Ask the seekers for a fresh link.</p>
  );
}
