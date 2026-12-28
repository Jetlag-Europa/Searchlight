import type { LucideIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { layerIcon } from "@/components/creator/icons";
import type { Layer } from "@/lib/creator/state/doc";

export type IconPictures = ReadonlyMap<LucideIcon, HTMLImageElement>;

/** The questions' icons as pictures for the canvas. Render `host` somewhere. */
export function usePinIcons(layers: readonly Layer[]) {
  const [pictures, setPictures] = useState<IconPictures>(new Map());
  const icons = new Set(layers.filter((l) => l.family === "points").map(layerIcon));

  const add = useCallback((Icon: LucideIcon, svg: SVGSVGElement | null) => {
    if (!svg) return;
    const picture = new Image();
    picture.onload = () => setPictures((known) => new Map(known).set(Icon, picture));
    picture.src = `data:image/svg+xml,${encodeURIComponent(svg.outerHTML)}`;
  }, []);

  const host = (
    <span hidden>
      {[...icons].map((Icon) => (
        <PinIcon key={Icon.displayName} icon={Icon} add={add} />
      ))}
    </span>
  );
  return { pictures, host };
}

function PinIcon({
  icon: Icon,
  add,
}: {
  icon: LucideIcon;
  add: (icon: LucideIcon, svg: SVGSVGElement | null) => void;
}) {
  const ref = useCallback((svg: SVGSVGElement | null) => add(Icon, svg), [Icon, add]);
  return <Icon ref={ref} color="#fff" size={56} strokeWidth={2.25} />;
}
