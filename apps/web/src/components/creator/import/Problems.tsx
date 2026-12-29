import {
  keepStrays,
  type Review as ReviewState,
  type StrayKind,
  swapCoordinates,
} from "@/components/creator/import/flow";
import { Button } from "@/components/ui/button";
import { describePlaces } from "@/lib/creator/import/parsed";

const STRAY_TEXTS: Record<StrayKind, Record<"out" | "kept", [text: string, button: string]>> = {
  far: {
    out: ["Skipped (far from the rest)", "Keep"],
    kept: ["Far from the rest", "Skip"],
  },
  turned: {
    out: ["Skipped (latitude and longitude look swapped)", "Swap and keep"],
    kept: ["Latitude and longitude swapped", "Skip"],
  },
};

/** What is odd about the file: skipped rows, swapped coordinates, pins far away. */
export function Problems({ problems, looksSwapped, strays, kept, where }: ReviewState) {
  const isNowhere = where?.near === null;
  if (!problems.length && !looksSwapped && !strays.length && !isNowhere) return null;
  return (
    <div
      role="status"
      className="space-y-1.5 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-[13px]"
    >
      {isNowhere && !where.switchedNear && (
        <p>No town found nearby. Check that the coordinates are right.</p>
      )}
      {(looksSwapped || (isNowhere && where.switchedNear)) && (
        <Doubt
          text={
            isNowhere && where.switchedNear
              ? `No town found nearby. With latitude and longitude swapped, it is near ${where.switchedNear}.`
              : "Latitude and longitude look swapped."
          }
          button="Swap them"
          onClick={swapCoordinates}
        />
      )}
      {(["far", "turned"] as const).map((kind) => {
        const features = strays
          .filter((s) => s.isTurned === (kind === "turned"))
          .map((s) => s.feature);
        if (!features.length) return null;
        const isKept = kept.includes(kind);
        const [text, button] = STRAY_TEXTS[kind][isKept ? "kept" : "out"];
        return (
          <Doubt
            key={kind}
            text={`${text}: ${describePlaces(features)}`}
            button={button}
            onClick={() => keepStrays(kind, !isKept)}
          />
        );
      })}
      {problems.map((problem) => (
        <p key={problem}>{problem}</p>
      ))}
    </div>
  );
}

const Doubt = ({
  text,
  button,
  onClick,
}: {
  text: string;
  button: string;
  onClick: () => void;
}) => (
  <p className="flex items-center justify-between gap-3">
    {text}
    <Button
      variant="outline"
      size="sm"
      className="h-8 [@media(pointer:coarse)]:h-11"
      onClick={onClick}
    >
      {button}
    </Button>
  </p>
);
