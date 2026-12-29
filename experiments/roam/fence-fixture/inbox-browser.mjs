// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { startChoice } from "./inbox.mjs";
import { Browser, DESKTOP, owner } from "@earendil-works/pi-roam/v1/testing";
import {
  BACKGROUND_CONTEXT as c,
  SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
export async function choose(
  host,
  request,
  attempt,
  affirmative = startChoice,
  expected = [],
) {
  const source = {
    roam: host.server,
    admin: await owner(host.server, c),
    port: host.server.port,
    session: host.session,
  };
  const page = await Browser.start();
  try {
    await page.size(DESKTOP);
    const origin = `http://127.0.0.1:${source.port}`;
    const issued = await source.roam.host.root(
      async (ctx) =>
        (await ctx.get(SignIns, {})).issue(
          {
            person: source.admin.person,
            name: source.admin.name,
            subject: source.admin.person,
            provider: "test",
            label: "M7 disposable Inbox",
            kind: "browser",
          },
          ctx,
        ),
      c,
    );
    await page.open(`${origin}/_pi-roam/signed-in`);
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
    );
    await page.open(`${origin}/at/w/${source.session}?app=pi.coding.app`);

    await page.click("[data-coding-inbox-entry]");
    await page.click(`[data-coding-inbox-row="${request}"]`);
    await page.wait(
      `document.querySelector('[data-coding-inbox-detail="${request}"]')?.textContent.includes('${attempt}')`,
    );
    const detail = `[data-coding-inbox-detail="${request}"]`;
    if (expected.length) {
      const shown = await page.evaluate(
        `document.querySelector('${detail}').innerText`,
      );
      for (const field of expected)
        assert.ok(shown.includes(field), `Inbox must show ${field}`);
    }
    if (typeof affirmative === "boolean") {
      const answer = affirmative ? "Yes" : "No";
      assert.equal(
        await page.evaluate(
          `(()=>{const buttons=Array.from(document.querySelectorAll('${detail} button')).filter(n=>n.textContent.trim()==='${answer}'&&!n.disabled);if(buttons.length===1)buttons[0].click();return buttons.length})()`,
        ),
        1,
        "exact stock boolean choice",
      );
    } else {
      const radio = await page.evaluate(
        `(()=>{const radios=Array.from(document.querySelector('${detail}').querySelectorAll('input[type=radio]'));return radios.map(n=>[n.value, ...Array.from(n.labels,l=>l.textContent.trim())]);})()`,
      );
      assert.equal(radio.length, 2);
      const choice = radio.findIndex((values) => values.includes(affirmative));
      assert.notEqual(choice, -1, JSON.stringify(radio));
      await page.evaluate(
        `document.querySelector('${detail}').querySelectorAll('input[type=radio]')[${choice}].click()`,
      );
      await page.click(`${detail} button[type=submit]`);
    }
    await page.wait(
      `!document.querySelector('[data-coding-inbox-row="${request}"]')`,
    );
  } finally {
    await page.close();
  }
}
