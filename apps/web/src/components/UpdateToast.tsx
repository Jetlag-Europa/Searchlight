import { createRoot } from "react-dom/client";
import { toast, ToastContainer } from "react-toastify";

const TOAST_ID = "service-worker-update";

/** Offers to reload into an update of the app. */
export function showUpdate(reload: () => void): void {
  // A page with no toasts of its own (see Layout.astro).
  if (!document.querySelector("astro-island, .Toastify")) {
    createRoot(document.body.appendChild(document.createElement("div"))).render(<ToastContainer />);
  }
  toast(
    () => (
      <div className="flex w-full items-center justify-between gap-3">
        <span>A new version of Searchlight is available</span>
        <button
          className="shrink-0 rounded-md border border-current px-3 py-1 text-sm font-semibold"
          onClick={reload}
        >
          Reload
        </button>
      </div>
    ),
    {
      toastId: TOAST_ID,
      autoClose: false,
      closeOnClick: false,
    },
  );
}
