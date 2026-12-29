import { readFile } from "node:fs/promises";

import type { Page } from "@playwright/test";

import { mockApi, mockServices } from "./creatorServices";
import { expect, test } from "./fixtures";
import { desktop, phone } from "./sessions";

/**
 * The Map Creator from a town's name to a game file. The public services it asks are mocked,
 * and so is Searchlight's API where it's needed, so this needs only the web app.
 */

type Point = [lng: number, lat: number];

const CASINO: Point = [8.5152, 47.1623];

/** Picks Zug and waits until its game is built. */
async function buildZug(page: Page) {
  await mockServices(page);
  await page.goto("/create");
  await page.getByPlaceholder("City, region or country").fill("Zug");
  await page.getByRole("option", { name: /^Zug Switzerland/ }).click();
  await expect(page.getByRole("button", { name: /^Museum/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
}

interface SavedGame {
  hidingZones: { features: { features: { id: string; geometry: { coordinates: Point } }[] } };
  features: { name: string; data: { features: { properties: { name: string } }[] } }[];
}

/** The game in the file that Finish saves. */
async function savedGame(page: Page): Promise<SavedGame> {
  await page.getByRole("button", { name: "Finish" }).click();
  const dialog = page.getByRole("dialog");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const file = await readFile(await (await download).path(), "utf8");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  return JSON.parse(file) as SavedGame;
}

async function savedCasino(page: Page): Promise<Point> {
  const { hidingZones } = await savedGame(page);
  return hidingZones.features.features.find((f) => f.id === "casino")!.geometry.coordinates;
}

// The map jumps instead of flying, so nothing has to wait for it.
test.use({ contextOptions: { reducedMotion: "reduce" } });

test.describe("desktop", () => {
  test.use(desktop);

  test("builds a town, moves a pin, saves the file and opens as it was left", async ({ page }) => {
    await buildZug(page);

    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Casino");
    await page.getByRole("option", { name: "Casino" }).click();
    const card = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(card).toHaveValue("Casino");
    await expect(card).toBeFocused();
    // Found stations come to the middle of what the panels leave free.
    const pin = { x: 790, y: 354 };
    await page.mouse.move(pin.x, pin.y);
    await page.mouse.down();
    await page.mouse.move(pin.x - 100, pin.y, { steps: 5 });
    await page.mouse.up();

    const moved = await savedCasino(page);
    expect(moved[0]).toBeLessThan(CASINO[0] - 0.005);
    expect(moved[1]).toBeCloseTo(CASINO[1], 3);

    await page.keyboard.press("Control+z");
    expect(await savedCasino(page)).toEqual(CASINO);

    await page.reload();
    await expect(page.getByLabel("Name of the map")).toHaveValue("Zug");
    expect(await savedCasino(page)).toEqual(CASINO);
    await page.getByRole("button", { name: "Redo" }).click();
    expect(await savedCasino(page)).toEqual(moved);
  });

  test("gives the focus back after dialogs", async ({ page }) => {
    await buildZug(page);
    const isBack = async (name: string | RegExp, key = "Enter") => {
      const button = page.getByRole("button", { name }).first();
      await button.focus();
      await page.keyboard.press(key);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(button).toBeFocused();
    };
    await isBack("Finish");
    await isBack("Search or do anything");
    await isBack("Finish", "Control+k");
    await isBack(/Almost ready|Ready to play/);
  });

  test("leaves out the bad rows of a table, and says which", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    await page.getByRole("button", { name: "Open a file" }).click();
    const csv = [
      "name,latitude,longitude",
      "Zug,47.1737,8.515",
      "Casino,47.1623,8.5152",
      "Oberwil,47.1477,8.5099",
      "Nowhere,0,0",
      "Broken,95,8.5",
    ].join("\n");
    await page
      .getByLabel("Files to open")
      .setInputFiles({ name: "odd.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Nowhere (line 5)");
    await expect(dialog).toContainText("outside the world (line 6)");
    await dialog.getByRole("button", { name: "Open", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await savedCasino(page)).toEqual(CASINO);
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByRole("dialog")).toContainText(/3\s*hiding zones/);
  });

  test("keeps what was edited and the region questions when the play area changes", async ({
    page,
  }) => {
    await buildZug(page);
    await expect(page.getByRole("button", { name: /^Borough 4/ })).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Casino");
    await page.getByRole("option", { name: "Casino" }).click();
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Kasino");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(name).toBeHidden();

    await page.getByRole("button", { name: /^Play area/ }).click();
    await page.getByRole("checkbox", { name: "Baar" }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Hiding zones 9/ })).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Casino");
    await expect(page.getByRole("option", { name: "Kasino" })).toBeVisible();
    await page.getByRole("combobox").fill("Baar");
    await expect(page.getByRole("option", { name: "Baar" }).first()).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(page.getByRole("status").getByText("Saved")).toBeVisible();
    const { features } = await savedGame(page);
    const districts = features.find((f) => f.name === "Borough")!.data.features;
    expect(districts.map((f) => f.properties.name)).toEqual(
      expect.arrayContaining(["Nordost", "Nordwest", "Südost", "Südwest"]),
    );
  });
});

test.describe("adding it to Searchlight", () => {
  test.use(desktop);

  test("adds the game, then updates it after a change", async ({ page }) => {
    const { imports } = await mockApi(page);
    await buildZug(page);
    await page.getByRole("button", { name: "Finish" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Add to Searchlight" }).click();
    await expect(dialog.getByRole("status").getByText("Zug is on Searchlight")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("switch", { name: "Thermometer" }).click();
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(dialog).toContainText("Thermometer");
    await dialog.getByRole("button", { name: "Update Zug" }).click();
    await expect(dialog.getByRole("status").getByText("Zug is on Searchlight")).toBeVisible();
    expect(imports).toEqual(["/games/import", "/games/g1/import"]);
  });
});

test.describe("phone", () => {
  test.use(phone);

  test("places a station", async ({ page }) => {
    await buildZug(page);
    await expect(page.getByRole("button", { name: "Zones 8" })).toBeVisible();
    await page.getByLabel("Add", { exact: true }).tap();
    await page.getByRole("menuitem", { name: "Station" }).tap();
    await page.getByRole("button", { name: "Place here" }).tap();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Guthirt");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Zones 9" })).toBeVisible();
  });
});
