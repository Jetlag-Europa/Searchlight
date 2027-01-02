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
  await page.getByPlaceholder("City, region or ticket").fill("Zug");
  await page.getByRole("option", { name: /^Zug Switzerland/ }).click();
  await expect(page.getByRole("button", { name: /^Museum/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
}

interface SavedGame {
  hidingZones: {
    departures?: object;
    features: { features: { id: string; geometry: { coordinates: Point } }[] };
  };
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

/** Drags one finger along these points, as the browser gets it from a touch screen. */
async function swipe(page: Page, [from, ...path]: Point[], holdMs = 0) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: Point) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at ? [{ x: at[0], y: at[1] }] : [],
    });
  await touch("touchStart", from);
  await page.waitForTimeout(holdMs);
  let [x, y] = from;
  for (const [toX, toY] of path) {
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      await touch("touchMove", [x + ((toX - x) * i) / steps, y + ((toY - y) * i) / steps]);
      await page.waitForTimeout(16);
    }
    [x, y] = [toX, toY];
  }
  // Or what was scrolled goes on by itself.
  await page.waitForTimeout(100);
  await touch("touchEnd");
}

/** Finds the Casino with the command bar: it is selected and in the middle of the free map then. */
async function selectCasino(page: Page) {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Casino");
  await page.getByRole("option", { name: "Casino" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Casino");
}

// The map jumps instead of flying, so nothing has to wait for it.
test.use({ contextOptions: { reducedMotion: "reduce" } });

test.describe("desktop", () => {
  test.use(desktop);

  test("keeps the map dim around the shrinking play area during zoom", async ({ page }) => {
    await buildZug(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const pane = page.locator(".leaflet-overlay-pane");
    // Inspect the animation as soon as the shade is inserted, even on slow frames.
    const coverage = await pane.evaluateHandle((el) => {
      const result: Record<string, string | number> = {};
      const observer = new MutationObserver(() => {
        const ground = el.querySelector("canvas")!;
        const shade = ground.previousElementSibling;
        if (!shade) return;
        observer.disconnect();
        const strips = [...shade.children];
        const shadeRect = shade.getBoundingClientRect();
        for (const strip of strips) {
          const animation = strip.getAnimations()[0];
          if (animation) animation.currentTime = Number(animation.effect!.getTiming().duration);
        }
        const rects = strips.map((s) => s.getBoundingClientRect());
        const top = rects.find(
          (r) => Math.abs(r.top - shadeRect.top) < 1 && r.width > shadeRect.width - 1,
        );
        const bottom = rects.find(
          (r) => Math.abs(r.bottom - shadeRect.bottom) < 1 && r.width > shadeRect.width - 1,
        );
        const left = rects.find(
          (r) => Math.abs(r.left - shadeRect.left) < 1 && r.width < shadeRect.width - 1,
        );
        const right = rects.find(
          (r) => Math.abs(r.right - shadeRect.right) < 1 && r.width < shadeRect.width - 1,
        );
        result.color = strips[0] ? getComputedStyle(strips[0]).backgroundColor : "";
        result.edges = [
          top?.height ?? 0,
          right?.width ?? 0,
          bottom?.height ?? 0,
          left?.width ?? 0,
        ].every((n) => n > 0)
          ? 4
          : 0;
        result.width = shadeRect.width / window.innerWidth;
        result.shadow = getComputedStyle(ground).boxShadow;
      });
      observer.observe(el, { childList: true });
      return result;
    });
    await page.getByRole("button", { name: "Zoom out", exact: true }).click();
    await expect
      .poll(() => coverage.jsonValue())
      .toMatchObject({
        color: "rgba(11, 23, 48, 0.42)",
        edges: 4,
        width: 1,
        shadow: "none",
      });
    await expect(pane.locator(":scope > div")).toHaveCount(0);
  });

  test("redraws zones after a rapid double zoom and question view", async ({ page }) => {
    await buildZug(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
    await zoomOut.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    const zones = page.locator(".leaflet-overlay-pane canvas").nth(1);
    await page
      .getByRole("button", { name: /^Museum/ })
      .first()
      .click();
    await expect.poll(() => zones.evaluate((c: HTMLCanvasElement) => c.width)).toBe(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(zones).toHaveCSS("opacity", "1");
    await expect.poll(() => zones.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
  });

  test("fades from the current zone opacity and releases idle previews", async ({ page }) => {
    await buildZug(page);
    const canvases = page.locator(".leaflet-overlay-pane canvas");
    const zones = canvases.nth(1);
    const museums = page.getByRole("button", { name: /^Museum/ }).first();
    await museums.hover();
    await expect(zones).toHaveCSS("opacity", "0.4");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const start = await zones.evaluateHandle((el) => {
      const result: string[] = [];
      const observer = new MutationObserver(() => {
        for (const animation of el.getAnimations()) {
          const frames = (animation.effect as KeyframeEffect).getKeyframes();
          if (Number(frames.at(-1)?.opacity) === 1) {
            result.push(String(frames[0].opacity));
            observer.disconnect();
          }
        }
      });
      observer.observe(el, { attributes: true, attributeFilter: ["style"] });
      return result;
    });
    await page.mouse.move(990, 340);
    await expect.poll(() => start.jsonValue()).toEqual(["0.4"]);
    await expect(zones).toHaveCSS("opacity", "1");

    await page.locator('[data-opens="radar"]').click();
    const radius = page
      .locator('[aria-label="Radar radii"] button, [aria-label="Add a radius"] button')
      .first();
    const radar = canvases.nth(3);
    await radius.hover();
    await expect(radar).toBeVisible();
    await expect(radar).toHaveCSS("opacity", "1");
    await page.mouse.move(990, 340);
    await expect(radar).toHaveJSProperty("width", 0);
    await expect(radar).toHaveJSProperty("height", 0);
    await radius.hover();
    await expect(radar).toBeVisible();
    await expect(radar).toHaveCSS("opacity", "1");
  });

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

  test("drags the pin that is grabbed, not one nearby, and offers to take it back", async ({
    page,
  }) => {
    await buildZug(page);
    await selectCasino(page);
    const pin = { x: 790, y: 354 };
    const drag = async (dx: number, isCancelled = false) => {
      await page.mouse.move(pin.x + dx, pin.y);
      await page.mouse.down();
      await page.mouse.move(pin.x + dx + 60, pin.y + 60, { steps: 5 });
      if (isCancelled) await page.keyboard.press("Escape");
      await page.mouse.up();
    };
    const undo = page.getByRole("alert").getByRole("button", { name: "Undo" });

    await drag(0, true);
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
    await drag(0);
    await expect(page.getByText("Casino moved")).toBeVisible();
    await undo.click();
    expect(await savedCasino(page)).toEqual(CASINO);

    await drag(12);
    await expect(page.getByRole("button", { name: "Undo", exact: true }).first()).toBeDisabled();
    expect(await savedCasino(page)).toEqual(CASINO);
  });

  test("moves a lassoed group by its pins only", async ({ page }) => {
    await buildZug(page);
    await selectCasino(page);
    await page.getByRole("button", { name: "Lasso select" }).click();
    const map = page.locator(".leaflet-container");
    const draw = async (from: Point, ...path: Point[]) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      for (const to of path) await page.mouse.move(...to, { steps: 5 });
      await page.mouse.up();
    };
    const around: Point[] = [
      [700, 300],
      [880, 300],
      [880, 500],
      [700, 500],
    ];
    const selected = page.getByLabel("Selection", { exact: true });
    await draw([700, 480], ...around);
    await expect(selected).toContainText("2 stations");

    // Beside a pin another lasso begins.
    await page.mouse.move(776, 354);
    await expect(map).toHaveCSS("cursor", "crosshair");
    await draw([776, 354], ...around);
    await expect(selected).toContainText("2 stations");
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();

    await page.mouse.move(790, 354);
    await expect(map).toHaveCSS("cursor", "move");
    await draw([790, 354], [850, 354]);
    await expect(page.getByText("2 stations moved")).toBeVisible();
    await expect(selected).toContainText("2 stations");
  });

  test("grabs a pin with an icon by all of it", async ({ page }) => {
    await buildZug(page);
    await page
      .getByRole("button", { name: /^Museum/ })
      .first()
      .click();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Museum Burg");
    await page.getByRole("option", { name: "Museum Burg Zug" }).click();
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(/Burg/);
    const map = page.locator(".leaflet-container");
    const drag = async (dx: number) => {
      await page.mouse.down();
      await page.mouse.move(790 + dx, 414, { steps: 5 });
      // Or the map goes on by itself.
      await page.waitForTimeout(100);
      await page.mouse.up();
    };
    await page.mouse.move(790 - 17, 354);
    await expect(map).not.toHaveCSS("cursor", "move");
    await drag(-17);
    // The map went along, by 60 pixels.
    await page.mouse.move(790 - 11, 414);
    await expect(map).toHaveCSS("cursor", "move");
    await expect(page.getByText("Museum Burg Zug moved")).toBeHidden();
    await drag(-60);
    await expect(page.getByText("Museum Burg Zug moved")).toBeVisible();
  });

  test("lets go of a slider when a pen is lifted beside it", async ({ page }) => {
    await buildZug(page);
    const slider = page.getByRole("slider", { name: "Hiding radius" });
    const before = await slider.getAttribute("aria-valuetext");
    const box = (await slider.locator("../..").boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const pen = (type: "mousePressed" | "mouseMoved" | "mouseReleased", dx: number, dy: number) =>
      cdp.send("Input.dispatchMouseEvent", {
        type,
        x: box.x + dx,
        y: box.y + box.height / 2 + dy,
        button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mouseMoved" && dy === 0 ? 0 : 1,
        clickCount: 1,
        pointerType: "pen",
      });
    await pen("mousePressed", 30, 0);
    await pen("mouseMoved", 32, -60);
    await pen("mouseReleased", 32, -60);
    for (const dx of [40, 80, 120]) await pen("mouseMoved", dx, 0);
    await expect(slider).toHaveAttribute("aria-valuetext", before!);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
  });

  test("shows what the tool does again after a pin was undone", async ({ page }) => {
    await buildZug(page);
    await page.getByRole("button", { name: "Station", exact: true }).click();
    await page.mouse.click(900, 300);
    await expect(page.getByText("Click to add a station")).toBeHidden();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByText("Click to add a station")).toBeVisible();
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
    await isBack(/to fix|Ready to play/);
  });

  test("closes a panel with Escape", async ({ page }) => {
    await buildZug(page);
    const opener = page.locator('[data-opens="radar"]');
    await opener.press("Enter");
    await expect(opener).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await page.getByRole("button", { name: /^Play area/ }).press("Enter");
    await expect(page.getByRole("region", { name: "Play area" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(opener).toBeVisible();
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

  test("says so when a file's play area can't be used", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    await page.getByRole("button", { name: "Open a file" }).click();
    const placemark = (name: string, geometry: string) =>
      `<Folder><name>${name}</name><Placemark><name>${name}</name>${geometry}</Placemark></Folder>`;
    // There and back again.
    const corners = "<coordinates>8.5,47.1 8.55,47.15 8.6,47.2 8.5,47.1</coordinates>";
    const area = placemark(
      "Play area",
      `<Polygon><outerBoundaryIs><LinearRing>${corners}</LinearRing></outerBoundaryIs></Polygon>`,
    );
    const pin = `<Point><coordinates>${CASINO.join()}</coordinates></Point>`;
    const open = (...folders: string[]) =>
      page.getByLabel("Files to open").setInputFiles({
        name: "map.kml",
        mimeType: "application/vnd.google-earth.kml+xml",
        buffer: Buffer.from(`<kml><Document>${folders.join("")}</Document></kml>`),
      });
    const dialog = page.getByRole("dialog");
    const button = dialog.getByRole("button", { name: "Open", exact: true });
    const problem = "Not usable as play area, encloses nothing: Play area";

    await open(area);
    await expect(dialog).toContainText(problem);
    await expect(button).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open a file" }).click();
    await open(area, placemark("Stations", pin));
    await expect(dialog).toContainText(problem);
    await expect(dialog).toContainText("The play area can't be used: it will go around the pins.");
    await expect(button).toBeEnabled();
  });

  test("draws an area with the keyboard", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    await page.getByRole("button", { name: "Draw area" }).focus();
    await page.keyboard.press("Enter");
    const said = page.getByRole("region", { name: "Map" }).getByRole("status");
    for (const [i, key] of ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"].entries()) {
      await page.keyboard.press(`Shift+${key}`);
      await page.keyboard.press(i % 2 ? "Space" : "Enter");
      await expect(said).toContainText(`${i + 1} corner`);
    }
    await page.keyboard.press("Backspace");
    await expect(said).toHaveText("3 corners");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(said).toHaveText("Shape closed");
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  });

  test("draws an area with the mouse", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    await page.getByRole("button", { name: "Draw area" }).click();
    const said = page.getByRole("region", { name: "Map" }).getByRole("status");
    const corners = [
      { x: 700, y: 300 },
      { x: 900, y: 300 },
      { x: 900, y: 500 },
    ];
    for (const [i, { x, y }] of corners.entries()) {
      await page.mouse.click(x, y);
      await expect(said).toContainText(`${i + 1} corner`);
      // Any faster would be a double click.
      await page.waitForTimeout(400);
    }
    await page.mouse.click(corners[0].x, corners[0].y);
    await expect(said).toHaveText("Shape closed");
    await page.keyboard.press("Control+z");
    await expect(page.getByText("Click the first corner to finish")).toBeVisible();
    // Or with a double click at the last one.
    await page.mouse.dblclick(700, 500);
    await expect(page.getByText(/Drag the corners/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  });

  test("opens the place chosen once, whatever is pointed at or clicked meanwhile", async ({
    page,
  }) => {
    await mockServices(page);
    await page.route("https://qlever.dev/**", async (route) => {
      const query = new URLSearchParams(route.request().postData() ?? "").get("query");
      // An outline.
      if (query?.includes(" geo:hasGeometry/geo:asWKT ?wkt }"))
        await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.fallback();
    });
    await page.goto("/create");
    const search = page.getByPlaceholder("City, region or ticket");
    await search.fill("Zug");
    const zug = page.getByRole("option", { name: /^Zug Switzerland/ });
    const around = page.getByRole("option", { name: /^Zug and around/ });
    // Long enough for the outline to be asked for by pointing at it.
    await zug.hover();
    await page.waitForTimeout(400);
    await zug.dblclick();
    await around.hover();
    await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("New map");
    await page.getByRole("option", { name: "New map" }).click();
    const recent = page.getByRole("region", { name: "Recent maps" });
    await expect(recent).toContainText("Zug");
    await expect(recent.getByRole("button", { name: /more$/ })).toBeHidden();

    // Typing on leaves the place that was chosen.
    await search.fill("Zug");
    await around.click();
    await search.fill("Zu");
    await page.waitForTimeout(2500);
    await expect(search).toHaveValue("Zu");
    await expect(page.getByText("Couldn't get the outline")).toBeHidden();
  });

  test("offers a way on when there is no outline", async ({ page }) => {
    await mockServices(page);
    let isOut = true;
    await page.route(/qlever\.dev|nominatim/, (route) =>
      isOut ? route.abort() : route.fallback(),
    );
    await page.goto("/create");
    await page.getByPlaceholder("City, region or ticket").fill("Zug");
    await page.getByRole("option", { name: /^Zug Switzerland/ }).click();
    const problem = page
      .getByRole("status")
      .filter({ hasText: "Couldn't get the outline of Zug." });
    await expect(problem.getByRole("button", { name: "Draw area" })).toBeVisible({
      timeout: 20_000,
    });
    isOut = false;
    await problem.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByLabel("Name of the map")).toHaveValue("Zug");
  });

  test("takes only the stations in the chosen fare zones, and fits the area to them", async ({
    page,
  }) => {
    await buildZug(page);
    const names = async () =>
      (await savedGame(page)).hidingZones.features.features.map((f) => f.id).sort();
    const all = await names();
    const map = page.getByRole("region", { name: "Your map" });
    await map.getByRole("button", { name: "Ticket or zones: All" }).click();
    const zones = page.getByRole("group", { name: "Zugerpass zones" });
    await zones.getByRole("button", { name: /^610 Stadt Zug/ }).click();
    await expect(map.getByRole("status")).toHaveText("5 stations");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(
      map.getByRole("button", { name: "Ticket or zones: Zugerpass zone 610" }),
    ).toBeFocused();
    // Two of them are on the border to another zone.
    const inZone = ["casino", "chollermuli", "fridbach", "schutzengel", "zug"];
    expect(await names()).toEqual(inZone);

    await map.getByRole("button", { name: "Ticket or zones: Zugerpass zone 610" }).click();
    await page.getByRole("button", { name: "Fit play area to zones" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    const area = map.getByRole("button", { name: /^Play area/ });
    await expect(area).toContainText("Zug · ");
    await expect(area).not.toContainText("38 km²");
    await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
    expect(await names()).toEqual(inZone);

    await page.keyboard.press("Control+z");
    await expect(area).toContainText("38 km²");
    await page.keyboard.press("Control+z");
    expect(await names()).toEqual(all);
  });

  test("leaves out stations where too little leaves on the day of the game", async ({ page }) => {
    await buildZug(page);
    const names = async () =>
      (await savedGame(page)).hidingZones.features.features.map((f) => f.id).sort();
    const all = await names();
    const map = page.getByRole("region", { name: "Your map" });
    await map.getByRole("button", { name: "Departures: Any" }).click();
    const limit = map.getByRole("slider", { name: "Something leaves at least", exact: true });
    await limit.press("ArrowRight");
    await expect(limit).toHaveAttribute("aria-valuetext", "every 2 h");
    await limit.press("ArrowRight");
    await expect(limit).toHaveAttribute("aria-valuetext", "every 60 min");
    const tooFew = map.getByRole("button", { name: /^Too few departures/ });
    await expect(tooFew).toContainText("1");
    // The others leave every 30 min.
    const minutes = map.getByLabel("Something leaves at least, in minutes", { exact: true });
    await minutes.fill("29");
    await expect(tooFew).toContainText("1");
    await map.getByRole("button", { name: "Never longer" }).click();
    await expect(tooFew).not.toContainText("1");
    await minutes.fill("60");
    await expect(tooFew).toContainText("1");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(
      map.getByRole("button", { name: /^Departures: Every 60 min · Sat/ }),
    ).toBeFocused();
    expect(await names()).toEqual(all.filter((id) => id !== "fridbach"));

    // A Saturday for which the trains have no timetable yet.
    await map.getByRole("button", { name: /^Departures/ }).click();
    const late = new Date(Date.now() + 50 * 86_400_000);
    late.setUTCDate(late.getUTCDate() + 6 - late.getUTCDay());
    const day = map.getByLabel("Day of the game");
    await day.fill(late.toISOString().slice(0, 10));
    await expect(map.getByText("Not every timetable for this day is out yet")).toBeVisible();
    await expect(map.getByText(/^SBB: going by Sat/)).toBeVisible();

    // A Sunday and a time, one right after the other, while timetables take long to load.
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    await page.route(/-sun\.json$/, async (route) => {
      await arrived;
      await route.fallback();
    });
    late.setUTCDate(late.getUTCDate() + 1);
    const sunday = late.toISOString().slice(0, 10);
    const from = map.getByLabel("From", { exact: true });
    await day.fill(sunday);
    await from.fill("11:00");
    await from.press("Enter");
    await expect(map.getByLabel("Loading")).toBeVisible();
    await expect(day).toHaveValue(sunday);
    arrive();
    await expect(map.getByLabel("Loading")).toBeHidden();
    await expect(day).toHaveValue(sunday);
    await expect(from).toHaveValue("11:00");
    const { departures } = (await savedGame(page)).hidingZones;
    expect(departures).toMatchObject({ date: sunday, from: "11:00" });

    // Undone while the next day is still being counted: neither comes back.
    let arriveLate = () => {};
    const arrivedLate = new Promise<void>((resolve) => (arriveLate = resolve));
    await page.route(/-week\.json$/, async (route) => {
      await arrivedLate;
      await route.fallback();
    });
    late.setUTCDate(late.getUTCDate() + 1);
    await day.fill(late.toISOString().slice(0, 10));
    await day.press("Enter");
    await expect(map.getByLabel("Loading")).toBeVisible();
    await day.blur();
    await page.keyboard.press("Control+z");
    await expect(from).toHaveValue("10:00");
    arriveLate();
    await expect(map.getByLabel("Loading")).toBeHidden();
    await expect(from).toHaveValue("10:00");
    const undone = (await savedGame(page)).hidingZones.departures;
    expect(undone).toMatchObject({ date: await day.inputValue(), from: "10:00" });

    await map.getByRole("button", { name: "Clear" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    expect(await names()).toEqual(all);
  });

  test("starts a map with a ticket, found by name", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    const search = page.getByPlaceholder("City, region or ticket");
    await search.fill("lake");
    const ticket = page.getByRole("option", { name: /^Lake ticket Switzerland/ });
    await expect(ticket).toContainText("4 stations");
    await expect(ticket).toHaveAttribute("aria-selected", "true");
    await search.press("Enter");
    await expect(page.getByLabel("Name of the map")).toHaveValue("Lake ticket");
    const map = page.getByRole("region", { name: "Your map" });
    await expect(map.getByRole("button", { name: "Ticket or zones: Lake ticket" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
    const names = (await savedGame(page)).hidingZones.features.features.map((f) => f.id).sort();
    expect(names).toEqual(["zug-casino", "zug-fridbach", "zug-oberwil"]);
  });

  test("asks where to play with a ticket for the whole country", async ({ page }) => {
    await mockServices(page);
    await page.goto("/create");
    await page.getByRole("button", { name: "Tickets by country" }).click();
    const swiss = page.getByRole("region", { name: "Switzerland" });
    await expect(swiss.getByRole("button")).toHaveCount(3);
    await page.getByPlaceholder("Search tickets").fill("ga");
    await swiss.getByRole("button", { name: /^GA travelcard/ }).click();
    await expect(page.getByRole("heading", { name: "Where in Switzerland?" })).toBeVisible();
    await expect(page.getByRole("button", { name: "All of Switzerland" })).toBeVisible();
    await page.goBack();
    await page.getByPlaceholder("City, region or ticket").fill("ga");
    await page.getByRole("option", { name: /^GA travelcard/ }).click();
    await page.getByPlaceholder("City or region").fill("Zug");
    await expect(page.getByRole("option", { name: /travelcard/ })).toHaveCount(0);
    await page.getByRole("option", { name: /^Zug Switzerland/ }).click();
    await expect(page.getByLabel("Name of the map")).toHaveValue("Zug");
    const row = page.getByRole("button", { name: "Ticket or zones: GA travelcard" });
    await row.click();
    // It reaches over the whole country.
    await expect(page.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Fit play area to/ })).toBeHidden();
  });

  test("combines a ticket with zones, and fits the area to it", async ({ page }) => {
    await buildZug(page);
    const map = page.getByRole("region", { name: "Your map" });
    await map.getByRole("button", { name: "Ticket or zones: All" }).click();
    const tickets = page.getByRole("group", { name: "Tickets" });
    // Those that fit the map best first.
    await expect(tickets.getByRole("button")).toHaveText([/^Zugerpass/, /^GA/, /^Lake/]);
    await tickets.getByRole("button", { name: /^Lake ticket/ }).click();
    await expect(map.getByRole("status")).toHaveText("3 stations");
    await expect(tickets).toContainText("Not on boats. Some trains or times may not be included.");
    await expect(tickets.getByRole("link", { name: "Rules of Lake ticket" })).toBeVisible();
    await page.getByRole("button", { name: /^613 Zugerberg/ }).click();
    await expect(map.getByRole("status")).toHaveText("5 stations");
    await page.getByRole("button", { name: /^613 Zugerberg/ }).click();
    await page.getByRole("button", { name: "Fit play area to ticket" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(map.getByRole("button", { name: /^Play area/ })).not.toContainText("38 km²");
    await expect(map.getByRole("button", { name: "Ticket or zones: Lake ticket" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Finish" })).toBeEnabled();
    const row = (text: string) => map.getByRole("button", { name: `Ticket or zones: ${text}` });
    await page.keyboard.press("Control+z");
    await expect(map.getByRole("button", { name: /^Play area/ })).toContainText("38 km²");
    await page.keyboard.press("Control+z");
    await expect(row("Lake ticket or Zugerpass zone 613")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Hiding zones 5/ })).toBeVisible();
  });

  test("makes no step of neighbours that aren't there", async ({ page }) => {
    await buildZug(page);
    await page.getByRole("button", { name: /^Play area/ }).click();
    const neighbours = page.getByRole("button", { name: "All neighbors" });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(page.getByRole("checkbox", { name: "Baar" })).toBeVisible();
    await neighbours.click();
    await expect(page.getByRole("checkbox", { name: "Baar" })).toBeChecked();
    await expect(neighbours).toBeEnabled();
    await neighbours.click();
    await expect(page.getByText("There are no other towns next to it.")).toBeVisible();
    await undo.click();
    await expect(undo).toBeDisabled();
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

  test("configures station spacing, exemptions, precedence, custom distances, and hiding radii", async ({
    page,
  }) => {
    await buildZug(page);

    // 1. Discoverability from ZonesSection: Radius "By type" opens Hiding radius expanded.
    await page.locator('[data-opens="radius"]').click();
    await expect(page.getByRole("heading", { name: "Stations" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Hiding radius for Train" })).toBeVisible();

    // Navigating Stations -> Spacing -> Back returns to Stations.
    await page.locator('[data-opens="spacing"]').click();
    await expect(page.getByRole("heading", { name: "Spacing" })).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("heading", { name: "Stations" })).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();

    // Clickable summary card clearly opens Stations too.
    await expect(page.locator('[data-opens="choice"]')).toContainText("Manage");
    await page.locator('[data-opens="choice"]').click();
    await expect(page.getByRole("heading", { name: "Stations" })).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.locator('[data-opens="choice"]')).toBeFocused();

    // 2. Open Spacing directly from ZonesSection.
    const spacingOpener = page.locator('[data-opens="spacing"]');
    await expect(spacingOpener).toContainText("Off");
    await spacingOpener.click();
    await expect(page.getByRole("heading", { name: "Spacing" })).toBeVisible();

    // Set minimum distance to 1 km: Train stays Keep all (6 kept), Cable car drops Schönegg (900 m from Zug Fridbach -> 1 of 2).
    const distanceField = page.getByRole("textbox", {
      name: "Minimum distance between stations, typed",
    });
    await distanceField.fill("1 km");
    await distanceField.press("Enter");
    await expect(page.locator('[data-spacing-mode="rail"]')).toContainText("6 kept");
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("1 of 2");
    await expect(page.getByRole("button", { name: /^Removed by spacing/ })).toContainText("1");
    await expect(page.getByText("7 stations in the game")).toBeVisible();

    // 3. Toggle Train from Keep all -> Space out so trains are spaced too.
    await page.getByRole("button", { name: /^Train: Keep all/ }).click();
    await expect(page.locator('[data-spacing-mode="rail"]')).not.toContainText("6 kept");
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("1 of 2");

    // 4. Reorder precedence: move Cable car above Train so both cable car stops (1.19 km apart) win over nearby trains.
    await page.getByRole("button", { name: "Move Cable car up" }).click();
    const order = await page
      .locator("[data-spacing-mode]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-spacing-mode")));
    expect(order).toEqual(["cable", "rail"]);
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("2 kept");

    // The keyboard moves it as well, and stays on it.
    const handle = page.getByRole("button", { name: /^Drag to reorder Cable car/ });
    await handle.press("ArrowDown");
    await expect(page.locator("[data-spacing-mode]").last()).toContainText("Cable car");
    await expect(handle).toBeFocused();
    // Only one group of removed stations is highlighted at a time.
    const removedCables = page.locator('[data-spacing-mode="cable"]').getByText("1 of 2");
    const allRemoved = page.getByRole("button", { name: /^Removed by spacing/ });
    await removedCables.click();
    await allRemoved.click();
    await expect(allRemoved).toHaveAttribute("aria-pressed", "true");
    await expect(removedCables).toHaveAttribute("aria-pressed", "false");
    // At the top its button is disabled, so the focus goes to the handle.
    await page.getByRole("button", { name: "Move Cable car up" }).press("Enter");
    await expect(page.locator("[data-spacing-mode]").first()).toContainText("Cable car");
    await expect(handle).toBeFocused();

    // 5. Set custom distance per type (1.5 km > 1.19 km between Schönegg & Zugerberg).
    await page.getByText("Custom distance per type").click();
    const cableDistance = page.getByRole("textbox", { name: "Minimum spacing for Cable car" });
    await cableDistance.fill("1.5 km");
    await cableDistance.press("Enter");
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("1.5 km");
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("1 of 2");

    // 6. Reset defaults restores Train > Cable car with Train kept.
    await page.getByRole("button", { name: "Reset defaults" }).click();
    const resetOrder = await page
      .locator("[data-spacing-mode]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-spacing-mode")));
    expect(resetOrder).toEqual(["rail", "cable"]);
    await expect(page.locator('[data-spacing-mode="rail"]')).toContainText("6 kept");

    // Back to ZonesSection shows concise positive-first chip summary.
    await page.getByRole("button", { name: "Back" }).click();
    await expect(spacingOpener).toContainText("1 km · Cable car");

    // 7. Dead-slider callout when only Train is active (all active types set to Keep all).
    await page.getByRole("button", { name: /^Cable car/ }).click();
    await expect(spacingOpener).toContainText("1 km · none");
    await spacingOpener.click();
    await expect(page.getByText(/No effect yet/)).toBeVisible();
    await page.getByRole("button", { name: "Space out all" }).click();
    await expect(page.getByText(/No effect yet/)).toBeHidden();
    await expect(page.locator('[data-spacing-mode="rail"]')).not.toContainText("6 kept");

    // Clear turns spacing off and brings all active trains back.
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.locator('[data-spacing-mode="rail"]')).toContainText("6 kept");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(spacingOpener).toContainText("Off");
  });
});

test.describe("going back", () => {
  for (const [name, device] of Object.entries({ desktop, phone })) {
    test.describe(name, () => {
      test.use(device);

      test("closes what is open, one at a time, and then leaves", async ({ page }) => {
        await page.goto("/privacy");
        await buildZug(page);
        const museums = page.getByRole("button", { name: /^Museum/ }).first();
        const home = page.getByLabel("Name of the map");
        const isAt = async (text: string) => {
          await expect(page.getByText(text).first()).toBeVisible();
          await page.goBack();
          await expect(page.getByText(text).first()).toBeHidden();
          await expect(page).toHaveURL(/map=/);
        };

        await museums.click();
        await page.getByRole("button", { name: "Add on map" }).click();
        await isAt(name === "phone" ? "Move the map under the pin" : "Click to add a place");
        await isAt("In the game");
        await expect(home).toBeVisible();
        await page.goForward();
        await expect(home).toBeVisible();

        // Closed in another way, it leaves no step behind.
        await museums.click();
        await page.getByRole("button", { name: "Back" }).click();
        await page.getByRole("button", { name: "Finish" }).click();
        await isAt("Rules for players");

        await page.goBack();
        await expect(page).toHaveURL(/privacy/);
      });
    });
  }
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

  test("asks before it overwrites what somebody else changed", async ({ page }) => {
    const api = await mockApi(page);
    await buildZug(page);
    const finish = page.getByRole("button", { name: "Finish" });
    const dialog = page.getByRole("dialog");
    const thermometer = page.getByRole("switch", { name: "Thermometer" });
    await finish.click();
    await dialog.getByRole("button", { name: "Add to Searchlight" }).click();
    await expect(dialog.getByText("Zug is on Searchlight")).toBeVisible();
    await page.keyboard.press("Escape");
    // Uploaded files have no revision number.
    delete api.game!.revision;

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "New map" }).click();
    await page.getByRole("button", { name: "Edit a game" }).click();
    await page.getByRole("button", { name: /^Zug Club/ }).click();
    await expect(thermometer).toBeChecked();
    api.game = { ...api.game, thermometer: false };
    api.revision++;

    await page.getByRole("switch", { name: "Station name length" }).click();
    await finish.click();
    await dialog.getByRole("button", { name: "Update Zug" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Zug was updated since you opened it");
    expect(api.imports).toHaveLength(1);

    // Goes on from their version, without being asked again.
    await dialog.getByRole("button", { name: "Open the latest" }).click();
    await expect(dialog).toBeHidden();
    await expect(thermometer).not.toBeChecked();
    await page.getByRole("switch", { name: "Station name length" }).click();
    await finish.click();
    await dialog.getByRole("button", { name: "Update Zug" }).click();
    await expect(dialog.getByText("Zug is on Searchlight")).toBeVisible();
    expect(api.game).toMatchObject({ thermometer: false });
    expect(api.imports).toHaveLength(2);
  });

  test("asks as well when the game was opened from the list of games", async ({ page }) => {
    const api = await mockApi(page);
    await buildZug(page);
    const finish = page.getByRole("button", { name: "Finish" });
    const dialog = page.getByRole("dialog");
    await finish.click();
    await dialog.getByRole("button", { name: "Add to Searchlight" }).click();
    await expect(dialog.getByText("Zug is on Searchlight")).toBeVisible();

    await page.goto("/games");
    await page.getByRole("button", { name: "Edit in Creator" }).click();
    await expect(page.getByLabel("Name of the map")).toHaveValue("Zug");
    api.revision++;
    await page.getByRole("switch", { name: "Station name length" }).click();
    await finish.click();
    await dialog.getByRole("button", { name: "Update Zug" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Zug was updated since you opened it");
    expect(api.imports).toHaveLength(1);
  });

  test("an upload goes on without its dialog, and is that of its own map", async ({ page }) => {
    const api = await mockApi(page);
    let arrive = () => {};
    api.until = new Promise((resolve) => (arrive = resolve));
    await buildZug(page);
    const finish = page.getByRole("button", { name: "Finish" });
    const dialog = page.getByRole("dialog");
    const add = dialog.getByRole("button", { name: "Add to Searchlight" });
    await finish.click();
    await add.click();
    await page.keyboard.press("Escape");
    await finish.click();
    await expect(add).toBeDisabled();
    await page.keyboard.press("Escape");

    // Another map, open when the first one arrives.
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "New map" }).click();
    await page.getByPlaceholder("City, region or ticket").fill("Zug");
    await page.getByRole("option", { name: /^Zug Switzerland/ }).click();
    await expect(finish).toBeEnabled();
    await page.getByLabel("Name of the map").fill("Other");
    await page.keyboard.press("Enter");
    arrive();
    await expect.poll(() => api.imports).toHaveLength(1);
    await finish.click();
    await expect(add).toBeEnabled();
    await expect(dialog.getByText("Zug is on Searchlight")).toBeHidden();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "New map" }).click();
    const recent = page.getByRole("region", { name: "Recent maps" });
    await recent.getByRole("button", { name: "1 more" }).click();
    await recent.getByRole("button", { name: /^Zug/ }).click();
    await finish.click();
    await expect(dialog.getByText("Zug is on Searchlight")).toBeVisible();
  });
});

test.describe("phone", () => {
  test.use(phone);

  test("places a station", async ({ page }) => {
    await buildZug(page);
    await expect(page.getByRole("button", { name: "Zones 8" })).toBeVisible();
    await page.getByLabel("Add", { exact: true }).tap();
    await page.getByRole("menuitem", { name: "Station" }).tap();
    const search = await page.getByPlaceholder("Address or place").locator("..").boundingBox();
    expect(search!.x + search!.width).toBeLessThan(page.viewportSize()!.width);
    await page.getByRole("button", { name: "Place here" }).tap();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Guthirt");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Zones 9" })).toBeVisible();
  });

  test("chooses fare zones", async ({ page }) => {
    await buildZug(page);
    await page.getByRole("button", { name: /^Zones/ }).click();
    await page.getByRole("button", { name: "Ticket or zones: All" }).click();
    await page.getByRole("button", { name: /^613 Zugerberg/ }).click();
    await expect(page.getByRole("button", { name: /^613 Zugerberg/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("button", { name: "Fit play area to zones" })).toBeHidden();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("button", { name: "Ticket or zones: All" })).toBeVisible();
  });

  test("configures spacing priority and exemptions without horizontal overflow", async ({
    page,
  }) => {
    await buildZug(page);
    await page.getByRole("button", { name: /^Zones/ }).click();
    await page.locator('[data-opens="spacing"]').click();
    await expect(page.getByRole("heading", { name: "Spacing" })).toBeVisible();

    const distanceField = page.getByRole("textbox", {
      name: "Minimum distance between stations, typed",
    });
    await distanceField.fill("1 km");
    await distanceField.press("Enter");

    // Priority rows fit inside the phone viewport without overflowing horizontally.
    const width = page.viewportSize()!.width;
    for (const mode of ["rail", "cable"]) {
      const box = (await page.locator(`[data-spacing-mode="${mode}"]`).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }

    await page.getByRole("button", { name: /^Train: Keep all/ }).click();
    await page.getByRole("button", { name: "Move Cable car up" }).click();
    await expect(page.locator('[data-spacing-mode="cable"]')).toContainText("2 kept");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.locator('[data-opens="spacing"]')).toContainText("1 km · all");
  });

  test("keeps the map where it was when placing is cancelled", async ({ page }) => {
    await buildZug(page);
    const pane = page.locator(".leaflet-map-pane");
    const position = () => pane.evaluate((el) => getComputedStyle(el).transform);
    const before = await position();
    await page.getByLabel("Add", { exact: true }).tap();
    await page.getByRole("menuitem", { name: "Station" }).tap();
    await expect.poll(position).not.toBe(before);
    await page.getByRole("button", { name: "Cancel" }).tap();
    await expect.poll(position).toBe(before);
  });

  test("shows the panel again when a new pin is undone", async ({ page }) => {
    await buildZug(page);
    await page.getByLabel("Add", { exact: true }).tap();
    await page.getByRole("menuitem", { name: "Station" }).tap();
    await page.getByRole("button", { name: "Place here" }).tap();
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).tap();
    await expect(page.getByRole("button", { name: "Zones 8" })).toBeInViewport();
    await page.getByRole("button", { name: "Finish" }).tap();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("scrolls over a slider without changing it", async ({ page }) => {
    await buildZug(page);
    await page.getByRole("button", { name: "Zones 8" }).tap();
    const slider = page.getByRole("slider", { name: "Hiding radius" });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const before = await slider.getAttribute("aria-valuetext");
    const track = async (): Promise<[number, number, number]> => {
      const box = (await slider.locator("../..").boundingBox())!;
      return [box.x, box.y + box.height / 2, box.width];
    };

    // With the rows above it, it is below the edge of the screen.
    await slider.evaluate((el) =>
      el.parentElement!.parentElement!.scrollIntoView({ block: "end" }),
    );
    const [x, y, width] = await track();
    await swipe(page, [
      [x + width * 0.8, y],
      [x + width * 0.8 + 10, y - 150],
    ]);
    expect((await track())[1]).toBeLessThan(y - 50);
    await expect(slider).toHaveAttribute("aria-valuetext", before!);
    await expect(undo).toBeDisabled();

    const now = (await track())[1];
    await swipe(page, [
      [x + width * 0.3, now],
      [x + width * 0.9, now + 10],
      [x + width - 1, now + 60],
    ]);
    await expect(slider).toHaveAttribute(
      "aria-valuenow",
      (await slider.getAttribute("aria-valuemax"))!,
    );
    await undo.tap();
    await expect(slider).toHaveAttribute("aria-valuetext", before!);
    await expect(undo).toBeDisabled();

    await page.touchscreen.tap(x + 1, now);
    await expect(slider).toHaveAttribute("aria-valuenow", "0");
    await undo.tap();
    await expect(slider).toHaveAttribute("aria-valuetext", before!);
  });

  test("moves a pin with a finger on it, and the map beside it", async ({ page }) => {
    await buildZug(page);
    await selectCasino(page);
    const canvas = page.locator(".leaflet-container");
    const pin = (): Promise<Point> =>
      canvas.evaluate((el) => {
        const card = document.querySelector('[role="group"][aria-label="Casino"]')!;
        return [el.clientWidth / 2, (72 + card.getBoundingClientRect().top) / 2];
      });
    const by = ([x, y]: Point, dx: number, dy: number): Point => [x + dx, y + dy];
    const at = await pin();
    const undo = page.getByRole("button", { name: "Undo", exact: true }).first();
    const moved = page.getByText("Casino moved");

    await swipe(page, [at, by(at, 60, 60)]);
    await expect(moved).toBeVisible();
    await undo.tap();
    await expect(undo).toBeDisabled();
    await expect(moved).toBeHidden();

    await swipe(page, [by(at, 18, 0), by(at, 78, 60)], 600);
    await expect(moved).toBeVisible();
    await undo.tap();
    await expect(undo).toBeDisabled();
    await expect(moved).toBeHidden();

    const pane = page.locator(".leaflet-map-pane");
    const position = () => pane.evaluate((el) => getComputedStyle(el).transform);
    const before = await position();
    await swipe(page, [by(at, 10, 0), by(at, 70, 60)]);
    expect(await position()).not.toBe(before);
    await expect(undo).toBeDisabled();

    // Two fingers zoom, wherever the second one lands.
    await swipe(page, [by(at, 70, 60), by(at, 10, 0)]);
    const cdp = await page.context().newCDPSession(page);
    const first = { x: at[0] - 100, y: at[1], id: 0 };
    const second = { x: at[0], y: at[1], id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [first, second],
    });
    for (let i = 1; i <= 8; i++) {
      const touchPoints = [first, { ...second, x: second.x + i * 8 }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(moved).toBeHidden();
    await expect(undo).toBeDisabled();
  });

  test("moves circled stations by holding one of them", async ({ page }) => {
    await buildZug(page);
    await selectCasino(page);
    const card = (await page.getByRole("group", { name: "Casino" }).boundingBox())!;
    const [x, y] = [page.viewportSize()!.width / 2, (72 + card.y) / 2];
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Zones 8" }).tap();
    await page.getByRole("button", { name: "Select multiple" }).tap();
    const circle = (from: Point): Point[] => [
      from,
      [x + 60, y - 40],
      [x + 60, y + 130],
      [x - 60, y + 130],
      [x - 60, y - 40],
    ];
    await swipe(page, circle([x - 60, y - 30]));
    const selected = page.getByText("2 stations", { exact: true });
    await expect(selected).toBeVisible();
    await expect(page.getByText("Hold one to move")).toBeVisible();
    const undo = page.getByRole("button", { name: "Undo", exact: true }).first();
    await swipe(page, circle([x, y]));
    await expect(undo).toBeDisabled();
    // Picked up and put down again it is still selected.
    await swipe(page, [[x, y]], 600);
    await page.waitForTimeout(400);
    await expect(selected).toBeVisible();

    await swipe(
      page,
      [
        [x + 12, y],
        [x + 60, y - 40],
      ],
      600,
    );
    await expect(page.getByText("2 stations moved")).toBeVisible();
    await expect(selected).toBeVisible();
  });
});
