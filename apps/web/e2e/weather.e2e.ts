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
    await guest.goto(link);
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
    await expect(guest.getByText("Temperature · Seeker 12°C")).toBeVisible({ timeout: 10000 });
    await guest.getByLabel("Your answer").selectOption({ label: "Higher" });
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
    await guest.getByLabel("Your answer").selectOption({ label: "Outside" });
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
  const sent: string[] = [];
  page.on("request", (r) => sent.push(r.url() + (r.postData() ?? "")));
  await button("Use my location").click();
  await expect(page.getByText("10 km/h · Lower")).toBeVisible();
  expect(sent.join(" ")).not.toMatch(/50\.85|5\.61|open-meteo|hider\/answer/);
  expect(calls).toBe(3);
});
