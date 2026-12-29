import {
  leaveOutFar,
  type Review as ReviewState,
  swapCoordinates,
} from "@/components/creator/import/flow";
import { Button } from "@/components/ui/button";

/** What is odd about the file: skipped rows, swapped coordinates, pins far away. */
export function Problems({ problems, looksSwapped, far }: ReviewState) {
  if (!problems.length && !looksSwapped && !far.length) return null;
  return (
    <div
      role="status"
      className="space-y-1.5 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-[13px]"
    >
      {looksSwapped && (
        <Doubt
          text="Latitude and longitude look the wrong way round."
          button="Switch them"
          onClick={swapCoordinates}
        />
      )}
      {!looksSwapped && far.length > 0 && (
        <Doubt
          text={`Far away from everything else: ${far.join(", ")}`}
          button="Leave out"
          onClick={leaveOutFar}
        />
      )}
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
