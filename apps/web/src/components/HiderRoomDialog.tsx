import { useStore } from "@nanostores/react";
import type { HiderRoomState } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { useEffect, useState } from "react";

import { UncopiedLinkField, useCopyLink } from "@/components/CopyLink";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { compiledGameAtom } from "@/game-definition/store";
import { useBoard } from "@/hooks/useBoard";
import { activeSessionData } from "@/lib/activeSession";
import { defaultQuestionLabel } from "@/lib/questionNames";
import { questionSummaryParts } from "@/lib/questionSummary";
import { roomApi } from "@/lib/roomApi";
import { shareWeatherZones } from "@/lib/weatherZones";
import { getLocationsForTentacleQuestion } from "@/maps/questions/tentacles";
import { isUnanswered, type Question } from "@/maps/schema";

const coords = (lat: number, lng: number) => lat.toFixed(5) + ", " + lng.toFixed(5);
function promptText(q: Question) {
  const subject = questionSummaryParts(q, {
    kindLabel: (id) => compiledGameAtom.get()?.questionMap.get(id)?.label,
  }).subject;
  switch (q.id) {
    case "radius":
      return "Are you within " + subject + " of " + coords(q.data.lat, q.data.lng) + "?";
    case "thermometer":
      return (
        "We moved from " +
        coords(q.data.latA, q.data.lngA) +
        " to " +
        coords(q.data.latB, q.data.lngB) +
        ". Are we warmer or colder?"
      );
    case "measuring":
      return (
        subject +
        " · Are you closer or further than us? Our pin is at " +
        coords(q.data.lat, q.data.lng) +
        "."
      );
    case "matching":
      return subject + " · Do we match? Our pin is at " + coords(q.data.lat, q.data.lng) + ".";
    case "tentacles":
      return (
        subject +
        " · Which site is closest to you? Our pin is at " +
        coords(q.data.lat, q.data.lng) +
        ". Choose Not Within if outside the radius."
      );
    case "weather":
      return "Is your " + subject?.toLowerCase() + " higher or lower than ours?";
    default:
      return "";
  }
}

async function sitesFor(q: Question) {
  if (q.id !== "tentacles") return [];
  const d = q.data;
  const places =
    d.locationType === "custom" ? d.places : (await getLocationsForTentacleQuestion(d)).features;
  return (places ?? [])
    .filter(
      (p) => turf.distance([d.lng, d.lat], p.geometry.coordinates, { units: d.unit }) <= d.radius,
    )
    .map((p) => ({
      name: String(p.properties?.name ?? "Site"),
      lat: p.geometry.coordinates[1],
      lng: p.geometry.coordinates[0],
    }));
}

export function HiderRoomDialog() {
  const session = useStore(activeSessionData);
  if (session?.role !== "creator") return null;
  return (
    <Dialog key={session.id}>
      <DialogTrigger asChild>
        <SidebarMenuButton>Hider room</SidebarMenuButton>
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogTitle>Hider room</DialogTitle>
        <DialogDescription>
          Anyone with the link can see and answer the question you send. Your map, notes and other
          questions stay private. Close the room to revoke the link.
        </DialogDescription>
        <RoomManager sessionId={session.id} />
      </DialogContent>
    </Dialog>
  );
}

function RoomManager({ sessionId }: { sessionId: string }) {
  const path = "/sessions/" + sessionId + "/hider-room";
  const [room, setRoom] = useState<HiderRoomState | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState("");
  const { copyLink, copiedId, uncopiedUrl, setUncopiedUrl } = useCopyLink();
  const available = useBoard((list) =>
    list
      .filter((q) => q.data.enabled && isUnanswered(q) && (q.id !== "weather" || q.data.snapshot))
      .map((q) => ({ q, label: defaultQuestionLabel(list, q.key) })),
  );
  const card = (selected ? available.find(({ q }) => String(q.key) === selected) : available.at(-1))
    ?.q;
  useEffect(() => {
    setDetail("");
  }, [card?.key]);
  useEffect(() => {
    if (selected && !card) setSelected("");
  }, [selected, card]);
  useEffect(() => {
    let stopped = false;
    async function load() {
      try {
        const result = await roomApi<{ room: HiderRoomState | null }>(path, "GET");
        if (!stopped) setRoom(result.room);
      } catch {
        if (!stopped) setError("Could not load the room. Reopen to retry.");
      }
    }
    if (room === undefined && !busy) void load();
    const timer = room?.prompt && !busy ? window.setTimeout(load, 3500) : undefined;
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, room, busy]);
  async function change(method: string, suffix = "", publish = false) {
    setBusy(true);
    setError("");
    setUncopiedUrl(null);
    try {
      const body =
        publish && card
          ? {
              card,
              text: [promptText(card), detail.trim()].filter(Boolean).join("\n"),
              sites: await sitesFor(card),
              weatherZones:
                card.id === "weather" && card.data.snapshot
                  ? await shareWeatherZones(card.key, card.data.snapshot)
                  : undefined,
            }
          : undefined;
      await roomApi(path + suffix, method, body);
      setRoom(undefined);
      setDetail("");
      setSelected("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again after the board syncs.");
      setRoom(undefined);
    } finally {
      setBusy(false);
    }
  }
  if (error && room === undefined) return <p role="alert">{error}</p>;
  return (
    <div className="space-y-3 text-sm">
      {error && <p role="alert">{error}</p>}
      {room === undefined ? (
        <p>Loading…</p>
      ) : room === null ? (
        <Button disabled={busy} onClick={() => change("POST")}>
          Create hider room
        </Button>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => copyLink(room.token, location.origin + "/hider/#room=" + room.token)}
            >
              {copiedId === room.token ? "Copied!" : "Copy room link"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => change("DELETE")}>
              Close room
            </Button>
          </div>
          <UncopiedLinkField url={uncopiedUrl} />
          {room.prompt ? (
            <>
              <p className="whitespace-pre-line">{room.prompt.text}</p>
              <p className="text-muted-foreground">
                Waiting for a reply… You can return to the map.
              </p>
              <Button variant="ghost" disabled={busy} onClick={() => change("DELETE", "/prompt")}>
                Withdraw question
              </Button>
            </>
          ) : card ? (
            <>
              <select
                aria-label="Question to send"
                className="w-full rounded border bg-background p-2"
                value={card.key}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setDetail("");
                }}
              >
                {available.map(({ q, label }) => (
                  <option key={q.key} value={q.key}>
                    {label} · {questionSummaryParts(q).subject}
                  </option>
                ))}
              </select>
              <p>{promptText(card)}</p>
              {card.id === "weather" && (
                <p>Includes the frozen weather and remaining zone markers for both answers.</p>
              )}
              {card.id === "tentacles" && <p>Includes site names and coordinates in the radius.</p>}
              <textarea
                aria-label="Extra details for hiders"
                placeholder="Optional details, e.g. what your custom drawing represents"
                className="w-full rounded border bg-background p-2"
                value={detail}
                onChange={(e) => setDetail(e.target.value)}
                maxLength={500}
              />
              <p className="text-xs text-muted-foreground">
                Save changes before sending. Editing this question withdraws it.
              </p>
              <Button disabled={busy} onClick={() => change("POST", "/prompt", true)}>
                Send to hiders
              </Button>
            </>
          ) : (
            <p>Add an unanswered question first. For Weather, freeze the readings on the card.</p>
          )}
        </>
      )}
    </div>
  );
}
