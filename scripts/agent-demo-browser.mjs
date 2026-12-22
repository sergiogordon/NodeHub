import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const width of [375, 768, 1280, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const agentCalls = [];
    page.on("request", request => {
      if (/^\/(eve\/|api\/agent\/)/.test(new URL(request.url()).pathname)) agentCalls.push(request.method());
    });
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto("http://localhost:3100/");
    const start = button("Explore the demo").first();
    await start.click({ timeout: 15000 });
    await button("Open the agent").click({ timeout: 15000 });
    const panel = page.getByRole("dialog", { name: "NodeHub agent" });
    await button("How many licenses are active?").click();
    await panel.getByText(/of your .* licenses are active/).waitFor();
    await button("Try another question").click();
    await button("What did I earn in the last 7 days?").click();
    await panel.getByText(/Your rewards totaled/).waitFor();
    for (const decision of ["Decline", "Simulate approval"]) {
      await button("Try another question").click();
      await button("Draft a reply to a license holder").click();
      if (process.env.DEMO_SCREENSHOTS) await page.screenshot({ path: `${process.env.DEMO_SCREENSHOTS}/demo-${width}.png` });
      await button(decision).click();
      await panel.getByText(/No message was sent/).waitFor();
    }
    assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth));
    await page.keyboard.press("Escape");
    await button("Open the agent").waitFor();
    await button("Exit demo session").click();
    await page.locator(".agent-dock").waitFor({ state: "detached" });
    assert.deepEqual(agentCalls, []);
    await page.close();
    console.log(`Passed at ${width}px`);
  }
} finally {
  await browser.close();
}
