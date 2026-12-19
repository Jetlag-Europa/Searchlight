// API responses as Fastify and a reverse proxy send them.

export const SESSION_NOT_FOUND_BODY = {
  statusCode: 404,
  error: "Not Found",
  message: "Session not found",
};

/** Fastify's own 404 for a route the API doesn't have. */
export const routeNotFoundBody = (method: string, path: string) => ({
  message: `Route ${method}:${path} not found`,
  error: "Not Found",
  statusCode: 404,
});

export const sessionNotFound = () => Response.json(SESSION_NOT_FOUND_BODY, { status: 404 });
export const forbidden = () =>
  Response.json({ statusCode: 403, error: "Forbidden", message: "Forbidden" }, { status: 403 });
export const routeNotFound = (method = "GET", path = "/x") =>
  Response.json(routeNotFoundBody(method, path), { status: 404 });

/** A proxy's 404, or its or a firewall's 403 page: these reach the app only on a same-origin setup. */
const proxyAnswer = (status: number, body: string, type: string) =>
  new Response(body, { status, headers: { "content-type": type } });
export const plainTextNotFound = () =>
  proxyAnswer(404, "404 page not found", "text/plain; charset=utf-8");
export const htmlForbidden = () =>
  proxyAnswer(403, "<html><body>Access denied</body></html>", "text/html");

/**
 * 403s and 404s that say nothing about the session: a 404 for a route the running API doesn't
 * have (an older or newer build), and a proxy's.
 */
export const notTheSession: Array<[string, () => Response]> = [
  ["a route-not-found 404", () => routeNotFound()],
  ["a proxy's plain-text 404", () => plainTextNotFound()],
  ["a proxy's HTML 403", () => htmlForbidden()],
];
