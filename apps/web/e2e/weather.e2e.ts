import { readFile } from "node:fs/promises";

import { API_BASE, expect, test, testLogin, waitForTestHook } from "./fixtures";
import { createSession, openBoard, useThrowawaySessions } from "./sessions";

test.describe("Online", () => {
  useThrowawaySessions();

  test("private weather lookup, hider replies and reusable room", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(90000);
    const session = await createSession(request, "Weather");
    await testLogin(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    let calls = 0;
    await page.route("https://api.open-meteo.com/**", (route) => {
      calls++;
      return route.fulfill({
        json: Array.from({ length: 49 }, (_, i) => ({
          location_id: i,
          current: { temperature_2m: 9 + (i % 7) },
        })),
      });
    });
    await openBoard(page, session);
    await waitForTestHook(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const add = async (kind: string) => {
      await button("Add Question").click();
      await button("Add " + kind).click();
    };
    await add("Weather");
    expect(calls).toBe(0);
    await button("Ask and freeze weather").click();
    await expect(page.getByText("Temperature · Seeker 12°C")).toBeVisible();
    await button("Copy lookup link").click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const guest = await browser.newPage({
      viewport: { width: 390, height: 830 },
      serviceWorkers: "block",
    });
    const preview = guest.getByRole("group", { name: "Preview answer" });
    const answer = guest.getByRole("group", { name: "Your answer" });
    const overlay = guest.locator(".weather-preview");
    await guest.goto(link);
    await expect(overlay).toBeVisible();
    await expect(preview.getByRole("button", { name: "All" })).toContainText("51");
    await expect(preview.getByRole("button", { name: "Higher" })).toContainText("34");
    const dots = guest.locator(".leaflet-weather-zones-pane canvas");
    await expect(dots).toHaveCount(1);
    await guest.getByRole("button", { name: "Show hiding zones" }).click();
    await expect(dots).toHaveCount(0);
    await guest.getByRole("button", { name: "Show hiding zones" }).click();
    await expect(dots).toHaveCount(1);
    const both = await overlay.getAttribute("src");
    await preview.getByRole("button", { name: "Lower" }).click();
    await expect(overlay).not.toHaveAttribute("src", both!);
    await expect(guest.getByText("Either answer")).toBeVisible();
    await guest.locator(".leaflet-container").click();
    const coordinates = guest.getByRole("button", { name: "Coordinates" });
    await expect(coordinates).toHaveAttribute("aria-expanded", "false");
    await coordinates.click();
    await expect(guest.getByLabel("Latitude")).not.toHaveValue("");
    await expect(guest.getByRole("button", { name: "Send answer" })).toHaveCount(0);
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await guest.getByLabel("Latitude").fill("50.85");
    await guest.getByLabel("Longitude").fill("5.9");
    await expect(guest.getByText(/Tie · choose/)).toBeVisible();
    await button("Hider room").click();
    await button("Create hider room").click();
    await button("Copy room link").click();
    const room = await page.evaluate(() => navigator.clipboard.readText());
    await guest.goto(room);
    await expect(guest.getByText(/Waiting for the next/)).toBeVisible();
    const saved = async () =>
      (await (await request.get(API_BASE + "/sessions/" + session.id + "/questions")).json())
        .questions;
    await expect.poll(async () => (await saved())[0]?.payloadJson.data.snapshot?.seeker).toBe(12);
    await button("Send to hiders").click();
    await expect(overlay).toBeVisible({ timeout: 10000 });
    await expect(overlay).toHaveAttribute("src", both!);
    await expect(preview.getByRole("button", { name: "All" })).toContainText("51");
    await expect(preview.getByRole("button", { name: "Higher" })).toContainText("34");
    await preview.getByRole("button", { name: "Higher" }).click();
    await expect(overlay).not.toHaveAttribute("src", both!);
    await expect(guest.getByRole("button", { name: "Send answer" })).toBeDisabled();
    await expect(guest.getByRole("button", { name: "Send answer" })).toBeInViewport({ ratio: 1 });
    await coordinates.click();
    await guest.getByLabel("Latitude").fill("50.85");
    await guest.getByLabel("Longitude").fill("5.61");
    await expect(answer.getByRole("button", { name: "Lower" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await guest.getByLabel("Longitude").fill("5.9");
    await expect(guest.getByText(/Tie · choose/)).toBeVisible();
    await expect(guest.getByRole("button", { name: "Send answer" })).toBeDisabled();
    await answer.getByRole("button", { name: "Higher" }).click();
    await guest.getByRole("button", { name: "Send answer" }).click();
    await expect(guest.getByText(/Answer sent/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(button("Higher")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".weather-hint")).toHaveCount(1);
    await expect(page.getByText("34 of 51 zones left", { exact: true })).toBeVisible();
    await page.reload();
    await expect(button("Higher")).toHaveAttribute("aria-pressed", "true", { timeout: 15000 });
    await expect(page.getByText("34 of 51 zones left", { exact: true })).toBeVisible();
    expect(calls).toBe(1);
    await add("Radius");
    await expect.poll(async () => (await saved()).length).toBe(2);
    await button("Hider room").click();
    await button("Send to hiders").click();
    await expect(guest.getByText(/Are you within/)).toBeVisible({ timeout: 10000 });
    await expect(overlay).toHaveCount(0);
    await answer.getByRole("button", { name: "Outside" }).click();
    await guest.getByRole("button", { name: "Send answer" }).click();
    await expect.poll(async () => (await saved())[1]?.payloadJson.data.within).toBe(false);
    await button("Close room").click();
    await expect(guest.getByText("This room is closed.")).toBeVisible({ timeout: 10000 });
    await guest.close();
  });
});

test("local demo can retry a failed snapshot and use a private GPS lookup", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write", "geolocation"]);
  await context.setGeolocation({ latitude: 50.85, longitude: 5.61 });
  let calls = 0;
  await page.route("https://api.open-meteo.com/**", (route) => {
    calls++;
    if (calls === 1) return route.fulfill({ status: 503 });
    return route.fulfill({
      json: Array.from({ length: 49 }, (_, i) => ({
        location_id: i,
        current: { wind_speed_10m: (calls === 2 ? 20 : 10) + (i % 7) },
      })),
    });
  });
  await page.goto("/local/");
  await page
    .locator('input[type=file][accept*="json"]')
    .first()
    .setInputFiles({
      name: "weather-test.game.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          ...JSON.parse(
            await readFile("tests/fixtures/games/south-limburg-2026.game.json", "utf8"),
          ),
          weather: true,
          weatherSettings: { wind: 5 },
        }),
      ),
    });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Add Question").click();
  await button("Add Weather").click();
  await page.getByLabel("Weather metric").selectOption("wind");
  await button("Preview weather").click();
  await expect(page.getByText(/Weather service unavailable/)).toBeVisible();
  await button("Preview weather").click();
  await expect(page.getByText(/Range 20–25 km/)).toBeVisible();
  await expect(page.getByText(/Ties unshaded/)).toBeVisible();
  const allZones = page.getByText("51 of 51 zones left", { exact: true });
  const layer = page.locator(".weather-hint");
  const both = await layer.getAttribute("src");
  await button("Higher").click();
  await expect(layer).not.toHaveAttribute("src", both!);
  const higher = await layer.getAttribute("src");
  await button("Lower").click();
  await expect(layer).not.toHaveAttribute("src", higher!);
  await expect(button("Copy lookup link")).toHaveCount(0);
  await expect(allZones).toBeVisible();
  expect(calls).toBe(2);
  await button("Ask and freeze weather").click();
  await expect(page.getByText(/Wind speed · Seeker 15 km/)).toBeVisible();
  await expect(layer).toHaveCount(0);
  await button("Copy lookup link").click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link.length).toBeLessThan(1500);
  await expect(allZones).toBeVisible();
  // The western zones read 10, the others tie at 15. Changing the answer
  // restores the excluded zones without a second fetch.
  await button("Higher").click();
  await expect(page.getByText("34 of 51 zones left", { exact: true })).toBeVisible();
  await button("Lower").click();
  await expect(allZones).toBeVisible();
  await expect(page.locator(".weather-hint")).toHaveCount(1);
  await page.goto(link);
  await expect(page.locator(".weather-preview")).toBeVisible();
  await expect(button("Higher")).toContainText("34");
  await expect(button("Lower")).toContainText("51");
  const surface = page.locator(".weather-preview");
  const beforeGps = await surface.boundingBox();
  const sent: string[] = [];
  page.on("request", (r) => sent.push(r.url() + (r.postData() ?? "")));
  await button("Use my location").click();
  await expect(page.getByText("10 km/h · Lower")).toBeVisible();
  await expect(page.locator('.leaflet-marker-pane path[fill="#0f172a"]')).toBeVisible();
  expect(await surface.boundingBox()).toEqual(beforeGps);
  expect(sent.join(" ")).not.toMatch(/50\.85|5\.61|open-meteo|hider\/answer/);
  expect(calls).toBe(3);
});
