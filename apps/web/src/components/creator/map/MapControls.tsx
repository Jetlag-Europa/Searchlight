import { useStore } from "@nanostores/react";
import {
  LoaderCircle,
  LocateFixed,
  type LucideIcon,
  MapPin,
  Maximize,
  Minus,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { toast } from "react-toastify";

import {
  $map,
  $me,
  $showPlaces,
  $workedOn,
  fitBounds,
  flyTo,
} from "@/components/creator/map/mapState";
import { FLOATING } from "@/components/creator/ui";
import { Tooltip } from "@/components/ui/tooltip";
import { boundsToShow, playAreaBounds } from "@/lib/creator/playArea";
import { $doc, $ui, useDoc } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

export function fitArea(animate = true): void {
  const { playArea, stations } = $doc.get();
  const bounds = playArea && boundsToShow(playArea, stations);
  if (bounds) fitBounds(bounds, animate);
}

/** Brings the play area back when none of it is on screen. */
export function fitAreaIfAway(): void {
  const { playArea } = $doc.get();
  const seen = $map.get()?.getBounds();
  if (!playArea || !seen) return;
  const [west, south, east, north] = playAreaBounds(playArea);
  const isSeen = seen.intersects([
    [south, west],
    [north, east],
  ]);
  if (!isSeen) fitArea();
}

/** Zoom, the whole play area, and where the user is. */
export function MapControls() {
  const map = useStore($map);
  const hasArea = useDoc((doc) => doc.playArea !== null);
  const { panel } = useStore($ui, { keys: ["panel"] });
  const hasPlaces = useDoc((doc) => doc.layers.some((l) => l.family === "points"));
  const showPlaces = useStore($showPlaces);
  const [isLocating, setLocating] = useState(false);

  const locate = () => {
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords: { longitude: lng, latitude: lat } }) => {
        setLocating(false);
        $me.set({ lng, lat });
        flyTo([lng, lat]);
      },
      () => {
        setLocating(false);
        toast.info("Your location isn't available.");
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  return (
    <div
      className={cn(
        FLOATING,
        "absolute right-3 z-[1000] flex flex-col items-center p-1 max-md:top-[calc(env(safe-area-inset-top)+68px)] max-md:p-0 md:bottom-7 md:w-[54px]",
      )}
    >
      {/* An open question shows its own places. At the loose end, so that nothing else moves. */}
      {hasPlaces && panel.id !== "question" && panel.id !== "area" && (
        <button
          type="button"
          aria-pressed={showPlaces}
          onClick={() => {
            $showPlaces.set(!showPlaces);
            $workedOn.set(null);
          }}
          className={cn(
            BUTTON,
            "mb-1 h-12 w-11 max-md:order-last max-md:mb-0 gap-0.5 py-1.5 text-[10px] font-medium aria-pressed:bg-primary aria-pressed:text-primary-foreground",
          )}
        >
          <MapPin className="size-[18px]" aria-hidden />
          Places
        </button>
      )}
      <ControlButton icon={Plus} label="Zoom in" onClick={() => map?.zoomIn()} desktopOnly />
      <ControlButton icon={Minus} label="Zoom out" onClick={() => map?.zoomOut()} desktopOnly />
      {hasArea && (
        <ControlButton icon={Maximize} label="Fit play area" keys="1" onClick={() => fitArea()} />
      )}
      <ControlButton
        icon={isLocating ? LoaderCircle : LocateFixed}
        label="My location"
        onClick={locate}
        className={isLocating ? "[&_svg]:animate-spin" : undefined}
      />
    </div>
  );
}

const BUTTON =
  "grid place-items-center justify-self-center rounded-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function ControlButton({
  icon: Icon,
  label,
  keys,
  onClick,
  desktopOnly,
  className,
}: {
  icon: LucideIcon;
  label: string;
  keys?: string;
  onClick: () => void;
  desktopOnly?: boolean;
  className?: string;
}) {
  return (
    <Tooltip label={label} keys={keys} side="left">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={cn(
          BUTTON,
          "size-9 max-md:size-11 [@media(pointer:coarse)]:size-11",
          desktopOnly && "max-md:hidden",
          className,
        )}
      >
        <Icon className="size-[18px]" />
      </button>
    </Tooltip>
  );
}
