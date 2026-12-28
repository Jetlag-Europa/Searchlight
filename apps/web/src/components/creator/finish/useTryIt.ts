import { useState } from "react";
import { toast } from "react-toastify";

import { $game } from "@/lib/creator/derive";
import { tryOnDevice } from "@/lib/creator/exportActions";

/** Opens the map as a test game on this device. */
export function useTryIt() {
  const [busy, setBusy] = useState(false);
  const tryIt = async () => {
    const game = $game.get();
    if (!game.ok) return;
    setBusy(true);
    try {
      await tryOnDevice(game);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't start a test game.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, tryIt };
}
