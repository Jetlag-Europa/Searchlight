import { Check, CircleMinus, ExternalLink } from "lucide-react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Button } from "@/components/ui/button";
import {
  boardingLabel,
  classifyStationAccessibility,
  decisionApplies,
  flagLabel,
  relevantScopesOf,
  statusLabel,
} from "@/lib/creator/accessibility";
import type { Station } from "@/lib/creator/state/doc";
import { useDoc } from "@/lib/creator/state/store";

const STATUS_DOT: Record<string, string> = {
  full: "#0d9488",
  partial: "#d97706",
  none: "#be123c",
  unknown: "#64748b",
};

/** Step-free accessibility summary and details shown in a station's map card. */
export function Accessibility({ station }: { station: Station }) {
  const rule = useDoc((doc) => doc.stationRules.accessibility);
  const chosen = useDoc((doc) => doc.stationRules.modes);
  const coveredModes = useDoc((doc) => doc.accessibilityInfo?.coveredModes);

  const rec = station.accessibility;
  if (!rule && !rec && !station.accessDecision) return null;

  const req = rule?.requirement ?? station.accessDecision?.requirement ?? "to_platform";
  const activeModes = new Set(chosen);
  const status = classifyStationAccessibility(station, req, activeModes, coveredModes);
  if (status === null || status === "not_assessed") return null;

  const decision = decisionApplies(station.accessDecision, req)
    ? station.accessDecision
    : undefined;
  const effectiveStatus =
    decision?.verdict === "ok" ? "full" : decision?.verdict === "no" ? "none" : status;
  const scopes = rec ? relevantScopesOf(rec, station.modes, activeModes, coveredModes) : [];
  const headline =
    decision?.verdict === "ok" ? "Checked — step-free" : statusLabel(effectiveStatus);
  const noteText = decision?.note || rec?.note;

  const summary = (
    <span className="min-w-0">
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <span
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: STATUS_DOT[effectiveStatus] ?? "#64748b" }}
          aria-hidden
        />
        {headline}
        {rec?.grade && (
          <span className="rounded bg-secondary px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
            {rec.gradeSystem === "nr" ? `Cat ${rec.grade}` : rec.grade}
          </span>
        )}
      </span>
      {noteText && <span className="mt-0.5 block">{noteText}</span>}
    </span>
  );

  const hasDetails = Boolean(rec || (rule && status === "partial") || decision);
  if (!hasDetails) return <p className="px-0.5 text-xs text-muted-foreground">{summary}</p>;

  return (
    <details className="px-0.5 text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {summary}
      </summary>
      <div className="mt-1.5 grid gap-1.5 pl-3.5">
        {scopes.length > 1 && (
          <ul className="grid gap-1">
            {scopes.map((sc, i) => (
              <li key={i}>
                <span className="text-foreground">
                  {sc.lines?.join(", ") || sc.modes.join(", ")}:
                </span>{" "}
                {sc.access === "none"
                  ? "Not step-free"
                  : sc.access === "unknown"
                    ? "No step-free data"
                    : `${sc.access === "full" ? "Step-free" : "Partial"} · ${boardingLabel(sc.boarding)}`}
              </li>
            ))}
          </ul>
        )}
        {scopes.length <= 1 && rec && (
          <p>
            Boarding: <span className="text-foreground">{boardingLabel(rec.boarding)}</span>
          </p>
        )}
        {rec?.flags && rec.flags.length > 0 && <p>{rec.flags.map(flagLabel).join(" · ")}</p>}
        {(rec?.lifts || rec?.toilet) && (
          <p>
            {[
              rec.lifts && "Lifts (check live status before playing)",
              rec.toilet && (rec.radarKey ? "Accessible toilet (Radar key)" : "Accessible toilet"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {rec && (
          <p className="flex flex-wrap items-center gap-x-2 text-[11px]">
            <span>
              Source: {rec.source}
              {rec.updated && ` (${rec.updated})`}
            </span>
            {rec.url && (
              <a
                href={rec.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-foreground"
              >
                Info <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </p>
        )}
        {rule && (status === "partial" || decision) && (
          <div className="mt-1 flex gap-1.5">
            {decision?.verdict !== "ok" && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs max-md:h-11 max-md:px-3"
                onClick={() =>
                  dispatchWithUndo(
                    {
                      type: "stations/accessDecision",
                      uids: [station.uid],
                      decision: {
                        verdict: "ok",
                        ...(decision?.note && { note: decision.note }),
                        requirement: req,
                      },
                    },
                    `${station.name} kept`,
                  )
                }
              >
                <Check className="size-3" aria-hidden /> Keep
              </Button>
            )}
            {decision?.verdict !== "no" && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs text-red-400 hover:text-red-300 max-md:h-11 max-md:px-3"
                onClick={() =>
                  dispatchWithUndo(
                    {
                      type: "stations/accessDecision",
                      uids: [station.uid],
                      decision: {
                        verdict: "no",
                        ...(decision?.note && { note: decision.note }),
                        requirement: req,
                      },
                    },
                    `${station.name} excluded`,
                  )
                }
              >
                <CircleMinus className="size-3" aria-hidden /> Exclude
              </Button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
