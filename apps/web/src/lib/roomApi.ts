export async function roomApi<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch((import.meta.env.PUBLIC_API_BASE ?? "") + path, {
    method,
    credentials: path.startsWith("/sessions/") ? "include" : "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok)
    throw Object.assign(
      new Error((await response.json().catch(() => null))?.message ?? "Could not reach the room."),
      { status: response.status },
    );
  return response.json();
}
