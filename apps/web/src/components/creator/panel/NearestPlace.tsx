import { Plus } from "lucide-react";
import { useState } from "react";

import { Chip } from "@/components/creator/panel/parts";
import { findNearest, loadLayer, type NearestPlace as Nearest } from "@/lib/creator/build/build";
import { showDistance } from "@/lib/creator/distance";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { useDoc } from "@/lib/creator/state/store";

/** For a question the play area has nothing for: finds the nearest place outside and adds it. */
export function NearestPlace({ id }: { id: string }) {
  const unit = useDoc((doc) => doc.unit);
  const [nearest, setNearest] = useState<Nearest | "looking" | "none" | "failed">();

  const look = () => {
    setNearest("looking");
    findNearest(id, AbortSignal.timeout(30_000)).then(
      (found) => setNearest(found ?? "none"),
      () => setNearest("failed"),
    );
  };

  if (nearest === "none") return "None nearby";
  if (nearest === "looking") return "Looking…";
  if (!nearest || nearest === "failed") {
    return (
      <>
        None here
        <Chip onClick={look}>{nearest ? "Didn't load, try again" : "Find nearest"}</Chip>
      </>
    );
  }
  const { name, km, marginKm } = nearest;
  const meters = Number(km.toPrecision(2)) * 1000;
  const distance = showDistance(convertDistanceUnit(meters, "meters", unit), unit);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 text-right">
        {name}, {distance} outside
      </span>
      <Chip onClick={() => void loadLayer(id, { marginKm })}>
        <Plus aria-hidden /> Add
      </Chip>
    </span>
  );
}
