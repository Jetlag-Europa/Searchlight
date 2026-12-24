import { randomUUID } from "node:crypto";

import type { APIRequestContext, Page } from "@playwright/test";

import { API_BASE, expect, test, testLogin } from "./fixtures";
import {
  createSession,
  desktop,
  join,
  openBoard,
  OTHER_USER_ID,
  phone,
  useThrowawaySessions,
} from "./sessions";

/**
 * Boards with many questions, and players who missed many changes: the list
 * fills in a few cards at a time, and a catch-up passes over the lists that
 * later ones replace. Either way everyone must end up with the whole board.
 */

useThrowawaySessions();

const keyOf = (i: number) => (i + 1) / 64;

const radar = (i: number, radius: number) => ({
  id: "radius",
  key: keyOf(i),
  data: {
    lat: 50.88 + i / 1000,
    lng: 5.9 + i / 1000,
    radius,
    unit: "kilometers",
    within: true,
    drag: true,
    enabled: true,
    collapsed: false,
    color: "gold",
  },
});

async function saveQuestions(
  request: APIRequestContext,
  sessionId: string,
  questions: ReturnType<typeof radar>[],
): Promise<void> {
  const res = await request.put(`${API_BASE}/sessions/${sessionId}/questions`, {
    data: {
      replacementId: randomUUID(),
      questions: questions.map((payloadJson, ordinal) => ({
        clientUuid: randomUUID(),
        ordinal,
        payloadJson,
      })),
    },
  });
  expect(res.ok(), `saving questions: ${res.status()}`).toBeTruthy();
}

const cardKeys = (page: Page) =>
  page
    .locator("[data-question-key]")
    .evaluateAll((cards) => cards.map((c) => Number((c as HTMLElement).dataset.questionKey)));

const radii = (page: Page) =>
  page
    .locator("[data-question-key]")
    .getByRole("spinbutton")
    .evaluateAll((inputs) => inputs.map((input) => Number((input as HTMLInputElement).value)));

test.describe("on a computer", () => {
  test.use(desktop);

  test("a player who missed many changes ends up with the final board", async ({
    page,
    request,
    browser,
  }) => {
    const session = await createSession(request, "Catch-up");
    await saveQuestions(request, session.id, [radar(0, 1), radar(1, 1)]);
    const context = await browser.newContext();
    try {
      const teammate = await context.newPage();
      await testLogin(teammate, OTHER_USER_ID);
      await join(request, teammate, session.id);
      // No live updates get through. (setOffline leaves an open stream open.)
      const stream = `${API_BASE}/sessions/${session.id}/stream`;
      await teammate.route(stream, (route) => route.abort());
      await openBoard(teammate, session);
      await expect.poll(() => radii(teammate)).toEqual([1, 1]);

      // More than one page of missed changes, with questions added and removed.
      for (let i = 1; i <= 60; i++) {
        const count = 1 + (i % 4);
        await saveQuestions(
          request,
          session.id,
          Array.from({ length: count }, (_, q) => radar(q, i + q)),
        );
      }
      const final = [radar(2, 7), radar(0, 5), radar(5, 9)];
      await saveQuestions(request, session.id, final);
      expect(await radii(teammate), "cut off meanwhile").toEqual([1, 1]);
      await teammate.unroute(stream);

      await expect
        .poll(() => cardKeys(teammate), { timeout: 30_000 })
        .toEqual([2, 0, 5].map(keyOf));
      await expect.poll(() => radii(teammate)).toEqual([7, 5, 9]);

      // And it still follows, and can still change, the live board.
      await saveQuestions(request, session.id, final.slice(0, 2));
      await expect.poll(() => radii(teammate)).toEqual([7, 5]);
      const input = teammate.locator("[data-question-key]").first().getByRole("spinbutton");
      await input.fill("8");
      await input.press("Tab");
      await testLogin(page);
      await openBoard(page, session);
      await expect.poll(() => radii(page), { timeout: 30_000 }).toEqual([8, 5]);
    } finally {
      await context.close();
    }
  });
});

test.describe("on a phone", () => {
  test.use(phone);

  test("a long question list shows every card, in order", async ({ page, request }) => {
    const session = await createSession(request, "Long list");
    const questions = Array.from({ length: 30 }, (_, i) => radar(i, i + 1));
    await saveQuestions(request, session.id, questions);
    await testLogin(page);
    await openBoard(page, session);
    await page.locator("[data-sidebar=trigger]").first().tap();
    await expect
      .poll(() => cardKeys(page), { timeout: 30_000 })
      .toEqual(questions.map((question) => question.key));

    // An edit shows on its own card, and leaves the others alone.
    const input = page.locator("[data-question-key]").nth(29).getByRole("spinbutton");
    await input.fill("77");
    await input.press("Tab");
    await expect
      .poll(() => radii(page))
      .toEqual([...Array.from({ length: 29 }, (_, i) => i + 1), 77]);
  });
});
