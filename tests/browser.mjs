import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { Wallet } from "ethers";
import axe from "axe-core";
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "clainova-e2e-"));
const origin = "http://127.0.0.1:4283",
  record = process.env.RECORD_DEMO === "1";
const server = spawn(process.execPath, ["server/start.mjs"], {
  env: { ...process.env, PORT: "4283", MODE: "rehearsal", DATA_DIR: folder },
  stdio: ["ignore", "pipe", "inherit"],
  windowsHide: true,
});
let browser;
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("Test service failed to start.");
    }),
  ]);
  const installed =
    process.env.BROWSER_PATH ||
    [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(fs.existsSync);
  browser = await chromium.launch({
    executablePath: installed,
    headless: true,
  });
  const context = await browser.newContext({
    // The recording is 16:9 throughout so the video has no bars.
    viewport: { width: 1440, height: record ? 810 : 900 },
    // The regression suite runs without motion; the recorded demo shows it.
    reducedMotion: record ? "no-preference" : "reduce",
    ...(record
      ? { recordVideo: { dir: folder, size: { width: 1440, height: 810 } } }
      : {}),
  });
  if (record) {
    await context.request.get(origin + "/api/config");
    const fixture = await context.request.post(origin + "/api/payments", {
      headers: { Origin: origin },
      data: {
        phone: "+2348012345678",
        amount: "4",
        seconds: 60,
        note: "Expiry rehearsal",
        requestKey: randomUUID(),
      },
    });
    assert.equal(fixture.status(), 200);
    const { expiry } = await fixture.json();
    console.log(
      "Preparing the recording with a genuine one-minute rehearsal expiry.",
    );
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, expiry * 1000 - Date.now()) + 100),
    );
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  async function accessibility(target) {
    await target.evaluate(axe.source);
    const violations = await target.evaluate(async () =>
      (
        await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
        })
      ).violations.map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.target),
      })),
    );
    assert.deepEqual(violations, []);
  }
  const hold = async () => {
    if (record) await page.waitForTimeout(1500);
  };
  async function issue(note, quick = false) {
    await page.goto(origin);
    await page.getByLabel("Recipient phone number").fill("801 234 5678");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Amount", { exact: true }).fill("20");
    await page.getByText("Payment details", { exact: false }).first().click();
    await page.getByLabel("Payment note").fill(note);
    if (quick) await page.getByLabel("Collection period").selectOption("60");
    await hold();
    await page.getByRole("button", { name: "Review payment" }).click();
    await hold();
    await page.getByRole("button", { name: "Issue payment" }).click();
    await page.getByRole("heading", { name: "Payment issued." }).waitFor();
    await hold();
    return page
      .getByRole("link", { name: "Open recipient inbox" })
      .getAttribute("href");
  }
  await page.goto(origin);
  await page.getByLabel("Recipient phone number").waitFor();
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: record ? 810 : 900 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "overflow at " + width,
    );
    await page.getByRole("button", { name: "Continue" }).focus();
    assert.equal(
      await page.evaluate(() => document.activeElement.tagName),
      "BUTTON",
    );
  }
  await accessibility(page);
  if (!record) {
    const phone = page.getByLabel("Recipient phone number");
    const amount = page.getByLabel("Amount", { exact: true });
    const next = page.getByRole("button", { name: "Continue" });
    assert.equal(await amount.isVisible(), false);
    await next.click();
    await page.getByText("Enter the recipient’s mobile number.").waitFor();
    await phone.fill("123");
    await phone.press("Enter");
    await page.getByText("Check this is a mobile number for the selected country.").waitFor();
    // A number typed with its own country code picks that country.
    await phone.fill("+44 7400 123456");
    await phone.press("Enter");
    assert.ok(await amount.evaluate((input) => input === document.activeElement));
    assert.equal(await page.locator("#dial").inputValue(), "GB");
    await page.getByRole("button", { name: "Edit number" }).click();
    await page.locator("#dial").selectOption("NG");
    await phone.fill("+234 801 234 5678");
    await phone.press("Enter");
    assert.ok(await amount.evaluate((input) => input === document.activeElement));
    await amount.fill("12.50");
    await page.locator(".payment-options summary").click();
    await page.getByLabel("Collection period").selectOption("86400");
    await page.getByLabel("Payment note").fill("Travel allowance");
    await page.getByRole("button", { name: "Edit number" }).click();
    assert.ok(await phone.evaluate((input) => input === document.activeElement));
    await phone.fill("0801 234 5679");
    await phone.press("Enter");
    assert.equal(await amount.inputValue(), "12.50");
    assert.equal(await page.getByLabel("Payment note").inputValue(), "Travel allowance");
    assert.equal(await page.locator("#slipExpiry").textContent(), "Within 24 hours");
    await page.getByRole("button", { name: "Review payment" }).click();
    await page.getByRole("dialog").getByText("+2348012345679").waitFor();
    await page.keyboard.press("Escape");
    await page.goto(origin);
  }
  await page.locator("#phone").focus();
  await page.locator("#phone").blur();
  // A 16:9 image of the actual working counter.
  if (record) {
    fs.mkdirSync(".data", { recursive: true });
    await page.setViewportSize({ width: 1440, height: 810 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1400); // let the envelope settle after its entrance
    await page.screenshot({ path: ".data/record-cover.png" });
  }
  const link = await issue("Workshop speaker fee");
  await page.goto(origin + link);
  if (!record) {
    await page.getByRole("button", { name: "Get verification code" }).waitFor();
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await nav.getByRole("link", { name: "Payment counter" }).isVisible());
      assert.ok(await nav.getByRole("link", { name: "Ledger" }).isVisible());
    }
    await nav.getByRole("link", { name: "Ledger" }).click();
    await page.getByRole("heading", { name: "Payment ledger." }).waitFor();
    await page.goBack();
  }
  await page.getByRole("button", { name: "Get verification code" }).click();
  const code = await page.locator("#demoPin").textContent();
  if (!record) {
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      const pin = page.getByLabel("Verification code", { exact: true });
      await pin.waitFor();
      assert.ok(await pin.evaluate((input) => input === document.activeElement));
      assert.ok(await page.getByRole("button", { name: /^Resend in / }).isDisabled());
      assert.equal(await page.locator("#demoPin").count(), 0);
      await page.keyboard.press("Tab");
      assert.ok(await page.getByRole("button", { name: "Verify code", exact: true })
        .evaluate((button) => button === document.activeElement));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  }
  await page
    .getByLabel("Verification code", { exact: true })
    .fill(code === "111111" ? "222222" : "111111");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByText("That code is incorrect.").first().waitFor();
  await page.getByLabel("Verification code", { exact: true }).fill(code);
  await hold();
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  // The grant must have arrived before a reload can be expected to keep it.
  await page.getByText(/^Number verified/).waitFor();
  await page.reload();
  await page.getByLabel("Create a password").waitFor();
  const password = randomBytes(16).toString("hex");
  await page.getByLabel("Create a password").fill(password);
  // A typo in the second box is caught before any wallet is made.
  await page.getByLabel("Type it again").fill(password + "x");
  await page.getByRole("button", { name: "Create my wallet" }).click();
  await page.getByText("The two passwords don't match.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Save encrypted backup" }).count(), 0);
  await page.getByLabel("Show password").check();
  assert.equal(await page.getByLabel("Type it again").getAttribute("type"), "text");
  await page.getByLabel("Type it again").fill(password);
  await page.getByRole("button", { name: "Create my wallet" }).click();
  await page.getByRole("button", { name: "Save encrypted backup" }).waitFor();
  const backup = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save encrypted backup" }).click();
  const downloaded = await backup;
  assert.match(downloaded.suggestedFilename(), /wallet\.json$/);
  const backupPath = path.join(folder, "recipient-backup.json");
  await downloaded.saveAs(backupPath);
  await hold();
  await page.getByRole("button", { name: "Collect 20 test fUSD" }).click();
  await hold();
  await page.getByRole("button", { name: "Approve and collect" }).click();
  await page.getByRole("heading", { name: "Payment collected." }).waitFor();
  await hold();
  const destination = Wallet.createRandom().address;
  await page.getByLabel("Destination wallet").fill(destination);
  // More than the wallet holds is refused before anything is signed.
  await page.getByLabel("Amount in test fUSD").fill("20.5");
  await page.getByRole("button", { name: "Review transfer" }).click();
  await page.getByText("Enter an amount up to 20 test fUSD.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Send transfer", exact: true }).count(), 0);
  await page.getByLabel("Amount in test fUSD").fill("1");
  await page.getByRole("button", { name: "Review transfer" }).click();
  await hold();
  await page
    .getByRole("button", { name: "Send transfer", exact: true })
    .click();
  await page.getByText("Available · 19 test fUSD").waitFor();
  await hold();
  await page.goto(origin + "/ledger");
  await page.getByRole("heading", { name: "Payment ledger." }).waitFor();
  if (!record) {
    // The accounting export: every receipt, never a full phone number.
    const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
    const text = fs.readFileSync(await csv.path(), "utf8");
    assert.ok(text.startsWith('"Reference","Note","Recipient","Amount (test fUSD)","State"'));
    assert.ok(text.includes('"Collected"') && text.includes('"Workshop speaker fee"'));
    // A whole number (+234 and ten digits), not digits that happen to sit inside a hash.
    assert.ok(!/(?<![0-9A-Za-z])\+?234\d{10}(?![0-9A-Za-z])/.test(text), "no phone numbers in the export");
    const codeLink = await issue("Verification expiry");
    await page.goto(origin + codeLink);
    await page.getByRole("button", { name: "Get verification code" }).click();
    await page.locator("#demoPin").waitFor();
    const codes = new DatabaseSync(path.join(folder, "rehearsal", "payments.sqlite"));
    const now = Math.floor(Date.now() / 1000);
    codes.prepare("UPDATE invites SET data=json_set(data,'$.nextCode',?,'$.pinUntil',?) WHERE id=?")
      .run(now + 2, now + 4, "0x" + codeLink.split("/").pop().split(".")[0]);
    codes.close();
    await page.reload();
    await page.locator("#pin").waitFor();
    const resend = page.getByRole("button", { name: "Request another code" });
    await resend.waitFor();
    assert.ok(await resend.isEnabled());
    await page.getByText("Your code expired.", { exact: false }).waitFor();
    assert.equal(await page.locator("#pin").count(), 0);
    assert.ok(await resend.evaluate((button) => button === document.activeElement));
    await resend.click();
    await page.locator("#demoPin").waitFor();
    assert.ok(await page.locator("#pin").isEditable());
    const refundLink = await issue("Expiry rehearsal", true);
    // Move only the isolated rehearsal fixture to the expiry boundary.
    const db = new DatabaseSync(
      path.join(folder, "rehearsal", "payments.sqlite"),
    );
    db.prepare(
      "UPDATE invites SET data=json_set(data,'$.expiry',?) WHERE id=?",
    ).run(
      Math.floor(Date.now() / 1000) - 1,
      "0x" + refundLink.split("/").pop().split(".")[0],
    );
    db.close();
  }
  await page.goto(origin + "/ledger");
  await page
    .getByRole("article")
    .filter({ hasText: "Expiry rehearsal" })
    .getByRole("button")
    .click();
  await page.getByRole("button", { name: "Refund sender" }).click();
  await page.getByText("Refunded", { exact: true }).waitFor();
  await hold();
  const second = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const mobile = await second.newPage();
  await mobile.goto(origin + "/ledger");
  await mobile.getByText("No payments yet.", { exact: false }).waitFor();
  await mobile.goto(origin + link);
  await mobile.getByRole("heading", { name: "Payment collected." }).waitFor();
  assert.ok(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await accessibility(mobile);
  await mobile.getByText("More wallet options").click();
  await mobile.locator("#restore").setInputFiles(backupPath);
  // Restoring uses the backup's own password, so there is no second box.
  assert.equal(await mobile.getByLabel("Type it again").isVisible(), false);
  await mobile.getByLabel("Backup password").fill(password);
  await mobile.getByRole("button", { name: "Restore wallet" }).click();
  await mobile.getByText("Available · 19 test fUSD").waitFor();
  await second.close();
  assert.deepEqual(errors, []);
  const video = page.video();
  await context.close();
  if (record) {
    const src = await video.path();
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        src,
        "-vf",
        "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
        "-c:v",
        "libx264",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        ".data/rehearsal.mp4",
      ],
      { windowsHide: true },
    );
  }
  console.log(
    "Browser passed: responsive layout, keyboard focus, review, verification, wallet backup, collection, follow-on payment, refund, isolated sessions and no unhandled browser errors.",
  );
} finally {
  await browser?.close();
  server.kill();
  if (server.exitCode === null && server.signalCode === null)
    await once(server, "exit");
  if (
    path.dirname(folder) === os.tmpdir() &&
    path.basename(folder).startsWith("clainova-e2e-")
  )
    fs.rmSync(folder, { recursive: true, force: true });
}
