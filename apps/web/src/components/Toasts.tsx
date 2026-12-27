import { useStore } from "@nanostores/react";
import { useEffect } from "react";
import { toast, ToastContainer } from "react-toastify";

import { appUpdate } from "@/lib/appUpdate";

/** A page's toasts, among them the offer to reload into an update of the app. */
export function Toasts() {
  const update = useStore(appUpdate);
  useEffect(() => {
    if (!update) return;
    toast(
      () => (
        <div className="flex w-full items-center justify-between gap-3">
          <span>A new version of Searchlight is available</span>
          <button
            className="shrink-0 rounded-md border border-current px-3 py-1 text-sm font-semibold"
            onClick={update.reload}
          >
            Reload
          </button>
        </div>
      ),
      { toastId: "service-worker-update", autoClose: false, closeOnClick: false },
    );
  }, [update]);
  return <ToastContainer />;
}
