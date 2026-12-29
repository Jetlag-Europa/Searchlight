import {
  leaveOutFar,
  type Review as ReviewState,
  swapCoordinates,
} from "@/components/creator/import/flow";
import { Button } from "@/components/ui/button";

/** What is odd about the file: skipped rows, swapped coordinates, pins far away. */
export function Problems({ problems, looksSwapped, far, where }: ReviewState) {
  const isNowhere = where?.near === null;
  if (!problems.length && !looksSwapped && !far.length && !isNowhere) return null;
  return (
    <div
      role="status"
      className="space-y-1.5 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-[13px]"
    >
      {isNowhere && !where.switchedNear && (
        <p>There is no town anywhere near this. Are the coordinates right?</p>
      )}
      {(looksSwapped || (isNowhere && where.switchedNear)) && (
        <Doubt
          text={
            isNowhere && where.switchedNear
              ? `There is no town anywhere near this. With latitude and longitude switched, it is near ${where.switchedNear}.`
              : "Latitude and longitude look the wrong way round."
          }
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
