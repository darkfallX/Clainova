import { lazyWallet } from "./lazy-wallet.js";
import { pickLanguage, translatePage, languageMenu } from "./i18n.js";
import {
  el,
  esc,
  money,
  date,
  title,
  state,
  receipt,
  main,
  status,
  modal,
  close,
  on,
  click,
  api,
  short,
  statusClass,
  checkIcon,
  symbol,
} from "./view.js";
import { vestedNow } from "./vesting.js";
import { seal, stamp, countUp, tick, tilt, stagger } from "./motion.js";
// Below this balance (0.2 test QOR) a recipient is sent a gas top-up.
const ENOUGH_GAS = 200000000000000000n;
let cfg, local, wallet;
const demoSend = location.pathname === "/try/send";
const currentPath = location.pathname,
  link = currentPath.startsWith("/c/") ? currentPath.slice(3) : "";
// ClainovaClaimsV4: the link secret rides in the #fragment, which the browser
// never sends to the server. Keep it for this tab, then clear it from the address bar.
const secretKey = "clainova.secret." + link;
if (link && /^#k=[0-9a-f]{64}$/.test(location.hash)) {
  try {
    sessionStorage.setItem(secretKey, "0x" + location.hash.slice(3));
  } catch {}
  history.replaceState(null, "", location.pathname + location.search);
}
function linkSecret() {
  try {
    return sessionStorage.getItem(secretKey);
  } catch {
    return null;
  }
}
const invite = (action, body) =>
  api("/api/invite/" + link + (action ? "/" + action : ""), body);
const action = (id, text, primary = false) =>
  '<button type="button" id="' +
  id +
  '" class="' +
  (primary ? "primary" : "secondary") +
  '">' +
  text +
  "</button>";
const layout = (left, right) =>
  '<div class="layout"><section class="formside">' +
  left +
  "</section>" +
  right +
  "</div>";
const convertChoice = () =>
  !local && wallet.current && !wallet.external
    ? '<p class="notice"><label><input id="convert" type="checkbox"> Convert faucet fUSD to cover a shortfall (0.075 test QOR fee).</label></p>'
    : "";
const summary = (rows) =>
  '<dl class="summary">' +
  rows
    .map(
      ([k, v]) => "<div><dt>" + esc(k) + "</dt><dd>" + esc(v) + "</dd></div>",
    )
    .join("") +
  "</dl>";
function walletBox() {
  if (wallet.current)
    return (
      '<div class="wallet"><h3>Your ' +
      (local ? "rehearsal" : "testnet") +
      ' wallet</h3><p class="code wallet-address">' +
      esc(wallet.current.address) +
      '</p><div class="actions">' +
      (!wallet.external ? action("backup", "Save encrypted backup") : "") +
      "</div></div>"
    );
  return (
    '<div class="wallet"><h3>' +
    (demoSend
      ? wallet.saved ? "Unlock the sender wallet" : "Set up a sender wallet"
      : wallet.saved ? "Unlock your wallet" : "Set up your wallet") +
    '</h3><p class="helper" id="pwHelp">' +
    (wallet.saved
      ? "Enter the password you chose for this wallet on this device."
      : "We create your wallet for you, with a new post-quantum key. This password locks it on this device and on its backup file. Nobody can reset it, so keep it somewhere safe.") +
    '</p><form id="walletForm" novalidate><div class="field"><label for="password" id="pwLabel">' +
    (wallet.saved ? "Wallet password" : "Create a password") +
    '</label><input type="password" id="password" minlength="10" required aria-describedby="pwHelp pwError" autocomplete="' +
    (wallet.saved ? "current" : "new") +
    '-password"></div>' +
    (wallet.saved
      ? ""
      : '<div class="field" id="confirmField"><label for="password2">Type it again</label><input type="password" id="password2" minlength="10" required aria-describedby="pwError" autocomplete="new-password"></div>') +
    '<label class="check-row"><input type="checkbox" id="showPw"> Show password</label>' +
    '<span class="field-error" id="pwError" aria-live="polite"></span>' +
    '<button class="primary">' +
    (wallet.saved ? "Unlock wallet" : "Create my wallet") +
    '</button></form><details><summary>More wallet options</summary><div class="field"><label for="restore">Restore an encrypted Clainova backup</label><input id="restore" type="file" accept=".json,application/json"></div>' +
    (!local && !demoSend ? action("qorex", "Connect QoreX account") : "") +
    "</details></div>"
  );
}
function bindWallet(next) {
  const restore = el("#restore");
  const confirm = el("#confirmField");
  const pwError = el("#pwError");
  const clearError = () => {
    if (!pwError) return;
    pwError.textContent = "";
    for (const id of ["#password", "#password2"]) el(id)?.removeAttribute("aria-invalid");
  };
  if (el("#showPw"))
    el("#showPw").onchange = (e) => {
      for (const id of ["#password", "#password2"])
        if (el(id)) el(id).type = e.target.checked ? "text" : "password";
    };
  for (const id of ["#password", "#password2"]) if (el(id)) el(id).oninput = clearError;
  if (restore)
    restore.onchange = () => {
      const restoring = restore.files.length > 0;
      el("#walletForm button.primary").textContent = restoring
        ? "Restore wallet"
        : wallet.saved
          ? "Unlock wallet"
          : "Create my wallet";
      el("#pwLabel").textContent = restoring
        ? "Backup password"
        : wallet.saved
          ? "Wallet password"
          : "Create a password";
      // A backup already has its password, so there is nothing to confirm.
      if (confirm) confirm.hidden = restoring;
      clearError();
    };
  click("#backup", () => wallet.backup());
  click("#qorex", async () => {
    await wallet.connect();
    await next();
  });
  on("#walletForm", "submit", async () => {
    const file = el("#restore")?.files[0];
    const first = el("#password").value;
    const problem =
      first.length < 10
        ? "Use at least 10 characters."
        : confirm && !confirm.hidden && el("#password2").value !== first
          ? "The two passwords don't match."
          : "";
    if (problem) {
      pwError.textContent = problem;
      const bad = problem.includes("match") ? el("#password2") : el("#password");
      bad.setAttribute("aria-invalid", "true");
      bad.focus();
      return;
    }
    status(file ? "Restoring your wallet…" : wallet.saved ? "Unlocking your wallet…" : "Creating your wallet…");
    if (file && file.size > 100000)
      throw Error("Choose a Clainova wallet backup.");
    await wallet.unlock(
      el("#password").value,
      file ? await file.text() : undefined,
    );
    status("");
    // A backup restored after a recovery code was added can't sign without it.
    if (!local && (await wallet.recoveryStatus().catch(() => "")) === "needed") await askRecoveryCode();
    await next();
  });
}
function askRecoveryCode() {
  return new Promise((resolve) => {
    modal(
      "Enter your recovery code",
      '<p>This wallet is protected by a recovery code, so QoreChain only accepts its post-quantum key. Type the code you wrote down. It starts with QRC1.</p><form id="codeForm" class="formstack"><div class="field"><label for="recoveryCode">Recovery code</label><input id="recoveryCode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="QRC1-…" required></div><button class="primary">Use this code</button></form>',
    );
    on("#codeForm", "submit", async () => {
      await wallet.restoreWithCode(el("#recoveryCode").value);
      close();
      status("Recovery code accepted. This wallet works on this device again.", 6000);
    });
    // Closing without a code carries on; the wallet card offers it again.
    el("#review").addEventListener("close", resolve, { once: true });
  });
}
// Moves a collected wallet's post-quantum key onto a recovery code (MsgRotatePQCKey).
async function recoveryCard() {
  const state = await wallet.recoveryStatus().catch(() => "unavailable");
  if (state === "unavailable" || !el("#follow")) return;
  el("#follow").insertAdjacentHTML(
    "beforeend",
    '<div class="step" id="recoveryStep"><h3>Recovery code</h3><p class="helper">' +
      (state === "protected"
        ? "Protected. QoreChain accepts this wallet’s post-quantum signature only from the key in your recovery code. To open the wallet on another device you need your backup file and your recovery code."
        : state === "needed"
          ? "This wallet is protected by a recovery code that this device doesn’t have yet."
          : "Right now your backup file alone can rebuild this wallet. A recovery code is a second secret you write on paper. Once you add it, QoreChain accepts this wallet’s post-quantum signature only from the key in that code, so someone who copies your backup file still can’t spend.") +
      "</p>" +
      (state === "open" ? action("makeCode", "Make my recovery code") : state === "needed" ? action("enterCode", "Enter my recovery code") : "") +
      "</div>",
  );
  click("#enterCode", async () => {
    await askRecoveryCode();
    await collect();
  });
  click("#makeCode", async () => {
    // The move costs about 0.075 test QOR in fees.
    if (Number(await wallet.gas()) / 1e18 < 0.08)
      throw Error("Adding a recovery code needs 0.08 test QOR for the fee. Swap a little fUSD for fees first.");
    const code = await wallet.makeRecoveryCode();
    const last = code.split("-").pop();
    modal(
      "Your recovery code",
      '<p>Write it on paper and keep it apart from your backup file. Clainova can’t show it again or reset it.</p><p class="code recovery-code" id="codeText">' +
        esc(code) +
        '</p><form id="protectForm" class="formstack"><div class="field"><label for="lastGroup">Type the last four characters to confirm</label><input id="lastGroup" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="4" required></div><button class="primary">Protect my wallet</button></form>',
    );
    on("#protectForm", "submit", async () => {
      const typed = el("#lastGroup").value.trim().toUpperCase();
      if (typed !== last) {
        el("#lastGroup").setAttribute("aria-invalid", "true");
        el("#lastGroup").focus();
        throw Error("That doesn’t match the last four characters of your code.");
      }
      const { hash } = await wallet.protectWithCode(code);
      close();
      await collect();
      status("Protected. Your post-quantum key now comes from your recovery code. Transaction " + hash.slice(0, 10) + "…", 9000);
    });
  });
}
async function signIn(next) {
  main(
    title(
      "Organiser sign-in",
      "Sign in to pay someone by phone number. If you received an invitation, open the link in your message.",
    ) +
      '<form id="login" class="formstack copy"><div class="field"><label for="pass">Organiser password</label><input id="pass" type="password" required autocomplete="current-password"></div><button class="primary">Sign in</button></form>' +
      (cfg.demo
        ? '<p class="formnote">No password? <a href="/try">Try a payment on Diana</a>.</p>'
        : ""),
    "signin",
  );
  on("#login", "submit", async () => {
    await api("/api/login", { password: el("#pass").value });
    cfg.session = true;
    await next();
  });
}
// What a visitor without an organiser session sees first.
function welcome() {
  el(".bar nav").hidden = true;
  main(
    `<div class="counter-home">
    <div class="counter-scene"><div class="closed-pocket">
      <p class="scene-title">Pay by phone<span>.</span></p>
      <div class="envelope"><img src="/pocket-fold.webp" alt="" width="1152" height="768" fetchpriority="high"></div>
    </div></div>
    <section class="formside counter-sheet">
      ${title(
        "The wallet can come later.",
        "An organiser pays a phone number. The money waits in escrow on QoreChain until that person verifies a code and collects it into a new wallet with a post-quantum key. If nobody collects, the sender can get it back.",
      )}
      <div class="actions welcome-actions">
        ${cfg.demoSend ? '<a class="button wide" href="/try/send">Try both sides on Diana</a>' : ""}
        <a class="${cfg.demoSend ? "secondary" : "button"} wide" href="/try">${cfg.demoSend ? "More ways to try it" : "Try it on Diana"}</a>
      </div>
      <p class="formnote">About two minutes. Real testnet transactions, test money. You need no password, phone or QOR.</p>
    </section>
  </div>
  <div class="strip"><span>Open the link in your message to collect a payment sent to you.</span><button type="button" id="organiser" class="secondary quiet">Organiser sign-in</button></div>`,
    "welcome",
  );
  tilt(el(".counter-scene"));
  click("#organiser", async () => {
    el(".bar nav").hidden = false;
    await signIn(counter);
  });
}
// QoreChain's own post-quantum checks on a collected payment, asked live from
// this browser. Failing to load never hides the receipt.
async function postQuantum(row) {
  const box = el("#pq");
  const hash = row.evidence?.collection?.hash;
  if (!box || local || !hash) return;
  box.innerHTML =
    '<div class="step"><h3>Asked QoreChain just now</h3><p class="helper" id="pqNote">Your browser is checking this payment on Diana…</p></div>';
  try {
    const { askDiana } = await import("./proof.js");
    const { rows, block } = await askDiana(cfg, api, hash, { funding: row.evidence?.funding?.native || row.evidence?.funding?.hash });
    box.innerHTML =
      '<div class="step"><h3>Asked QoreChain just now</h3>' +
      '<dl class="summary pq">' +
      rows
        .map(
          ([question, answer, expected]) =>
            "<div><dt>" +
            esc(question) +
            '</dt><dd class="' +
            (expected ? "pq-ok" : "pq-bad") +
            '">' +
            esc(answer) +
            "</dd></div>",
        )
        .join("") +
      '</dl><p class="helper">Read by your browser from Diana at block ' +
      Number(block).toLocaleString("en") +
      ", using the ML-DSA-87 precompiles pqcVerify (0x0a01) and pqcKeyStatus (0x0a02), and QoreSign’s inspectTransaction, which grades a transaction as QoreChain’s explorer does.</p>" +
      '<div class="actions">' +
      action("pqAgain", "Ask again") +
      "</div></div>";
  } catch {
    box.innerHTML =
      '<div class="step"><h3>Ask QoreChain</h3><p class="helper">Diana did not answer. The receipt above is not affected.</p><div class="actions">' +
      action("pqAgain", "Try again") +
      "</div></div>";
  }
  click("#pqAgain", () => postQuantum(row));
}
async function counter() {
  if (!cfg.session && !demoSend) return cfg.demo ? welcome() : signIn(counter);
  if (demoSend) {
    if (!cfg.demoSend)
      return main(
        title("Not available here.", "This server has no public test sends."),
        "try",
      );
    // A reload returns to the payment this browser already sent.
    const { row } = await api("/api/try/sent", {});
    if (row && row.state !== "draft") return issued(row);
  }
  const info = demoSend ? {} : await api("/api/payments");
  const instructions = demoSend
    ? "You are the organiser. Keep the sample number to see the code on the page, or enter your own mobile number to get the real invitation and code by text."
    : local
    ? "Enter their mobile number. You can try the invitation in the rehearsal inbox."
    : "Enter their mobile number. They’ll get an invitation by SMS after you fund the payment.";
  const steps = `
    <ol class="counter-progress" aria-label="Payment steps">
      <li id="recipientStep" aria-current="step">Recipient</li><li id="amountStep">Amount</li><li>Review</li>
    </ol>
    <section id="recipientPanel">
      ${title("Who are you paying?", instructions)}
      <form id="recipientForm" novalidate>
        <div class="field"><label for="phone">Recipient phone number</label>
          <div class="group"><select id="dial" aria-label="Country calling code">
            <option value="NG">NG +234</option>
          </select><input type="tel" required id="phone" autocomplete="tel" placeholder="801 234 5678" aria-describedby="phoneError"></div>
          <span class="field-error" id="phoneError" aria-live="polite"></span>
          <span class="helper" id="phoneNote" hidden>One texted payment per browser, 20 a day in all. Texts come from the organiser’s own phone.</span>
        </div>
        <button class="primary wide">Continue</button>
      </form>
      <p class="formnote">Your recipient can create a wallet when they collect.${demoSend ? "" : ' <button type="button" class="linkish" id="bulkOpen">Pay several people</button>' + (local ? "" : ' · <button type="button" class="linkish" id="assistOpen">Assistants</button>')}</p>
    </section>
    <section id="amountPanel" hidden>
      <div class="intro"><h1>How much?</h1></div>
      <div class="recipient-line"><span>Paying <strong id="confirmedPhone"></strong></span>
        <button type="button" class="edit-recipient" id="editRecipient">Edit number</button></div>
      <form id="payment">
        <div class="field"><label for="amount">Amount</label><div class="group">
          <input required id="amount" inputmode="decimal" maxlength="12" placeholder="0.00"><span class="unit" id="amountUnit">test fUSD</span>
        </div></div>
        <details class="payment-options"><summary>Payment details <span id="periodSummary">7 days to collect</span></summary>
          <div class="field"><label for="period">Collection period</label><select id="period"><option value="604800">7 days</option><option value="86400">24 hours</option>
            ${local ? '<option value="60">1 minute · rehearsal</option>' : ""}
          </select></div>
          ${(cfg.version || 3) >= 5 && !demoSend ? `<div class="field"><label for="asset">Asset</label><select id="asset">
            <option value="0x97143B771D34ddb9130b807b135Ae675A5a963CA">test fUSD</option>
            <option value="0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A">test fBTC</option>
            <option value="0x02292293c13880a26242690eb70a0e42B8E91c28">test fETH</option>
            <option value="0x0000000000000000000000000000000000000000">test QOR (native)</option>
          </select></div>
          <div class="field"><label for="vest">Payout</label><select id="vest">
            <option value="0">All at once</option><option value="604800">Streamed over 7 days</option><option value="2592000">Streamed over 30 days</option><option value="7776000">Streamed over 90 days</option>
          </select><span class="helper">A stream pays out as it is earned, from the moment you fund it. Once collected, the rest keeps arriving.</span></div>` : ""}
          <div class="field"><label for="note">Payment note <span class="optional">(optional)</span></label><input id="note" maxlength="80" placeholder="Workshop speaker fee"></div>
          ${cfg.email && !demoSend ? '<div class="field"><label for="email">Also email the link to <span class="optional">(optional)</span></label><input id="email" type="email" maxlength="120" autocomplete="off" placeholder="name@example.com"><span class="helper">The code still goes to the phone. Email carries the link only.</span></div>' : ""}
        </details>
        <button class="primary wide">Review payment</button>
      </form>
      <p class="formnote">Unclaimed funds can be refunded after the deadline.</p>
    </section>`;
  main(`<div class="counter-home">
    <div class="counter-scene">
      <div id="closedPocket" class="closed-pocket">
        <p class="scene-title">Pay by phone<span>.</span></p>
        <div class="envelope"><img src="/pocket-fold.webp" alt="" width="1152" height="768" fetchpriority="high"></div>
      </div>
      <div id="openPocket" hidden>${receipt()}</div>
    </div>
    <section class="formside counter-sheet">${steps}</section>
  </div>
  <div class="strip"><span>${local ? "Rehearsal balance · " + money(info.balance) + " test fUSD" : "QoreChain Diana · ERC-20 test fUSD"}</span>${demoSend ? '<a href="/try">Back</a>' : '<a href="/ledger">View ledger <span aria-hidden="true">↗</span></a>'}</div>`, "counter");
  if (demoSend) {
    el("#phone").value = "800 000 0000";
    el("#phoneNote").hidden = false;
    el("#amount").value = "1";
    el("#amount").readOnly = true;
    el("#period").replaceChildren(new Option("7 days", "604800"));
    el("#slipAmount").textContent = "1";
    el("#editRecipient").hidden = true;
  }
  tilt(el(".counter-scene"));

  let recipient = "",
    texted = false;
  const phone = el("#phone");
  const dial = el("#dial");
  const amount = el("#amount");
  const period = el("#period");
  // Every country's mobile numbers, checked by libphonenumber-js. Loaded
  // with the counter only, so the recipient's page stays light.
  const phoneLib = import("libphonenumber-js/mobile");
  phoneLib.then(({ getCountries, getCountryCallingCode }) => {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    const chosen = dial.value;
    dial.replaceChildren(
      ...getCountries().map((c) => {
        const o = new Option(c + " +" + getCountryCallingCode(c), c);
        o.title = names.of(c) || c;
        return o;
      }),
    );
    dial.value = chosen;
  });
  function showAmount(show) {
    el("#closedPocket").hidden = show;
    el("#openPocket").hidden = !show;
    el("#recipientPanel").hidden = show;
    el("#amountPanel").hidden = !show;
    el(show ? "#recipientStep" : "#amountStep").removeAttribute("aria-current");
    el(show ? "#amountStep" : "#recipientStep").setAttribute("aria-current", "step");
    (show ? amount : phone).focus();
  }
  function clearPhoneError() {
    phone.removeAttribute("aria-invalid");
    el("#phoneError").textContent = "";
  }
  phone.oninput = clearPhoneError;
  dial.onchange = clearPhoneError;
  on("#recipientForm", "submit", async () => {
    const entered = phone.value.replace(/[\s()-]/g, "");
    let full = "",
      error = "";
    texted = false;
    if (!entered) error = "Enter the recipient’s mobile number.";
    else if (demoSend && dial.value === "NG" && entered.replace(/^\+?234|^0/, "") === "8000000000") full = "+2348000000000";
    else {
      const { parsePhoneNumberFromString } = await phoneLib;
      // A number typed with "+" picks its own country.
      const parsed = parsePhoneNumberFromString(entered, entered.startsWith("+") ? undefined : dial.value);
      if (!parsed?.isValid()) error = "Check this is a mobile number for the selected country.";
      else {
        full = parsed.number;
        texted = demoSend;
        if (parsed.country && [...dial.options].some((o) => o.value === parsed.country)) dial.value = parsed.country;
      }
    }
    if (error) {
      phone.setAttribute("aria-invalid", "true");
      el("#phoneError").textContent = error;
      phone.focus();
      return;
    }
    clearPhoneError();
    recipient = full;
    el("#confirmedPhone").textContent = demoSend && !texted ? "a sample number" : recipient;
    el("#slipPhone").textContent = demoSend && !texted ? "Sample number" : recipient;
    showAmount(true);
  });
  click("#editRecipient", () => showAmount(false));
  // Bulk payouts: paste a list, check it, fund everyone in one transaction (V4
  // fundMany), then one text per person.
  click("#bulkOpen", () => bulkPayouts());
  click("#assistOpen", () => assistantsPanel());
  // Assistant keys: someone else pays from this wallet, within a daily limit
  // QoreChain enforces, until the key expires or is revoked.
  async function assistantsPanel(note = "") {
    if (!wallet.current) {
      modal("Assistants", '<p class="helper">Open your organiser wallet to manage assistant keys.</p>' + walletBox());
      bindWallet(() => assistantsPanel());
      return;
    }
    const keys = await wallet.assistants();
    const nowS = Date.now() / 1000;
    const live = (k) => !k.revoked && Number(k.expiry_unix) > nowS;
    modal(
      "Assistants",
      '<p class="helper">Give someone a key that pays people from this wallet, up to a daily limit QoreChain enforces, until it expires. You can revoke it at any time. Creating a key also approves the escrow for the daily limit times the days it is valid: that is the most it can ever pay. All assistant keys share one daily limit, and each new key sets it. The key itself is a classical one (QoreChain links only those), so the limit and the expiry are what bound it.</p>' +
        note +
        (keys.length
          ? '<ol class="notes">' +
            keys
              .map(
                (k, i) =>
                  "<li><strong>" + esc(k.label || "Assistant") + " · " +
                  (k.revoked ? "revoked" : live(k) ? "active until " + new Date(Number(k.expiry_unix) * 1000).toLocaleDateString("en", { dateStyle: "medium" }) : "expired") +
                  "</strong><span>0x" + esc(k.pubkey_hex.slice(0, 6)) + "…" + esc(k.pubkey_hex.slice(-4)) + "</span>" +
                  (live(k) ? action("revoke" + i, "Revoke") : "") +
                  "</li>",
              )
              .join("") +
            "</ol>"
          : "") +
        '<form id="assistantForm" class="formstack"><div class="field"><label for="asName">Assistant’s name</label><input id="asName" maxlength="40" required placeholder="Gate desk"></div><div class="field"><label for="asCap">Daily limit</label><div class="group"><input id="asCap" inputmode="decimal" required value="20"><span class="unit">test fUSD</span></div></div><div class="field"><label for="asDays">Valid for</label><select id="asDays"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select></div><button class="primary">Create assistant link</button></form>',
    );
    keys.forEach((k, i) =>
      click("#revoke" + i, async () => {
        await wallet.revokeAssistant("0x" + k.pubkey_hex);
        await assistantsPanel('<p class="notice">Revoked on QoreChain. That assistant link stops working now.</p>');
      }),
    );
    on("#assistantForm", "submit", async () => {
      const name = el("#asName").value.trim().slice(0, 40);
      const capText = el("#asCap").value.trim();
      if (!name) throw Error("Give the assistant a name.");
      if (!/^\d{1,3}(\.\d{1,6})?$/.test(capText) || Number(capText) <= 0 || Number(capText) > 100)
        throw Error("Choose a daily limit from 0.000001 to 100 test fUSD.");
      const r = await wallet.linkAssistant({ label: name, cap: BigInt(Math.round(Number(capText) * 1e6)), days: Number(el("#asDays").value) });
      const { pass } = await api("/api/assistants", { account: r.account, assistant: r.address });
      status("");
      const url = location.origin + "/assist#k=" + r.privateKey.slice(2) + "&p=" + encodeURIComponent(pass) + "&a=" + r.account;
      modal(
        "Assistant link",
        "<p>Send this link privately to " + esc(name) + ". Whoever has it can pay up to " + esc(capText) +
          " test fUSD a day from your wallet until you revoke it or it expires. It isn’t shown again.</p>" +
          '<p class="code assist-link" id="assistLink">' + esc(url) + "</p>" +
          '<div class="actions">' + action("copyAssist", "Copy link", true) + action("assistDone", "Done") + "</div>",
      );
      click("#copyAssist", async () => {
        await navigator.clipboard.writeText(url);
        status("Link copied.", 3000);
      });
      click("#assistDone", () => assistantsPanel());
    });
  }
  function bulkPayouts(text = "") {
    modal(
      "Pay several people",
      '<p class="helper">One person per line: mobile number, amount in test fUSD, and an optional note. A number without + uses the country chosen on the counter. Up to 50 people.</p>' +
        '<div class="field"><label for="bulk">People to pay</label><textarea id="bulk" rows="8" spellcheck="false" placeholder="801 234 5678, 20, Speaker fee&#10;+44 7400 123456, 15"></textarea></div>' +
        '<div id="bulkPreview"></div>' +
        action("bulkCheck", "Check the list", true),
    );
    el("#bulk").value = text;
    click("#bulkCheck", async () => {
      const { parsePhoneNumberFromString } = await phoneLib;
      const lines = el("#bulk").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!lines.length) throw Error("Paste at least one line.");
      if (lines.length > 50) throw Error("Up to 50 people at a time.");
      const items = lines.map((line, i) => {
        const [rawPhone = "", rawAmount = "", ...rest] = line.split(/[,;\t]/).map((x) => x.trim());
        const entered = rawPhone.replace(/[\s()-]/g, "");
        const parsed = entered ? parsePhoneNumberFromString(entered, entered.startsWith("+") ? undefined : dial.value) : null;
        const error = !parsed?.isValid()
          ? "Check this mobile number."
          : !/^\d{1,5}(\.\d{1,6})?$/.test(rawAmount) || Number(rawAmount) <= 0
            ? "Enter an amount such as 20 or 2.5."
            : "";
        return { line: i + 1, phone: parsed?.isValid() ? parsed.number : rawPhone, amount: rawAmount, note: rest.join(", ").slice(0, 80), error };
      });
      const bad = items.filter((x) => x.error);
      const total = items.reduce((sum, x) => sum + (x.error ? 0 : Number(x.amount)), 0);
      el("#bulkPreview").innerHTML =
        '<ol class="notes">' +
        items
          .map((x) => "<li><strong>Line " + x.line + (x.error ? ' · <span class="pq-bad">' + esc(x.error) + "</span>" : "") + "</strong><span>" + esc((x.phone || "—") + " · " + x.amount + " test fUSD" + (x.note ? " · " + x.note : "")) + "</span></li>")
          .join("") +
        "</ol>" +
        (bad.length
          ? '<p class="field-error">Fix ' + bad.length + " line" + (bad.length > 1 ? "s" : "") + ", then check the list again.</p>"
          : '<p class="notice">' + items.length + " payments, " + money(Math.round(total * 1e6)) + " test fUSD in all, 7 days to collect." +
            (local ? " This rehearsal uses a local inbox; no SMS is sent." : " Your wallet funds them all in one post-quantum transaction, then each person gets their own text.") +
            "</p>" + (!local ? walletBox() + convertChoice() : "") + (local || wallet.current ? action("bulkIssue", "Fund " + items.length + " and send " + items.length + " texts", true) : ""));
      if (bad.length) return;
      bindWallet(() => bulkPayouts(el("#bulk")?.value || ""));
      const keys = items.map(() => crypto.randomUUID());
      click("#bulkIssue", async () => {
        status("Creating " + items.length + " invitations…");
        const rows = [];
        for (const [i, x] of items.entries())
          rows.push(await api("/api/payments", { phone: x.phone, amount: x.amount, note: x.note, seconds: 604800, requestKey: keys[i], sender: wallet.current?.address, sealed: sealedCopy(x) }));
        if (!local) {
          const drafts = rows.filter((r) => r.state === "draft");
          if (drafts.length) {
            // The list itself goes on chain: its fingerprint, in the signed memo of
            // the same transaction that funds it.
            // Through payout.js: the server serves only known chunk names.
            const { listMemo, deposit, FUSD } = await import("./payout.js");
            const memo = drafts.every((r) => r.phoneCommit) ? listMemo(drafts[0].asset || FUSD, drafts.map(deposit)) : "";
            const tx = await wallet.fundMany(drafts, el("#convert")?.checked, memo);
            for (const r of drafts) await api("/api/payments/" + r.id + "/evidence", { kind: "funding", hash: tx.hash });
          }
          for (const [i, r] of rows.entries()) {
            status("Sending text " + (i + 1) + " of " + rows.length + "…");
            await api("/api/payments/" + r.id + "/deliver", {});
          }
        }
        close();
        status(rows.length + " payments issued.", 6000);
        history.pushState(null, "", "/ledger");
        await ledger();
      });
    });
  }
  el("#payment").oninput = (e) => {
    const shown = /^\d+(\.\d*)?$/.test(amount.value) ? amount.value : "—";
    if (e.target === amount && el("#slipAmount").textContent !== shown)
      tick(el("#slipAmount"));
    el("#slipAmount").textContent = shown;
    if (el("#asset")) el("#amountUnit").textContent = el("#asset").selectedOptions[0].text.replace(" (native)", "");
    const duration = period.selectedOptions[0].text.split(" · ")[0];
    el("#periodSummary").textContent = duration + " to collect";
    el("#slipExpiry").textContent = "Within " + duration;
  };
  on("#payment", "submit", async () => {
    const b = {
      phone: recipient,
      amount: amount.value.trim(),
      note: el("#note").value,
      seconds: Number(period.value),
      ...(el("#email")?.value.trim() ? { email: el("#email").value.trim() } : {}),
      ...(el("#asset") ? { asset: el("#asset").value, vestSeconds: Number(el("#vest").value) } : {}),
    };
    if (
      !/^\d{1,5}(\.\d{1,6})?$/.test(b.amount) ||
      Number(b.amount) <= 0 ||
      Number(b.amount) > 10000
    )
      throw Error("Enter 0.000001 to 10,000 test fUSD.");
    const requestKey = crypto.randomUUID();
    function review() {
      modal(
        "Review payment",
        summary([
          ["To", demoSend && !texted ? "Sample number" : b.phone],
          ["Amount", b.amount + " test " + symbol(b)],
          ...(b.vestSeconds ? [["Payout", "Streamed over " + b.vestSeconds / 86400 + " days"]] : []),
          ["Collection period", el("#period").selectedOptions[0].text],
          ...(b.note ? [["Note", b.note]] : []),
        ]) +
          '<p class="notice">' +
          (local
            ? "This rehearsal uses a local inbox and test ledger. No SMS is sent."
            : demoSend
            ? "Clainova sends your wallet 1 test fUSD and 0.4 test QOR. Your wallet then funds the escrow on Diana itself. Test tokens have no cash value."
            : "The wallet funds escrow before Clainova sends the SMS. The approval and deposit go in one post-quantum transaction of about 0.09 test QOR, plus 0.05 to register the key the first time.") +
          "</p>" +
          (!local ? walletBox() + (demoSend ? "" : convertChoice()) : "") +
          (local || wallet.current
            ? action("issue", "Issue payment", true)
            : ""),
      );
      bindWallet(review);
      click("#issue", async () => {
        status("Preparing payment…");
        if (demoSend) return sendDemo(b.note, texted ? recipient : null);
        let row = await api("/api/payments", {
          ...b,
          requestKey,
          sender: wallet.current?.address,
          sealed: sealedCopy(b),
        });
        if (!local) {
          if (row.state === "draft") {
            const tx = await wallet.fund(row, el("#convert")?.checked);
            await api("/api/payments/" + row.id + "/evidence", {
              kind: "funding",
              hash: tx.hash,
            });
          }
          row = await api("/api/payments/" + row.id + "/deliver", {});
        }
        close();
        await seal(el("#openPocket .press"));
        issued(row);
      });
    }
    review();
  });
}
async function sendDemo(note, phone) {
  const sender = wallet.current.address;
  status("Sending test tokens to your wallet…");
  await api("/api/try/fund", { destination: sender });
  await wallet.waitForGas(1n);
  const row = await api("/api/try/send", { sender, note, ...(phone ? { phone } : {}) });
  if (row.state === "draft") {
    const tx = await wallet.fund(row, true);
    await api("/api/try/evidence", { id: row.id, hash: tx.hash });
  }
  const { row: funded } = await api("/api/try/sent", {});
  close();
  await seal(el("#openPocket .press"));
  issued(funded);
}
// Live receipts: QoreChain's own transaction subscription (CometBFT websocket)
// reports every cross-VM call to the escrow the moment its block commits.
const CHAIN_WS = "wss://rpc-testnet.qore.host/websocket";
function subscribeEscrow(onTx) {
  if (local || !cfg.contract || typeof WebSocket === "undefined") return () => {};
  let ws;
  try {
    ws = new WebSocket(CHAIN_WS);
  } catch {
    return () => {};
  }
  const query = "tm.event='Tx' AND crossvm_request.target_contract='" + cfg.contract + "'";
  ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "subscribe", params: { query } }));
  ws.onmessage = (m) => {
    try {
      if (JSON.parse(m.data).result?.data) onTx();
    } catch {}
  };
  ws.onerror = () => {};
  return () => ws.close();
}
// Shows the sender the collection as soon as Diana records it: at once when
// QoreChain reports a transaction to the escrow, and every 5 seconds anyway.
function watchCollection(row) {
  let checks = 0,
    waits = 0,
    busy = false;
  const live = el("#live");
  const stop = subscribeEscrow(() => {
    if (live) live.textContent = "QoreChain just reported a transaction to the escrow. Checking it…";
    check();
  });
  const timer = setInterval(check, 5000);
  async function check() {
    if (busy) return;
    if (++checks > 150 || !el(".issued")) {
      clearInterval(timer);
      stop();
      return;
    }
    busy = true;
    try {
      const { row: latest } = await api("/api/try/sent", {});
      if (latest.state === row.state) return;
      // The receipt follows the collection by a few seconds. Count the wait
      // only from the change, so the live check has a receipt to ask about.
      if (latest.evidence?.collection || ++waits > 8) {
        clearInterval(timer);
        stop();
        issued(latest);
      }
    } catch {
      // The next check tries again.
    } finally {
      busy = false;
    }
  }
}
// Sealed notes between the organiser and the recipient after collection. Each
// is sealed in this browser with QoreSeal (ML-KEM-1024) to both parties' keys
// on QoreChain's encryption-key registry; the server stores text it cannot open.
async function sealedNotes(row, side, post, refresh, checks = 0) {
  const box = el("#notes");
  if (!box || local || row.state !== "collected") return;
  // The keys come from the wallet, so a locked wallet asks for its password first.
  if (!wallet.current && wallet.saved) {
    box.innerHTML =
      '<div class="step"><h3>Sealed notes</h3><p class="helper">Notes between the organiser and the recipient are sealed with ML-KEM-1024. Unlock this browser’s wallet to read and write them.</p><form class="formstack" id="notesUnlock"><div class="field"><label for="notesPw">Wallet password</label><input id="notesPw" type="password" autocomplete="current-password" required minlength="10"></div><button class="secondary">Unlock notes</button></form></div>';
    on("#notesUnlock", "submit", async () => {
      await wallet.unlock(el("#notesPw").value);
      await sealedNotes(row, side, post, refresh, checks);
    });
    return;
  }
  if (!wallet.current || !wallet.canSeal) return;
  const other = side === "recipient" ? row.sender : row.destination;
  const [mine, theirs] = await Promise.all([
    wallet.kemKeyOf(wallet.current.address).catch(() => null),
    wallet.kemKeyOf(other).catch(() => null),
  ]);
  const them = side === "recipient" ? "the organiser" : "the recipient";
  const items = (row.notes || [])
    .map((n) => {
      const text = wallet.openNote(n.envelope);
      return (
        "<li><strong>" +
        (n.from === side ? "You" : side === "recipient" ? "The organiser" : "The recipient") +
        "</strong><span>" +
        (text === null ? "Sealed for another wallet" : esc(text)) +
        "</span></li>"
      );
    })
    .join("");
  const last = row.notes?.at(-1);
  box.innerHTML =
    '<div class="step"><h3>Sealed notes</h3><p class="helper">A note to ' +
    them +
    ", such as a receipt, an event pass or invoice details. It is sealed in this browser with ML-KEM-1024 to both wallets’ keys on QoreChain’s encryption-key registry. Clainova stores only the sealed text and has no key to open it.</p>" +
    (items ? '<ol class="notes">' + items + "</ol>" : "") +
    (last
      ? '<p class="formnote">What Clainova stores for the latest note: <code>' +
        esc(last.envelope.slice(0, 26)) +
        "…</code> (" +
        last.envelope.length.toLocaleString("en") +
        " characters)</p>"
      : "") +
    (!mine
      ? '<p class="helper">This wallet’s encryption key is not on QoreChain yet.</p>'
      : !theirs
        ? '<p class="helper">The other wallet has no encryption key on QoreChain yet, so nothing can be sealed to it.</p>'
        : '<form class="formstack" id="noteForm"><div class="field"><label for="noteText">Note to ' +
          them +
          '</label><textarea id="noteText" required maxlength="800" rows="3"></textarea></div><button class="secondary">Seal and send</button></form>') +
    "</div>";
  on("#noteForm", "submit", async () => {
    const envelope = await wallet.sealNote(el("#noteText").value.trim(), other);
    const { notes } = await post(envelope);
    row.notes = notes;
    await sealedNotes(row, side, post, refresh);
    status("Note sealed and sent.", 5000);
  });
  // The other side's notes appear without a reload, unless a note is being typed.
  if (refresh && checks < 90)
    setTimeout(async () => {
      if (!document.body.contains(box)) return;
      const fresh = await refresh().catch(() => null);
      const changed = (fresh?.notes || []).length !== (row.notes || []).length;
      if (changed && !el("#noteText")?.value) row.notes = fresh.notes;
      sealedNotes(row, side, post, refresh, checks + 1);
    }, 8000);
}
// What the mobile network said about the number's SIM before a code was sent.
function simNote(row) {
  const c = row.simCheck;
  if (!c) return "";
  const days = Math.round((c.hours || 168) / 24);
  if (c.swapped && !row.simAllowed)
    return (
      '<div class="notice sim-alert"><p><strong>No code was sent: this number’s SIM card changed in the last ' + days + " days.</strong> " +
      "Whoever holds a new SIM gets the code, so check with the recipient another way, such as a call to someone who knows them or in person, before you allow it. (" + esc(c.provider) + ")</p>" +
      action("allowSim", "I confirmed it is them: allow collection") + "</div>"
    );
  if (c.swapped) return '<p class="formnote">SIM changed recently; you allowed collection on ' + esc(date(row.simAllowed.at)) + " after checking with the recipient.</p>";
  if (c.error) return '<p class="formnote">The SIM check could not answer (' + esc(c.provider) + "), so the code was sent without it.</p>";
  return '<p class="formnote">' + esc(c.provider) + ": the SIM has not changed in the last " + days + " days.</p>";
}
function issued(row) {
  const done = row.state === "collected";
  // Funding, delivery and collection are separate events; show each truthfully.
  const sent = (row.demo && !row.texted) || (row.delivery && row.delivery !== "unsent");
  const steps = [
    [
      true,
      local ? "Funds reserved" : "Escrow funded",
      money(row.amount) +
        " test fUSD " +
        (local
          ? "on the rehearsal ledger"
          : done
            ? "was held by ClainovaClaims"
            : "held by ClainovaClaims"),
    ],
    [
      sent,
      sent
        ? local || (row.demo && !row.texted)
          ? "Invitation ready"
          : "Invitation sent"
        : "Invitation not sent yet",
      sent
        ? row.demo && !row.texted
          ? "A real recipient gets this by SMS"
          : local
          ? "In the rehearsal inbox"
          : row.delivery[0].toUpperCase() + row.delivery.slice(1)
        : "Send it again from the ledger",
    ],
    done
      ? [true, "Collected", "By wallet " + short(row.destination)]
      : [false, "Waiting for collection", row.mask + " · by " + date(row.expiry)],
  ];
  const current = steps.findIndex(([done]) => !done);
  main(
    `<div class="issued">
      <section class="issued-copy">
        <p class="eyebrow">Sealed · Ref ${esc(row.id.slice(2, 10).toUpperCase())}</p>
        <div class="intro"><h1>${done ? "Payment collected." : "Payment issued."}</h1><p>${
          row.demo
            ? done
              ? "The recipient’s own wallet collected it from the escrow on Diana."
              : row.texted
                ? "We texted the invitation to " + esc(row.mask) + ". Open it on that phone, or here, and collect it into a second wallet. This page updates when you do."
                : "Now be the recipient. Open the invitation and collect it into a second wallet. This page updates when you do."
            : local
            ? "Your invitation is ready in the rehearsal inbox."
            : "Invitation " + esc(row.delivery) + "."
        }</p></div>
        <ol class="timeline" aria-label="Payment progress">${steps
          .map(
            ([done, head, detail], i) =>
              `<li class="${done ? "done" : ""}"${i === current ? ' aria-current="step"' : ""}><strong>${esc(head)}</strong><span>${esc(detail)}</span>${done ? '<span class="visually-hidden">Complete</span>' : ""}</li>`,
          )
          .join("")}</ol>
        <div class="actions">${
          row.demo
            ? (done ? "" : '<a class="button" target="_blank" href="/c/' + esc(row.link) + '">Open the invitation</a>')
            : local
            ? '<a class="button" href="/c/' + esc(row.link) + '">Open recipient inbox</a>'
            : ""
        }${row.demo ? "" : '<a class="secondary" href="/ledger">View ledger</a>'}${
          cfg.payoutProof && row.sender ? '<a class="secondary" href="/proof/' + esc(row.sender) + '">Payout proof</a>' : ""
        }</div>
        ${simNote(row)}
        ${row.demo && !done && !local ? '<p class="formnote" id="live">Listening to QoreChain: this page updates the moment the collection lands on Diana.</p>' : ""}
        ${row.demo ? proof(row) : ""}
        <div id="pq"></div>
        <div id="notes"></div>
      </section>
      ${receipt(row)}
    </div>`,
    "issued",
  );
  stagger([...document.querySelectorAll(".timeline li")]);
  click("#allowSim", async () => {
    const next = await api("/api/payments/" + row.id + "/allow-sim", {});
    status("Collection allowed. The recipient can ask for a code again.", 8000);
    issued(next);
  });
  if (row.demo && !done) watchCollection(row);
  if (done) {
    postQuantum(row);
    sealedNotes(
      row,
      "organiser",
      (envelope) =>
        row.demo
          ? api("/api/try/note", { id: row.id, envelope })
          : api("/api/payments/" + row.id + "/note", { envelope }),
      async () =>
        row.demo
          ? (await api("/api/try/sent", {})).row
          : (await api("/api/payments")).rows.find((r) => r.id === row.id),
    ).catch((err) => console.warn("Sealed notes unavailable:", err?.message));
  }
}
// The public transactions behind a demo payment. The explorer opens on mainnet,
// so the official testnet API is linked as well.
function proof(row) {
  const items = [
    ["Funded", row.evidence?.funding],
    ["Collected", row.evidence?.collection],
  ].filter(([, fact]) => fact);
  if (!items.length) return "";
  const anchor = (href, text) =>
    '<a target="_blank" rel="noreferrer" href="' + esc(href) + '">' + text + "</a>";
  return (
    items
      .map(
        ([name, fact]) =>
          '<p class="formnote">' +
          name +
          " in block " +
          Number(fact.block).toLocaleString("en") +
          (fact.native
            ? " · " +
              anchor("https://explore.qore.network/tx/" + fact.native, "Explorer") +
              " · " +
              anchor(
                "https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/" + fact.native,
                "Raw transaction",
              )
            : "") +
          "</p>",
      )
      .join("") +
    '<p class="formnote">Switch the explorer to Testnet to see them.</p>'
  );
}
// The organiser's own copy of a payout (number, amount, note), sealed in this
// browser to the wallet's ML-KEM-1024 key. The server keeps it but cannot open
// it, and drops its own readable number once the payment closes.
function sealedCopy(p) {
  if (local || !wallet.current || !wallet.canSeal) return undefined;
  return wallet.sealForMe(JSON.stringify({ phone: p.phone, amount: String(p.amount), note: p.note || "" }));
}
async function ledger() {
  if (!cfg.session) return signIn(ledger);
  const { rows, returning } = await api("/api/payments");
  // Demo payments are public trials, so they stay out of the counts.
  const funded = rows.filter((r) => r.state !== "draft" && !r.demo);
  const stats = [
    ["Invitations", funded.length],
    ["Opened", funded.filter((r) => r.opened).length],
    ["Verified", funded.filter((r) => r.verified).length],
    ["Collected", funded.filter((r) => r.state === "collected").length],
    ["Sent again", returning || 0],
    ...(!local
      ? [
          [
            "New account records",
            funded.filter((r) => r.observed === "no prior account record")
              .length,
          ],
        ]
      : []),
  ];
  const entries = rows
    .map(
      (r, i) =>
        '<article class="entry"><div><strong>' +
        esc(r.note || "Phone payment") +
        "</strong><p>" +
        esc(r.mask) +
        " · " +
        esc(r.id.slice(2, 10)) +
        "</p></div><strong>" +
        money(r.amount) +
        " test " + symbol(r) + '</strong><span class="status ' +
        statusClass(state(r)) +
        '">' +
        state(r) +
        "</span>" +
        action("row" + i, "View receipt") +
        "</article>",
    )
    .join("");
  main(
    title(
      "Payment ledger.",
      local
        ? "Your rehearsal payments and collection activity."
        : "Funded invitations, collection progress and refunds.",
    ) +
      '<div class="stats">' +
      stats
        .map(
          ([k, v]) =>
            '<div><strong data-count="' +
            v +
            '">' +
            v +
            "</strong>" +
            k +
            '<span class="bar-track" aria-hidden="true"><span class="bar-fill"></span></span></div>',
        )
        .join("") +
      '</div><div class="log">' +
      (entries ||
        '<p class="empty">No payments yet. <a href="/">Create your first invitation</a>.</p>') +
      '</div><div class="actions">' +
      action("refresh", "Refresh ledger") +
      (rows.length ? action("csv", "Download CSV") : "") +
      (rows.some((r) => r.sealed) ? action("openSealed", "Open sealed details") : "") +
      "</div>",
    "ledger",
  );
  // Each bar shows its count as a share of funded invitations.
  const fills = document.querySelectorAll(".bar-fill");
  stats.forEach(([, v], i) => {
    const share = funded.length ? Math.min(1, v / funded.length) : 0;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => fills[i]?.style.setProperty("--share", String(share))),
    );
  });
  if (el("#main").classList.contains("enter"))
    document
      .querySelectorAll(".stats strong")
      .forEach((n) => countUp(n, Number(n.dataset.count), (x) => String(Math.round(x)), 700));
  stagger([...document.querySelectorAll(".entry")]);
  click("#refresh", ledger);
  click("#openSealed", async () => {
    if (!wallet.current) {
      modal("Open sealed details", '<p class="helper">The details are sealed to your organiser wallet. Unlock it to open them in this browser.</p>' + walletBox());
      bindWallet(async () => {
        close();
        el("#openSealed")?.click();
      });
      return;
    }
    let opened = 0;
    rows.forEach((r, i) => {
      if (!r.sealed) return;
      const plain = wallet.openForMe(r.sealed);
      if (!plain) return;
      const d = JSON.parse(plain);
      const line = document.querySelectorAll(".log .entry p")[i];
      if (line) line.textContent = d.phone + " · " + r.id.slice(2, 10) + " · opened from your sealed copy";
      opened++;
    });
    status(opened ? opened + " sealed cop" + (opened === 1 ? "y" : "ies") + " opened in this browser. The server can’t read them." : "None of these copies was sealed to this wallet.", 8000);
  });
  // An accounting export of every receipt. No phone numbers: the masked one only.
  click("#csv", () => {
    const iso = (t) => (t ? new Date(t * 1000).toISOString() : "");
    const cell = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
    const head = ["Reference", "Note", "Recipient", "Amount (test fUSD)", "State", "Created", "Collect by", "Ended", "Collected into", "Funding tx", "Collection tx", "Refund tx"];
    const lines = rows.map((r) =>
      [r.id.slice(2, 10).toUpperCase(), r.note, r.mask, money(r.amount), state(r), iso(r.created), iso(r.expiry), iso(r.ended), r.destination,
        r.evidence?.funding?.hash, r.evidence?.collection?.hash, r.evidence?.refund?.hash].map(cell).join(","),
    );
    const blob = new Blob([[head.map(cell).join(","), ...lines].join(String.fromCharCode(13, 10)) + String.fromCharCode(13, 10)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "clainova-receipts-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  rows.forEach((r, i) =>
    click("#row" + i, () => {
      function detail() {
        const expired = state(r) === "Expired";
        modal(
          "Payment receipt",
          summary([
            ["Status", state(r)],
            ["Amount", money(r.amount) + " test fUSD"],
            ["Recipient", r.mask],
            ["Deadline", date(r.expiry)],
            ["Delivery", r.delivery],
            ["Cohort", r.cohort],
            ...Object.entries(r.evidence || {}).map(([k, v]) => [
              k[0].toUpperCase() + k.slice(1) + " fee",
              v.feeQor + " test QOR · paid by " + short(v.payer),
            ]),
            ...Object.entries(r.evidence || {}).map(([k, v]) => [
              k[0].toUpperCase() + k.slice(1) + " transaction",
              v.hash,
            ]),
            ...(r.destination ? [["Wallet", r.destination]] : []),
            ...(r.opened && r.ended
              ? [["Time to settlement", r.ended - r.opened + " seconds"]]
              : []),
          ]) +
            '<div class="actions">' +
            (local && r.link
              ? '<a class="secondary" href="/c/' +
                r.link +
                '">Open recipient inbox</a>'
              : "") +
            (expired ? action("refund", "Refund sender", true) : "") +
            (!local && r.state === "draft"
              ? action("fund", "Resume deposit")
              : "") +
            (!local && r.state === "funded" && !expired && !r.demo
              ? action("resend", "Send invitation again")
              : "") +
            "</div>" +
            (!local && (r.state === "draft" || expired)
              ? walletBox() + (r.state === "draft" ? convertChoice() : "")
              : ""),
        );
        bindWallet(detail);
        click("#refund", async () => {
          if (!local) {
            if (!wallet.current) throw Error("Unlock your wallet first.");
            const tx = await wallet.refund(r);
            await api("/api/payments/" + r.id + "/evidence", {
              kind: "refund",
              hash: tx.hash,
            });
          }
          await api("/api/payments/" + r.id + "/refund", {});
          close();
          await ledger();
        });
        click("#fund", async () => {
          if (!wallet.current || wallet.current.address !== r.sender)
            throw Error("Unlock the wallet that created this payment.");
          const tx = await wallet.fund(r, el("#convert")?.checked);
          await api("/api/payments/" + r.id + "/evidence", {
            kind: "funding",
            hash: tx.hash,
          });
          if (!r.demo) await api("/api/payments/" + r.id + "/deliver", {});
          close();
          await ledger();
        });
        click("#resend", async () => {
          await api("/api/payments/" + r.id + "/deliver", {});
          close();
          await ledger();
        });
      }
      detail();
    }),
  );
}
const grantKey = "clainova.grant." + link;
let demoPin = "";
let verificationTimer;
let verifiedToken = sessionStorage.getItem(grantKey);
let justCollected = false;

function verificationStep({ requested, validFor }, demo, channels) {
  const hint = validFor
    ? demo
      ? "Enter the six-digit code. If it is not shown, request another."
      : "Enter the six-digit code from your latest message."
    : requested
      ? "Request a new code to continue."
      : demo
        ? "Get a six-digit code."
        : "Request a six-digit code for the number on the invitation.";
  let contents =
    '<div class="step"><h3>' + (demo ? "Verify with a code" : "Verify your phone number") + '</h3><p class="helper" id="codeHint">' +
    hint + "</p>";
  if (validFor) {
    contents += '<div id="codeEntry">';
    if (demoPin)
      contents += '<div class="inbox"><span class="inbox-label">' +
        (local ? "Rehearsal inbox" : "Shown here instead of an SMS") + '</span><p class="bubble">Your Clainova code is <strong id="demoPin">' +
        esc(demoPin) + "</strong>. Don’t share it with anyone.</p></div>";
    contents += '<form id="verify"><div class="field"><label for="pin">Verification code</label>' +
      '<input id="pin" class="otp" aria-describedby="codeHint" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="······" required></div>' +
      '<button class="primary">Verify code</button></form></div>';
  }
  return contents + '<div class="actions">' +
    action("getCode", requested ? "Request another code" : "Get verification code", !validFor) +
    (channels?.whatsapp ? action("getCodeWa", "Send it by WhatsApp") : "") +
    (channels?.telegram
      ? '<a class="secondary" id="getCodeTg" target="_blank" rel="noreferrer" href="' + esc(channels.telegram) + '">Get it on Telegram</a>'
      : "") +
    "</div>" +
    (channels?.telegram
      ? '<p class="formnote">On Telegram, share your number with the bot. It sends the code only if the number matches this invitation.</p>'
      : "") +
    "</div>";
}

function startVerificationTimer({ validFor, retryIn }) {
  const button = el("#getCode");
  const label = button.textContent;
  const started = Date.now();
  function update() {
    const elapsed = Math.floor((Date.now() - started) / 1000);
    const wait = Math.max(0, retryIn - elapsed);
    button.disabled = wait > 0 || Boolean(button.dataset.busy);
    button.textContent = wait ? "Resend in " + wait + "s" : label;
    const entry = el("#codeEntry");
    if (entry && elapsed >= validFor) {
      const moveFocus = entry.contains(document.activeElement);
      entry.remove();
      demoPin = "";
      el("#codeHint").textContent = "Your code expired. Request a new one to continue.";
      if (moveFocus) button.focus();
    }
    if (wait || elapsed < validFor)
      verificationTimer = setTimeout(update, 1000);
  }
  update();
}

// What QoreChain did in this collection, in plain words, with the proof link.
function onChain(r) {
  if (local) return ""; // rehearsal never touches the chain
  const fact = r.evidence?.collection;
  const link = fact?.native
    ? ' <a target="_blank" rel="noreferrer" href="https://explore.qore.network/tx/' + esc(fact.native) + '">See it on Diana</a>'
    : "";
  const lane = fact && !fact.crossVm
    ? "Collected inside a one-transaction EVM window that QoreX opened with your ML-DSA-87 key."
    : "Collected in one hybrid-signed MsgCrossVMCall: no EVM window, no classical-only transaction.";
  return (
    '<section class="step"><h3>What QoreChain just did</h3><ol class="notes">' +
    "<li><strong>Your key</strong><span>This wallet’s ML-DSA-87 key is registered and proven on Diana.</span></li>" +
    "<li><strong>The checks</strong><span>The escrow asked pqcKeyStatus (0x0a02) about your key and pqcVerify (0x0a01) about the attestation before paying you.</span></li>" +
    "<li><strong>The collection</strong><span>" + lane + link + "</span></li>" +
    "<li><strong>Next, from this wallet</strong><span>Swap a little fUSD for fees in QoreChain’s own pool, seal a note with ML-KEM-1024, and send it on.</span></li>" +
    "</ol></section>"
  );
}
// The last public facts this device saw about its wallet, for the offline
// screen: the address, a balance with its time, and the latest receipt. No
// phone number, link or key is kept here.
const LAST = "clainova-wallet-last";
function remember(fields) {
  try {
    const prev = JSON.parse(localStorage.getItem(LAST) || "{}");
    const next = prev.address && fields.address && prev.address !== fields.address ? fields : { ...prev, ...fields };
    localStorage.setItem(LAST, JSON.stringify(next));
  } catch {}
}
function remembered() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST) || "null");
    return last && /^0x[0-9a-fA-F]{40}$/.test(last.address || "") ? last : null;
  } catch {
    return null;
  }
}
function offlineWallet() {
  const last = remembered();
  if (!last) return "";
  const when = (t) => new Date(t).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
  return (
    '<section class="step offline-wallet"><h3>Your wallet on this device</h3>' +
    summary([
      ["Address", last.address],
      ...(last.balance != null ? [["Last balance", money(Number(last.balance)) + " test fUSD · " + when(last.balanceAt)]] : []),
      ...(last.receipt
        ? [["Last payment received", money(Number(last.receipt.amount)) + " test fUSD" + (last.receipt.at ? " · " + when(last.receipt.at * 1000) : "")]]
        : []),
      ...(last.receipt?.tx ? [["Transaction", last.receipt.tx.slice(0, 10) + "…" + last.receipt.tx.slice(-8)]] : []),
    ]) +
    '<div class="actions">' + action("copyOffline", "Copy address") + "</div>" +
    '<p class="formnote">These are the last figures this device saw. Your funds are on QoreChain, not on this phone, so they are safe while you are offline.</p></section>'
  );
}
async function collect() {
  const r = await invite("");
  clearTimeout(verificationTimer);
  const label = state(r);
  if (r.state === "collected") {
    const celebrate = justCollected;
    justCollected = false;
    main(
      title(
        "Payment collected.",
        "The payment belongs to the wallet on this receipt.",
      ) +
        layout(
          "<h2>Collection receipt</h2>" +
            summary([
              ["Received", r.vestSeconds ? money(r.paid || 0) + " of " + money(r.amount) + " test " + symbol(r) + " so far" : money(r.amount) + " test " + symbol(r)],
              ["Wallet", short(r.destination)],
              ...(r.payTo && r.payTo !== r.destination ? [["Paid into", short(r.payTo)]] : []),
              [
                "Since invitation opened",
                r.opened && r.ended
                  ? r.ended - r.opened + " seconds"
                  : "Unavailable",
              ],
            ]) +
            walletBox() +
            (r.vestSeconds && (r.paid || 0) < r.amount
              ? '<div class="step"><h3>Your stream</h3><p class="helper">' +
                money(vestedNow(r, Date.now() / 1000) - (r.paid || 0)) +
                " test " + symbol(r) + " has vested since the last payout. Anyone can trigger a payout; it only ever goes to " +
                short(r.payTo || r.destination) +
                '.</p><div class="actions">' +
                action("withdraw", "Withdraw what has vested") +
                (r.payTo && r.payTo !== r.destination ? action("redirect", "Send future payouts to this wallet") : "") +
                "</div></div>"
              : "") +
            onChain(r) +
            '<div id="pocketCard"></div><div id="follow"></div><div id="notes"></div><div id="pq"></div>',
          receipt(r),
        ),
      "collected",
    );
    if (celebrate) {
      countUp(el("#slipAmount"), r.amount, money, 900);
      stamp(el(".press"));
    }
    bindWallet(collect);
    // Collected into the recipient's Vault (ClainovaPocket): what it holds, today's room, and a send.
    if (!local && r.payTo && r.payTo !== r.destination && wallet.current?.address === r.destination)
      wallet
        .pocket()
        .then((p) => {
          if (!p.exists || p.address !== r.payTo) return;
          el("#pocketCard").innerHTML =
            '<div class="step"><h3>Your Vault</h3>' +
            summary([
              ["Holds", money(Number(p.balance)) + " test fUSD"],
              ["Daily limit", money(Number(p.limit)) + " test fUSD"],
              ["Left today", money(Number(p.left)) + " test fUSD"],
              ["Address", short(p.address)],
            ]) +
            '<form class="formstack" id="pocketOut"><div class="field"><label for="pTo">Send to</label><input required id="pTo" placeholder="0x…"></div><div class="field"><label for="pAmount">Amount in test fUSD</label><input id="pAmount" required inputmode="decimal" value="1"></div><button class="primary">Send from Vault</button></form></div>';
          on("#pocketOut", "submit", async () => {
            const to = el("#pTo").value.trim(),
              value = el("#pAmount").value.trim();
            if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw Error("Enter a full 0x address.");
            if (!/^\d{1,5}(\.\d{1,6})?$/.test(value) || Number(value) <= 0) throw Error("Enter an amount above zero.");
            const units = BigInt(Math.round(Number(value) * 1e6));
            if (units > p.left) throw Error("That is over what is left of today’s limit (" + money(Number(p.left)) + " test fUSD).");
            const tx = await wallet.pocketSend(to, units);
            status("Sent from your Vault. Transaction " + tx.hash.slice(0, 10) + "…", 9000);
            await collect();
          });
        })
        .catch(() => {});
    click("#redirect", async () => {
      if (!wallet.current || wallet.current.address !== r.destination) throw Error("Unlock the wallet that collected this payment first.");
      await wallet.redirect(r, r.destination);
      status("Future payouts now go to this wallet.", 8000);
      await collect();
    });
    click("#withdraw", async () => {
      if (!wallet.current) throw Error("Unlock your wallet above first.");
      await wallet.withdraw(r);
      status("Paid out what has vested to " + short(r.payTo || r.destination) + ".", 8000);
      await collect();
    });
    postQuantum(r);
    if (!local && r.destination)
      remember({ address: r.destination, receipt: { amount: String(r.amount), tx: r.evidence?.collection?.native || null, at: r.ended || null } });
    sealedNotes(
      r,
      "recipient",
      (envelope) => invite("note", { envelope }),
      () => invite(),
    ).catch((err) => console.warn("Sealed notes unavailable:", err?.message));
    if (wallet.current?.address === r.destination && symbol(r) === "fUSD" && (!r.payTo || r.payTo === r.destination)) {
      const balance = await wallet.balance();
      if (!local) remember({ address: r.destination, balance: String(balance), balanceAt: Date.now() });
      el("#follow").innerHTML =
        '<div class="step"><h3>Send from this wallet</h3><p class="helper">Available · ' +
        money(balance) +
        ' test fUSD</p><form class="formstack" id="out"><div class="field"><label for="to">Destination wallet</label><input required id="to" placeholder="0x…"></div><div class="field"><label for="outAmount">Amount in test fUSD</label><input id="outAmount" required inputmode="decimal" value="1"></div><button class="primary">Review transfer</button></form></div>';
      on("#out", "submit", async () => {
        const dest = el("#to").value.trim(),
          value = el("#outAmount").value.trim(),
          units = Math.round(Number(value) * 1e6);
        // Catch an amount the wallet can't cover before anything is signed.
        if (!/^\d+(\.\d{1,6})?$/.test(value) || units <= 0 || units > Number(balance)) {
          el("#outAmount").setAttribute("aria-invalid", "true");
          el("#outAmount").focus();
          status("Enter an amount up to " + money(balance) + " test fUSD.");
          return;
        }
        el("#outAmount").removeAttribute("aria-invalid");
        modal(
          "Confirm transfer",
          summary([
            ["To", dest],
            ["Amount", value + " test fUSD"],
            ["Network", cfg.mode],
          ]) + action("confirmTransfer", "Send transfer", true),
        );
        click("#confirmTransfer", async () => {
          const tx = await wallet.send(dest, value);
          if (!local)
            await invite("evidence", { kind: "transfer", hash: tx.hash });
          close();
          await collect();
          status("Transfer confirmed.", 6000);
        });
      });
      // Fees from the payment itself: a recipient who keeps 0.01 fUSD as QOR
      // no longer depends on the sponsor for later transactions.
      if (!local && !wallet.external && balance >= 10000) {
        const gas = Number(await wallet.gas()) / 1e18;
        // The swap's own fee is 0.08 test QOR. Right after collecting, the
        // sponsor's grant still covers it, so this step comes before sending.
        const enough = gas >= 0.082,
          covered = gas >= 0.5;
        el("#follow").insertAdjacentHTML(
          "afterbegin",
          '<div class="step" id="feeStep"><h3>Pay your own fees</h3><p class="helper">This wallet holds ' +
            gas.toFixed(2) +
            (covered
              ? " test QOR, enough to pay its own fees for many transactions.</p></div>"
              : " test QOR for fees. Swap 0.01 test fUSD for about " +
            "1 test QOR in QoreChain’s fUSD/QOR pool, and it pays its own fees from then on. One post-quantum transaction, with a 3% price limit." +
                (enough ? "" : " The swap itself needs 0.08 test QOR, which this wallet no longer has.") +
                "</p>" +
                (enough ? action("swapFees", "Swap 0.01 fUSD for fees") : "") +
                "</div>"),
        );
        click("#swapFees", async () => {
          const { hash } = await wallet.swapForFees();
          await collect();
          status(
            "Swapped. This wallet now pays its own fees. Transaction " + hash.slice(0, 10) + "…",
            8000,
          );
        });
      }
      if (!local && !wallet.external) await recoveryCard();
    }
    return;
  }
  if (label === "Expired" || r.state === "refunded" || r.state === "draft") {
    main(
      title(
        label + ".",
        label === "Expired"
          ? "The organiser can now recover the funds."
          : r.state === "refunded"
            ? "The funds were returned to the sender."
            : "The sender still needs to fund this payment.",
      ) + receipt(r),
      "closed",
    );
    return;
  }
  const token = verifiedToken;
  const stage = !token ? 0 : wallet.current ? 2 : 1;
  const rail =
    '<ol class="rail" aria-label="Collection steps">' +
    ["Verify number", "Set up wallet", "Collect"]
      .map((name, i) =>
        i < stage
          ? '<li class="done">' + checkIcon + name + '<span class="visually-hidden"> (complete)</span></li>'
          : "<li" + (i === stage ? ' aria-current="step"' : "") + ">" + name + "</li>",
      )
      .join("") +
    "</ol>";
  let contents =
    rail +
    '<h1>A payment for you.</h1><p class="helper claim-intro">' +
    (r.demo && !r.texted
      ? "This is a public demo payment. The code appears on this page instead of going to a phone. Everything else is the real flow on Diana."
      : r.texted
        ? "A demo payment, texted to your number. Your code comes by text too; everything else is the real flow on Diana."
        : "Verify your number and collect into your own wallet.") +
    "</p>";
  if (!token) {
    contents += verificationStep(r.verification, r.demo && !r.texted, r.channels);
  } else {
    contents +=
      '<div class="step"><p class="confirmed">' +
      checkIcon +
      (r.demo && !r.texted ? "Code verified" : "Number verified · " + esc(r.mask)) +
      "</p>" +
      walletBox();
    if (wallet.current)
      contents +=
        (!local
          ? '<p class="code">' +
            wallet.qor() +
            '</p><p class="helper">Your key is registered the first time. Collecting is then one transaction signed with it, so no window is opened. ' +
            (cfg.sponsored
              ? "Clainova sends this wallet the test QOR for these fees when you collect.</p>"
              : 'Registration costs 0.05 test QOR and collecting about 0.14.</p><div class="actions"><a href="https://dashboard.qorechain.io/faucet" target="_blank" rel="noreferrer">Get test QOR from the faucet</a></div>')
          : "") +
        '<div class="actions">' +
        action("claim", "Collect " + money(r.vestSeconds ? vestedNow(r, Date.now() / 1000) : r.amount) + " test " + symbol(r) + (r.vestSeconds ? " now" : ""), true) +
        "</div>";
    contents +=
      '<div class="actions"><button type="button" id="again" class="secondary quiet">Verify number again</button></div></div>';
  }
  main(
    `<div class="claim-layout">${receipt(r)}<section class="formside claim-sheet">${contents}</section></div>`,
    "claim",
  );
  if (!token) {
    startVerificationTimer(r.verification);
    el("#pin")?.focus({ preventScroll: true });
  }
  click("#getCode", async () => {
    demoPin = "";
    try {
      const response = await invite("code", {});
      demoPin = response.localCode || response.pageCode;
    } finally {
      await collect();
    }
  });
  click("#getCodeWa", async () => {
    try {
      await invite("code", { via: "whatsapp" });
    } finally {
      await collect();
    }
  });
  // After Telegram, come back to the page ready to type the code.
  el("#getCodeTg")?.addEventListener("click", () => {
    setTimeout(() => collect().catch(() => {}), 4000);
  });
  on("#verify", "submit", async () => {
    try {
      const { token } = await invite("verify", { code: el("#pin").value });
      verifiedToken = token;
      sessionStorage.setItem(grantKey, token);
      demoPin = "";
    } finally {
      await collect();
    }
  });
  bindWallet(collect);
  click("#again", async () => {
    verifiedToken = "";
    sessionStorage.removeItem(grantKey);
    demoPin = "";
    await collect();
  });
  click("#claim", async () => {
    modal(
      "Approve collection",
      summary([
        ["Receive", money(r.vestSeconds ? vestedNow(r, Date.now() / 1000) : r.amount) + " test " + symbol(r) + (r.vestSeconds ? " now, the rest as it vests over " + r.vestSeconds / 86400 + " days" : "")],
        ["Wallet", short(wallet.current.address)],
        ["Network", cfg.mode],
        [
          "Fees",
          local
            ? "No network fees"
            : "About 0.15 test QOR" + (cfg.sponsored ? ", sent to you first" : ""),
        ],
      ]) +
        ((cfg.version || 3) >= 5
          ? (["0x0000000000000000000000000000000000000000", "0x02292293c13880a26242690eb70a0e42b8e91c28"].includes(String(r.asset).toLowerCase())
              ? '<label class="check-row"><input type="checkbox" id="stable"> Receive it as test fUSD, swapped in QoreChain’s own pool in the same transaction (at most 3% below the quote)</label>'
              : "") +
            (symbol(r) === "fUSD"
              ? '<label class="check-row"><input type="checkbox" id="pocket"> Keep it in my Vault, with at most <input id="pocketLimit" class="inline-amount" inputmode="decimal" value="5" aria-label="Daily limit in test fUSD"> test fUSD a day</label><p class="helper">A Vault is a small contract only your post-quantum key can spend from, within its daily limit. A stolen phone or password can then lose at most that much a day.</p>'
              : "") +
            '<details class="payment-options"><summary>Collect into another address</summary><div class="field"><label for="payTo">Payout address <span class="optional">(optional)</span></label><input id="payTo" autocomplete="off" placeholder="0x… such as your Vault"><span class="helper">Your own post-quantum signature names this address, so nobody can change it. Leave it empty to collect into this wallet.</span></div></details>'
          : "") +
        action("approve", "Approve and collect", true),
    );
    click("#approve", async () => {
      if (!local)
      {
        const destination = wallet.current.address;
        await invite("observe", { token, destination });
        if (cfg.sponsored && (await wallet.gas()) < ENOUGH_GAS) {
          status("Sending test QOR for your setup fees…");
          await invite("sponsor", { token, destination });
          await wallet.waitForGas(1n);
        }
      }
      await wallet.prepare();
      const a = await invite("attest", {
        token,
        destination: wallet.current.address,
      });
      if (local)
        await invite("settle", {
          ...a,
          token,
          proof: await wallet.sign(a.payload),
        });
      else {
        if ((cfg.version || 3) >= 4) {
          a.secret = linkSecret();
          if (!a.secret) throw Error("This link is missing its end. Open the full link from your text message.");
        }
        a.receive = r.vestSeconds ? vestedNow(r, Date.now() / 1000) : r.amount;
        a.stable = !!el("#stable")?.checked;
        if (el("#pocket")?.checked) {
          const limit = el("#pocketLimit").value.trim();
          if (!/^\d{1,5}(\.\d{1,6})?$/.test(limit) || Number(limit) <= 0) throw Error("Enter a daily limit above zero.");
          a.pocketLimit = BigInt(Math.round(Number(limit) * 1e6));
        }
        const payTo = el("#payTo")?.value.trim();
        if (payTo) {
          if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw Error("Enter a full 0x address, or leave the payout address empty.");
          a.payTo = payTo;
        }
        const tx = await wallet.claim(r, a);
        await invite("settle", {});
        await invite("evidence", { kind: "collection", hash: tx.hash });
      }
      close();
      sessionStorage.removeItem(grantKey);
      verifiedToken = "";
      justCollected = true;
      await collect();
    });
  });
}
function tryDemo() {
  if (!cfg.demo)
    return main(
      title("Not available here.", "This server has no public test payments."),
      "try",
    );
  main(
    title(
      "Try Clainova on QoreChain.",
      cfg.demoSend
        ? "Send a payment as the organiser, then collect it as the recipient. You need no phone, no extension and no QOR."
        : "1 test fUSD is waiting in the escrow on Diana. You need no phone, no extension and no QOR.",
    ) +
      '<div class="copy"><p>Every step is a real transaction on Diana, QoreChain’s testnet, and at the end your browser asks the chain’s post-quantum checks itself. A normal recipient gets a code by SMS. Here the code is shown on the page. Test tokens have no cash value.</p><div class="actions">' +
      (cfg.demoSend
        ? '<a class="button" href="/try/send">Send, then collect</a>'
        : "") +
      // "Only collect" needs a pre-funded payment; a new server has none.
      (!cfg.demoSend || cfg.demoPool > 0
        ? action("take", cfg.demoSend ? "Only collect" : "Take a test payment", !cfg.demoSend)
        : "") +
      '<a class="secondary" href="/try/steal">Try to steal a wallet</a>' +
      '</div><p class="formnote link-row"><a href="/judges">Every claim, and how to check it</a><a href="/pilot">See real people’s payments</a></p></div>',
    "try",
  );
  click("#take", async () => {
    const { link } = await api("/api/try", {});
    location.href = "/c/" + link;
  });
}
// ------------------------------------------------------------ for judges
// /judges: each claim Clainova makes, what backs it, and where to check it.
// "Checked now" rows are read as the page loads (this server, Diana or GitHub);
// "On file" rows come from records in the repository, each with its command.
const REPO = "https://github.com/darkfallX/Clainova";
async function judges() {
  const intro = title("For judges.", "Every claim Clainova makes, what backs it, and how to check it yourself. “Checked now” is read from Diana or this server as the page loads; “On file” is a record in the repository with the command that rebuilds it.");
  main(intro + '<p class="helper">Reading the answers…</p>', "judges");
  const [health, watch, bait, facts, stats] = await Promise.all([
    api("/api/health").catch(() => null),
    api("/api/watch").catch(() => null),
    api("/api/bait").catch(() => null),
    api("/api/judges").catch(() => null),
    api("/api/stats").catch(() => null),
  ]);
  const st = stats;
  const mins = (s) => (s == null ? "" : s < 90 ? Math.round(s) + " seconds" : s < 5400 ? Math.round(s / 60) + " minutes" : Math.round(s / 3600) + " hours");
  const rv = facts?.reverify,
    cosigner = facts?.cosigner;
  const w = watch?.checks?.[0],
    log = bait?.log;
  const pq = rv?.sections?.["pqcVerify (0x0a01) against FIPS 204 cases"];
  const link = (href, text, external) => '<a href="' + esc(href) + '"' + (external ? ' target="_blank" rel="noreferrer"' : "") + ">" + text + "</a>";
  const row = (claim, live, evidence, check) =>
    '<li class="judge-row"><div><span class="tag ' + (live ? "tag-live" : "tag-recorded") + '">' + (live ? "Checked now" : "On file") + "</span><strong>" + claim + "</strong></div><p>" + evidence + '</p><p class="formnote">' + check + "</p></li>";
  const second = health?.secondVerifier === "in-process" ? "in the web server’s own process" : health?.secondVerifier || "separately";
  const rows = [
    row("Pay someone by phone number before they have a wallet; they collect it on QoreChain in about two minutes.", true,
      "Both sides run on Diana in your browser: the organiser funds the escrow, the recipient makes a wallet, proves the number with a code and collects.",
      link("/try/send", "Send, then collect") + " · no phone, extension or QOR needed"),
    row("Every transaction a Clainova wallet sends is ML-DSA-87 hybrid-signed, and QoreChain’s own inspector grades it post-quantum.", false,
      (rv ? rv.transactions.hybridSigned + " of the " + rv.transactions.native + " native transactions on record carry an ML-DSA-87 signature; the others register keys, which is classical by design. " : "") +
        "After you collect, the receipt shows QoreSign’s grade of your funding and collection, beside an ordinary EVM transaction graded classical.",
      link(REPO + "/blob/main/scripts/reverify.mjs", "scripts/reverify.mjs", true) + " re-reads every recorded transaction"),
    row("The escrow contract itself checks ML-DSA-87: the verifiers’ attestations and the recipient’s own signature, with pqcVerify (0x0a01) and pqcKeyStatus (0x0a02).", true,
      // The section's last check compares the reference library itself, so it is not a case.
      (pq && !pq.failed ? pq.passed - 1 + " FIPS 204 cases, valid and broken, answered by pqcVerify the way the reference library answers them. " : "") +
        "Four buttons ask the live contract to pay with something forged and show Diana’s refusal word for word.",
      link("/try/steal", "Attack the contract’s checks")),
    row("A claim needs two verifier keys, signed in two separate places.", !!health,
      "On chain the escrow needs 2 of 2. Now the first key signs in " + esc(health?.verifier || "a separate process") + " and the second " + esc(second) + "." +
        (cosigner ? " The second key’s host has signed " + cosigner.attestations + " attestation" + (cosigner.attestations === 1 ? "" : "s") + " since it started, each one listed publicly." : ""),
      (cfg.cosignerLog ? link(cfg.cosignerLog, "The second key’s public log", true) + " · " : "") + link(REPO + "/blob/main/cosigner/server.mjs", "what it checks before signing", true)),
    row("A stolen secp256k1 key cannot move a QoreChain account’s money.", !!log,
      log
        ? "Three wallets’ classical keys are published. Since " + esc(new Date(log.since * 1000).toLocaleDateString("en", { dateStyle: "medium" })) + ": " + log.rounds + " attack rounds, " + log.attempts + " attacks, " + log.accepted + " accepted, " + (log.balanceChanged ? log.balanceChanged + " balance changes." : "no balance moved.") +
          (log.sameKey ? " The same key on Ethereum Sepolia was accepted " + log.sameKey.accepted + " times." : "")
        : "Three wallets’ classical keys are published and attacked every hour.",
      link("/try/steal", "Try it yourself") + " · " + link(log?.page || REPO, "every round on GitHub", true)),
    row("The escrow always holds what it owes, in every asset.", !!w,
      w ? "Checked " + esc(date(w.at)) + ": " + w.payments + " payments (" + w.open + " open, " + w.collected + " collected), covered in all " + (w.assets?.length || 1) + " assets. Payments are found from the chain, not from this server’s database." : "An hourly watchtower compares what the escrow owes with what it holds.",
      link("/api/watch", "The watchtower’s answer") + " · " + link(REPO + "/blob/main/server/watch.mjs", "how it finds payments", true)),
    row("Phone numbers never appear on chain, yet an organiser can prove to an auditor which number each payment was for.", true,
      "Each payment stores only a salted commitment. The organiser signs in with QoreChain, signs the numbers with the account’s ML-DSA-87 key and seals them with ML-KEM-1024 to the auditor’s key; the auditor’s browser checks every line on Diana.",
      link("/proof/0x2F3AF6B4BAccf904Ea23F2600f8f1E10b221F6Ec", "A payout proof page") + " · after you send on /try/send, yours is linked from the receipt"),
    row("The code on Diana is the code in this repository.", false,
      rv ? "Last full re-check " + esc(new Date(rv.at).toLocaleDateString("en", { dateStyle: "medium" })) + ": " + rv.passed + " checks passed, " + rv.failed + " failed, including every deployed contract against a fresh build of its source." : "Every deployed contract is rebuilt from source and compared.",
      "<code>node scripts/reverify.mjs</code> · runs daily in " + link(REPO + "/actions/workflows/reverify.yml", "GitHub Actions", true)),
    row("Six QCAI audits, every finding answered.", false, "65, 85, 75, 75 and 72 out of 100 for the escrow from v1 to V5, and 75 for the Vault, with the fix or the reason for each finding.", link(REPO + "/blob/main/docs/AUDIT.md", "docs/AUDIT.md", true)),
    row("Tested as if money depends on it.", false, "298 Hardhat contract tests with real ML-DSA-87 signatures; 107 deliberately broken contracts all fail them; Foundry fuzz and invariant tests; SMTChecker and Halmos proofs.", link(REPO + "/blob/main/docs/TECHNICAL.md#validate", "How to run them", true)),
    row("How people actually collect, measured from the chain.", !!st,
      st
        ? "On the live V5 escrow: " + st.funded + " payments funded by " + st.senders + " account" + (st.senders === 1 ? "" : "s") + "; " + st.collected + " collected (" + (st.funded ? Math.round((100 * st.collected) / st.funded) : 0) + "%) by " + st.collectors + " different wallet" + (st.collectors === 1 ? "" : "s") + ", " + st.refunded + " refunded, " + st.open + " still open. " +
          (st.medianSecondsToCollect != null ? "Median time from funding to collection: " + mins(st.medianSecondsToCollect) + ". " : "") +
          st.collectedPostQuantum + " of the " + st.collected + " collections were hybrid ML-DSA-87 transactions. " +
          (st.lists ? st.lists + " bulk list" + (st.lists === 1 ? "" : "s") + ", " + st.listsFixedOnChain + " fixed on chain by a signed fingerprint. " : "") +
          "Most of these are test runs and judges trying the demo, not real users."
        : "Counts of payments funded, collected and refunded, read from Diana.",
      link("/api/stats", "The numbers as JSON") + " · " + link(REPO + "/blob/main/server/payout.mjs", "how they are counted", true)),
    row("Real people used it, and the numbers are honest.", false, "An outside test with real SMS on real phones; who collected and who did not is rebuilt from Diana alone.", link("/pilot", "The outside test")),
  ];
  main(
    intro +
      '<ol class="judge-list">' + rows.join("") + "</ol>" +
      '<p class="formnote">Re-check everything at once, read-only: <code>node scripts/reverify.mjs</code> in a clone of ' + link(REPO, "the repository", true) + ".</p>",
    "judges",
  );
  stagger([...document.querySelectorAll(".judge-row")]);
}
// The assistant's page: pay by text from the organiser's wallet, within the
// daily limit QoreChain enforces for this assistant key.
const ASSIST = "clainova.assistant";
async function assist() {
  el(".bar nav").hidden = true;
  const fromLink = new URLSearchParams(location.hash.slice(1));
  if (fromLink.get("k")) {
    try {
      localStorage.setItem(ASSIST, JSON.stringify({ k: fromLink.get("k"), p: fromLink.get("p"), a: fromLink.get("a") }));
    } catch {}
    history.replaceState(null, "", "/assist");
  }
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(ASSIST) || "null");
  } catch {}
  if (!saved?.k)
    return main(
      title("Assistant", "Open the assistant link your organiser sent you. It lets you pay people from the organiser’s wallet, up to a daily limit QoreChain enforces."),
      "assist",
    );
  const [{ Wallet, getBytes }, tools] = await Promise.all([import("ethers"), import("./assistant.js")]);
  const key = new Wallet("0x" + saved.k.replace(/^0x/, ""));
  const who = { pass: saved.p, account: saved.a, assistant: key.address };
  const s = await api("/api/assist/status", who);
  const sent = [];
  function draw() {
    main(
      title("Pay by text.", "You pay on behalf of the organiser, from their wallet. QoreChain refuses any payment over the daily limit.") +
        summary([
          ["Organiser wallet", short(s.account)],
          ["Daily limit", money(s.cap) + " test fUSD"],
          ...(s.budget != null ? [["Left in the organiser’s budget", money(s.budget) + " test fUSD"]] : []),
          ["Key valid until", new Date(s.expiry * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })],
          ...(s.label ? [["Key name", s.label]] : []),
        ]) +
        '<form id="assistForm" class="formstack copy" novalidate><div class="field"><label for="aPhone">Recipient mobile number</label><input id="aPhone" type="tel" required autocomplete="off" placeholder="+234 801 234 5678" aria-describedby="aPhoneHelp"><span class="helper" id="aPhoneHelp">Include the country code, starting with +.</span></div><div class="field"><label for="aAmount">Amount</label><div class="group"><input id="aAmount" required inputmode="decimal" maxlength="12" placeholder="0.00"><span class="unit">test fUSD</span></div></div><div class="field"><label for="aNote">Note <span class="optional">(optional)</span></label><input id="aNote" maxlength="80"></div><button class="primary wide">Pay and send the text</button></form>' +
        (sent.length
          ? '<section class="step"><h3>Paid from this device</h3><ol class="notes">' +
            sent.map((x) => "<li><strong>" + esc(x.phone) + " · " + esc(x.amount) + " test fUSD</strong><span>" + esc(x.when) + "</span></li>").join("") +
            "</ol></section>"
          : "") +
        '<p class="formnote">Anyone with this device and link can pay up to the limit. <button type="button" class="linkish" id="forget">Remove the key from this device</button></p>',
      "assist",
    );
    click("#forget", async () => {
      localStorage.removeItem(ASSIST);
      location.reload();
    });
    on("#assistForm", "submit", async () => {
      const entered = el("#aPhone").value.replace(/[\s()-]/g, "");
      const amount = el("#aAmount").value.trim();
      const { parsePhoneNumberFromString } = await import("libphonenumber-js/mobile");
      const parsed = parsePhoneNumberFromString(entered);
      if (!parsed?.isValid()) throw Error("Enter a mobile number with its country code, such as +234 801 234 5678.");
      if (!/^\d{1,5}(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) throw Error("Enter an amount such as 5 or 2.5.");
      status("Creating the invitation…");
      const { row, nonce } = await api("/api/assist/payments", {
        ...who,
        payment: { phone: parsed.number, amount, note: el("#aNote").value, seconds: 604800, requestKey: crypto.randomUUID() },
      });
      status("Signing with the assistant key…");
      const data = tools.fundData({ salt: row.salt, amount: BigInt(row.amount), expiry: BigInt(row.expiry), secretCommit: row.secretCommit });
      const digest = tools.evmDigest({ account: who.account, assistant: who.assistant, to: cfg.contract, data, nonce: BigInt(nonce) });
      const signature = await key.signMessage(getBytes(digest));
      status("Paying from the organiser’s wallet on QoreChain…");
      await api("/api/assist/fund", { ...who, id: row.id, nonce, signature });
      sent.unshift({ phone: parsed.number, amount, when: new Date().toLocaleTimeString() });
      Object.assign(s, await api("/api/assist/status", who));
      draw();
      status("Paid. " + parsed.number + " gets a text to collect " + amount + " test fUSD.", 9000);
    });
  }
  draw();
}
// Real people, real texts: the outside test, read from the record that
// scripts/pilot-report.mjs rebuilt from Diana. No phone numbers.
async function pilot() {
  const p = await api("/api/pilot");
  const s = p.summary;
  const when = (t) => new Date(t).toUTCString().slice(5, 22) + " UTC";
  const took = (sec) => (sec < 3600 ? Math.round(sec / 60) + " min" : (sec / 3600).toFixed(1) + " h");
  const anchor = (href, text) => '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + "</a>";
  main(
    title(
      "Real people, real texts.",
      "On 28 November 2026 the builder sent test payments to friends’ phones as ordinary SMS. This is what QoreChain’s Diana testnet recorded.",
    ) +
      summary([
        ["Invitations sent by SMS", String(s.funded)],
        ["Collected, into brand-new wallets", s.collected + " of " + s.funded],
        ["Not collected", s.notCollected + ", still locked until the sender can take them back"],
      ]) +
      '<section class="step"><h3>Every payment</h3><ol class="notes">' +
      [...p.payments]
        .sort((a, b) => Number(!!b.collected) - Number(!!a.collected))
        .map(
          (x) =>
            "<li><strong>" + esc(x.reference) + " · " + (x.collected ? "Collected in " + took(x.secondsFundedToCollected) : "Not collected") + "</strong><span>Sent " +
            esc(when(x.funded.time)) + " · " + anchor("https://explore.qore.network/tx/" + x.funded.hash, "funding") +
            (x.collected ? " · collected " + esc(when(x.collected.time)) + " · " + anchor("https://explore.qore.network/tx/" + x.collected.hash, "collection") : " · back to the sender from " + esc(x.expires.slice(0, 10))) +
            "</span></li>",
        )
        .join("") +
      '</ol><p class="formnote">Switch the explorer to Testnet to open the links. Rebuilt from Diana alone by scripts/pilot-report.mjs; rerun it with --check.</p></section>',
    "try",
  );
}
// Public bait wallets: their classical keys are published, and the page shows
// Diana refusing every transaction made with that key alone.
// Forged payouts the steal page asks the escrow to make, read-only.
const PROBES = [
  ["bitflip", "One flipped bit", "A wallet with a proven ML-DSA-87 key presents a real verifier attestation with one of its 4,627 bytes changed. pqcVerify (0x0a01) decides."],
  ["classical", "No post-quantum key", "A perfectly valid attestation, presented by an ordinary account with only a classical key. pqcKeyStatus (0x0a02) decides."],
  ["replay", "Replayed guardian signature", "The guardian’s real ML-DSA-87 freeze signature, already used on Diana, sent again. Each guardian signature works once."],
  ["secret", "Wrong link secret", "A wallet with a proven key, a valid attestation and its own signature, but not the secret from the invitation link. The escrow checks it against the commitment stored at funding."],
];
// ------------------------------------------------------------ payout proof
// /proof/0x…: every payment an account funded, read from Diana alone. Its owner
// can sign in with QoreChain and seal, for one auditor, which number each
// payment was for; the auditor's browser checks that on Diana. See
// web/payout-proof.js for the format and server/payout.mjs for the index.
const proofAddress = currentPath.match(/^\/proof\/(0x[0-9a-fA-F]{40})$/)?.[1] || null;
// The saved wallet that matches this page's account, if this browser has one;
// for an auditor, the other one. Read from the stored file, without unlocking.
function proofWalletSlot(address) {
  const saved = ["", ".sender"].map((slot) => {
    try {
      const a = JSON.parse(localStorage.getItem("clainova.keystore." + cfg.mode + slot) || "null")?.address;
      return a ? { slot, address: "0x" + String(a).replace(/^0x/, "").toLowerCase() } : null;
    } catch {
      return null;
    }
  }).filter(Boolean);
  const mine = saved.find((w) => w.address === address.toLowerCase());
  const auditing = /[#&]reveal=/.test(location.hash);
  if (auditing) return (saved.find((w) => w.address !== address.toLowerCase()) || mine || { slot: "" }).slot;
  return (mine || { slot: "" }).slot;
}
async function payoutProof() {
  const page = proofAddress;
  if (!cfg.payoutProof) return main(title("Not available here.", "Payout proof needs the V5 escrow on Diana."), "proof");
  main(title("Payout proof.", "Reading every payment from Diana…"), "proof");
  const [lib, ledgerData] = await Promise.all([import("./payout.js"), api("/api/proof/" + page)]);
  const sealed = lib.revealFromHash(location.hash);
  // A proof link pasted into this same tab changes only the #: start over so
  // the right wallet is chosen for the auditor.
  onhashchange = () => /[#&]reveal=/.test(location.hash) && location.reload();
  const mine = (cfg.signedIn || "").toLowerCase() === page.toLowerCase();
  const states = { open: "Open", collected: "Collected", refunded: "Refunded" };
  const amount = (p) => p.amount.replace(/\.0$/, "") + " test " + p.symbol;
  const txLink = (fact, text) =>
    fact
      ? '<a target="_blank" rel="noreferrer" href="https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/' + esc(fact.hash.replace(/^0x/, "")) + '">' + text + "</a>"
      : "";
  const when = (fact) => (fact?.time ? date(fact.time) : "");
  const rows = ledgerData.payments;
  const tiles = ledgerData.totals
    .map(
      (t) =>
        "<div><strong>" + esc(String(+t.funded.toFixed(6))) + "</strong>test " + esc(t.symbol) + " funded in " + t.payments + " payment" + (t.payments === 1 ? "" : "s") +
        '<span class="helper">' + esc(String(+t.paidOut.toFixed(6))) + " paid out · " + esc(String(+t.refunded.toFixed(6))) + " refunded · " + esc(String(+t.open.toFixed(6))) + " open</span></div>",
    )
    .join("");
  const list = rows
    .map(
      (p) =>
        '<div class="entry proof-entry" data-id="' + esc(p.id) + '"><div><strong>' + esc(amount(p)) + "</strong>" +
        '<span class="status ' + statusClass(states[p.state] || "") + '">' + esc(p.expired ? "Expired" : states[p.state] || p.state) + "</span></div>" +
        "<p>" +
        "Funded " + esc(when(p.funded)) + " · " + txLink(p.funded, "transaction") +
        (p.collected ? "<br>Collected " + esc(when(p.collected)) + " by " + esc(short(p.recipient)) + (p.payTo && p.payTo !== p.recipient ? " into " + esc(short(p.payTo)) : "") + " · " + txLink(p.collected, "transaction") : "") +
        (p.vestSeconds ? "<br>Stream over " + Math.round(p.vestSeconds / 86400) + " days, " + esc(p.paid.replace(/\.0$/, "")) + " paid out so far" : "") +
        (p.refunded ? "<br>Refunded " + esc(when(p.refunded)) + " · " + txLink(p.refunded, "transaction") : "") +
        '<br><span class="code">Number: committed as ' + esc(p.phoneCommit.slice(0, 10) + "…" + p.phoneCommit.slice(-6)) + "</span>" +
        '<span class="proof-check" id="check-' + esc(p.id.slice(2, 14)) + '"></span>' +
        "</p></div>",
    )
    .join("");
  // Bulk payouts: each list's fingerprint, recomputed from the funding
  // transaction's own deposits, against the memo that transaction signed.
  const groups = new Map();
  for (const p of rows) if (p.funded?.list) (groups.get(p.funded.hash) || groups.set(p.funded.hash, []).get(p.funded.hash)).push(p);
  const lists = groups.size
    ? '<h3 class="proof-lists-title">Lists paid in one transaction</h3><div class="log">' +
      [...groups.values()]
        .map((ps) => {
          const l = ps[0].funded.list;
          const n = (s) => ps.filter((p) => p.state === s).length;
          return '<div class="entry proof-entry"><div><strong>' + l.count + " people · " + esc(String(+ps.reduce((t, p) => t + Number(p.amount), 0).toFixed(6))) + " test " + esc(ps[0].symbol) + "</strong>" +
            '<span class="status ' + (l.matches ? statusClass("Collected") : statusClass("")) + '">' + (l.matches ? "List fixed on chain" : "No list memo") + "</span></div><p>" +
            "Funded together " + esc(when(ps[0].funded)) + " · " + txLink(ps[0].funded, "transaction") +
            "<br>" + n("collected") + " collected · " + n("open") + " open · " + n("refunded") + " refunded" + (ps.length < l.count ? " · " + (l.count - ps.length) + " not shown" : "") +
            '<br><span class="code">Fingerprint ' + esc(l.fingerprint.slice(0, 10) + "…" + l.fingerprint.slice(-6)) + "</span>" +
            '<span class="helper">' + (l.matches
              ? "Recomputed from this transaction’s own deposits, including each salted phone commitment, and equal to the memo it carries. The memo is inside the bytes QoreChain checked the funder’s ML-DSA-87 signature over, so the list and the money are one signed record."
              : "This transaction’s memo carries no matching fingerprint, so only the payments themselves are on record.") + "</span></p></div>";
        })
        .join("") +
      "</div>"
    : "";
  main(
    title("Payout proof.", "Every payment " + esc(short(page)) + " funded with Clainova, as QoreChain’s Diana testnet records it. Phone numbers stay hidden: each payment carries only a salted commitment to one.") +
      (tiles ? '<div class="stats proof-stats">' + tiles + "</div>" : "") +
      lists +
      '<div class="log">' + (list || '<p class="empty">This account has funded no payment on the V5 escrow.</p>') + "</div>" +
      '<p class="formnote">This page reads only Diana: each line is <span class="code">payments(id)</span> on ClainovaClaimsV5 at ' + esc(short(ledgerData.escrow)) + ", found from the account’s own transactions. Clainova’s database is not used, so it shows the same after a restart.</p>" +
      '<section class="step" id="auditorBox"' + (sealed ? "" : " hidden") + '><h3>A sealed proof for you</h3><p class="helper">Someone sealed a payout proof to a wallet’s ML-KEM-1024 key. If it is yours, unlock it here: your browser opens it and checks every line on Diana itself.</p>' + action("openProof", "Open and check it", true) + "</section>" +
      (sealed
        ? '<p class="formnote"><a href="' + esc(location.pathname) + '">Organiser view</a></p>'
        : '<section class="step"><h3>Prove which number each payment was for</h3>' +
      (mine
        ? '<p class="helper">Signed in with QoreChain as ' + esc(short(page)) + ". Enter the number each payment was for. A tick means it matches the commitment stored on Diana when you funded it.</p><div id=\"revealRows\"></div>" +
          '<form class="formstack" id="sealForm"><div class="field"><label for="auditorAddr">The auditor’s wallet address</label><input id="auditorAddr" required placeholder="0x…" autocomplete="off"><span class="helper">Any Clainova wallet that has collected or paid once has an encryption key on QoreChain. Only that wallet can open the proof.</span></div><button class="primary">Sign and seal for this auditor</button></form><div id="sealedOut"></div>' +
          '<p class="formnote"><button type="button" class="linkish" id="signOut">Sign out</button></p>'
        : '<p class="helper">The account that funded these payments can sign in with QoreChain, using both of its keys, and seal the numbers for an auditor. The proof is signed with the ML-DSA-87 key QoreChain has on record for the account, and nobody else, Clainova included, can read it.</p>' +
          action("siwqIn", "Sign in with QoreChain") +
          '<p class="formnote">Have a proof file instead of a link? <label class="linkish" for="proofFile">Open it</label><input id="proofFile" type="file" accept=".txt,text/plain" hidden></p>') +
      "</section>"),
    "proof",
  );
  stagger([...document.querySelectorAll(".proof-entry")]);

  // ---- the auditor: open the sealed proof and check it on Diana
  async function audit(envelope) {
    if (!wallet.current) {
      modal("Open the proof", '<p class="helper">The proof is sealed to one wallet’s key. Unlock that wallet in this browser.</p>' + walletBox());
      bindWallet(async () => {
        close();
        await audit(envelope);
      });
      return;
    }
    const plain = wallet.openProof(envelope);
    if (!plain) throw Error("This proof was not sealed to this wallet’s key. Unlock the auditor’s wallet instead.");
    status("Checking every line on Diana…");
    const r = await lib.checkOnDiana(plain, ledgerData.escrow, page, wallet.current.address);
    const box = el("#auditorBox");
    box.hidden = false;
    const cov = lib.coverage(r.items, rows.map((p) => p.id));
    const byId = new Map(rows.map((p) => [p.id.toLowerCase(), p]));
    box.innerHTML =
      "<h3>" + (r.ok ? (cov.complete ? "The proof holds" : "The proof holds for " + cov.revealed + " of " + cov.total + " payments") : "The proof does not hold") + "</h3>" +
      '<ol class="notes">' +
      "<li><strong>" + (cov.complete ? '<span class="pq-ok">Covers every payment</span>' : '<span class="pq-bad">' + cov.missing.length + " left out</span>") + "</strong><span>" +
      (cov.complete
        ? "It reveals the number of all " + cov.total + " payment" + (cov.total === 1 ? "" : "s") + " " + esc(short(page)) + " funded, as Diana lists them."
        : "Diana lists " + cov.total + " payments funded by " + esc(short(page)) + "; this proof reveals " + cov.revealed + ". Not included: " +
          cov.missing.map((id) => { const p = byId.get(id); return esc(id.slice(2, 10).toUpperCase()) + (p ? " (" + esc(amount(p)) + ", " + esc(states[p.state] || p.state) + ")" : ""); }).join(", ") + ".") +
      "</span></li>" +
      "<li><strong>" + (r.signed ? '<span class="pq-ok">Signed by the funding account</span>' : '<span class="pq-bad">Signature refused</span>') + "</strong><span>" +
      (r.signed
        ? "QoreChain’s pqcVerify (0x0a01) accepted the ML-DSA-87 signature under the key pqcKeyStatus (0x0a02) reports for " + esc(short(r.statement.sender)) + ", signed " + esc(date(r.statement.at)) + "."
        : esc(r.problems.join(" "))) +
      "</span></li>" +
      r.items
        .map(
          (x) =>
            "<li><strong>" + esc(x.phone === "demo" ? "Sample number (demo payment)" : x.phone) + " · " +
            (x.ok ? '<span class="pq-ok">Matches</span>' : '<span class="pq-bad">Does not match</span>') + "</strong><span>Payment " + esc(x.id.slice(2, 10).toUpperCase()) +
            (x.payment ? ", " + esc(x.payment.state) : ", not found") +
            (x.ok ? ": this number and salt hash to the commitment stored on Diana when " + esc(short(r.statement.sender)) + " funded it." : x.fromSender ? ": the number does not hash to the stored commitment." : ": not funded by this account.") +
            "</span></li>",
        )
        .join("") +
      "</ol>" +
      (r.problems.length && r.signed ? '<p class="helper">' + esc(r.problems.join(" ")) + "</p>" : "") +
      '<p class="formnote">Your browser asked Diana directly. Clainova’s server never saw this proof: it travelled after the # in the link.</p>';
    for (const x of r.items) {
      const mark = el("#check-" + x.id.slice(2, 14));
      if (mark) mark.innerHTML = x.ok ? ' · <span class="pq-ok">Number shown to you: ' + esc(x.phone === "demo" ? "sample number" : x.phone) + "</span>" : ' · <span class="pq-bad">Revealed number does not match</span>';
    }
    status(r.ok ? "Every line holds on Diana." : "Some lines do not hold.", 8000);
  }
  click("#openProof", () => audit(sealed));
  on("#proofFile", "change", async (e) => {
    const text = (await e.target.files[0]?.text())?.trim();
    if (text) await audit(text);
  });

  // ---- the organiser: sign in with QoreChain
  click("#siwqIn", async () => {
    if (!wallet.current) {
      modal("Sign in with QoreChain", '<p class="helper">Unlock the wallet that funded these payments. It signs a sign-in message with its secp256k1 key and its ML-DSA-87 key.</p>' + walletBox());
      bindWallet(async () => {
        close();
        el("#siwqIn")?.click();
      });
      return;
    }
    if (wallet.current.address.toLowerCase() !== page.toLowerCase())
      throw Error("This wallet is " + short(wallet.current.address) + ". Only " + short(page) + ", which funded these payments, can sign in here.");
    const fields = await api("/api/siwq");
    const signed = await wallet.signIn(fields);
    await api("/api/siwq", signed);
    cfg.signedIn = page;
    status("Signed in with QoreChain.", 5000);
    await payoutProof();
  });
  click("#signOut", async () => {
    await api("/api/siwq/out", {});
    cfg.signedIn = null;
    await payoutProof();
  });
  if (!mine || sealed) return;

  // ---- the organiser, signed in: numbers, then sign and seal
  const { salts } = await api("/api/proof/" + page + "/salts");
  const known = {};
  // The organiser's sealed copies on this server, if it still has them.
  if (cfg.session)
    for (const r of (await api("/api/payments").catch(() => ({ rows: [] }))).rows)
      if (r.sealed && wallet.current) {
        const plain = wallet.openForMe(r.sealed);
        if (plain) known[r.id] = JSON.parse(plain).phone;
      }
  el("#revealRows").innerHTML =
    '<div class="reveal-rows">' +
    rows
      .map((p) => {
        // A demo payment commits to the word "demo" in place of a number.
        const demo = lib.phoneCommit("demo", salts[p.id]) === p.phoneCommit;
        const value = demo ? "demo" : known[p.id] || "";
        return (
          '<div class="field reveal-row"><label for="n-' + esc(p.id.slice(2, 14)) + '">' + esc(amount(p)) + " · " + esc(p.id.slice(2, 10).toUpperCase()) + "</label>" +
          '<input id="n-' + esc(p.id.slice(2, 14)) + '" data-id="' + esc(p.id) + '" inputmode="tel" autocomplete="off" placeholder="+234…" value="' + esc(value) + '"' + (demo ? " readonly" : "") + ">" +
          '<span class="helper" id="m-' + esc(p.id.slice(2, 14)) + '"></span></div>'
        );
      })
      .join("") +
    "</div>";
  const commit = Object.fromEntries(rows.map((p) => [p.id, p.phoneCommit]));
  function mark(input) {
    const id = input.dataset.id,
      v = input.value.replace(/[\s()-]/g, "");
    const ok = v && lib.phoneCommit(v, salts[id]) === commit[id];
    input.dataset.ok = ok ? "1" : "";
    el("#m-" + id.slice(2, 14)).innerHTML = !v
      ? "Leave empty to keep this one out of the proof."
      : ok
        ? '<span class="pq-ok">' + (v === "demo" ? "Demo payment: committed to the word “demo”" : "Matches the commitment on Diana") + "</span>"
        : '<span class="pq-bad">Does not match the commitment on Diana</span>';
  }
  document.querySelectorAll(".reveal-row input").forEach((input) => {
    mark(input);
    input.addEventListener("input", () => mark(input));
  });
  on("#sealForm", "submit", async () => {
    if (!wallet.current || wallet.current.address.toLowerCase() !== page.toLowerCase()) throw Error("Unlock the wallet that funded these payments first.");
    let auditor = el("#auditorAddr").value.trim();
    if (/^qor1/.test(auditor)) auditor = (await import("./native.js")).evmAddress(auditor);
    if (!/^0x[0-9a-fA-F]{40}$/.test(auditor)) throw Error("Enter the auditor’s 0x or qor1 address.");
    const items = [...document.querySelectorAll(".reveal-row input")]
      .filter((i) => i.dataset.ok)
      .map((i) => ({ id: i.dataset.id, phone: i.value.replace(/[\s()-]/g, ""), salt: salts[i.dataset.id] }));
    if (!items.length) throw Error("Enter at least one number that matches its commitment.");
    status("Signing with your ML-DSA-87 key and sealing for the auditor…");
    const statement = lib.revealStatement({ sender: page, auditor, escrow: ledgerData.escrow, at: Math.floor(Date.now() / 1000), items });
    const signature = wallet.signWithAccountKey(lib.statementBytes(statement));
    const envelope = await wallet.sealProof(lib.revealBundle(statement, signature), auditor);
    const link = lib.revealLink(location.origin, page, envelope);
    el("#sealedOut").innerHTML =
      '<div class="step"><h3>Sealed for ' + esc(short(auditor)) + "</h3><p class=\"helper\">" + items.length + " payment" + (items.length === 1 ? "" : "s") +
      ", signed with your ML-DSA-87 key and sealed with ML-KEM-1024. Send the link or the file to the auditor. The proof travels after the # in the link, which browsers never send to Clainova.</p>" +
      '<div class="actions">' + action("copyProof", "Copy link", true) + action("saveProof", "Download file") + "</div></div>";
    click("#copyProof", async () => {
      await navigator.clipboard.writeText(link);
      status("Link copied.", 4000);
    });
    click("#saveProof", () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([envelope], { type: "text/plain" }));
      a.download = "clainova-payout-proof-" + page.slice(2, 8) + ".txt";
      a.click();
      URL.revokeObjectURL(a.href);
    });
    status("Sealed. Only the auditor’s wallet can open it.", 8000);
  });
}
// The same published key on Ethereum Sepolia and on Diana (server/samekey.mjs).
function sameKey(k, since) {
  if (!k?.accepted) return "";
  const l = k.last;
  return (
    '<section class="step samekey"><h3>The same key, two chains</h3><p class="helper">Wallet 1’s published key is also an account on Ethereum’s Sepolia testnet, at the same address. Every hour the attacker signs with that key alone on both chains.</p>' +
    '<div class="samekey-grid"><div><strong>Ethereum Sepolia</strong><span class="' + (l.accepted ? "pq-bad" : "pq-ok") + '">' + (l.accepted ? "Accepted" : "Not accepted") + "</span><span>" +
    (l.accepted ? "In block " + Number(l.block).toLocaleString("en") + ", the key alone signed for the account. The attacker sent 0 ETH to the account itself, so nothing was lost; a thief would have sent everything." : "The last attempt did not go through.") +
    "</span>" + (l.hash ? '<a target="_blank" rel="noreferrer" href="https://sepolia.etherscan.io/tx/' + esc(l.hash) + '">See it on Etherscan</a>' : "") + "</div>" +
    '<div><strong>QoreChain Diana</strong><span class="' + (l.dianaRefused === l.dianaAttacks ? "pq-ok" : "pq-bad") + '">Refused, ' + l.dianaRefused + " of " + l.dianaAttacks + "</span><span>The same key, in the same hour. Every transaction from the account also needs its registered ML-DSA-87 signature, which nobody holds.</span></div></div>" +
    '<p class="formnote">' + k.rounds + " round" + (k.rounds === 1 ? "" : "s") + " on both chains" + (since ? " since " + esc(new Date(since * 1000).toLocaleDateString("en", { dateStyle: "medium" })) : "") + ": Ethereum accepted " + k.accepted + ", Diana accepted none.</p></section>"
  );
}
async function steal() {
  let watch = null;
  if (!cfg.demo)
    return main(title("Not available here.", "This server has no public test wallets."), "try");
  const qor = (uqor) => (uqor == null ? "—" : (uqor / 1e6).toFixed(2));
  function draw(v) {
    const latest = v.rounds[0];
    main(
      title(
        "Try to steal it.",
        "These three wallets hold test fUSD on Diana, and their private keys are below.",
      ) +
        '<div class="copy"><p>Each is the secp256k1 key an ordinary Ethereum wallet uses; MetaMask can import it. On QoreChain that key is not enough. Every transaction from these accounts must also carry an ML-DSA-87 signature from the post-quantum key registered to it, and nobody holds that key: the recovery phrase that makes it was never stored. Test tokens have no cash value.</p></div>' +
        sameKey(v.log?.sameKey, v.log?.since) +
        v.wallets
          .map(
            (w, i) =>
              '<section class="step bait"><h3>Wallet ' +
              (i + 1) +
              "</h3>" +
              summary([
                ["Holds", (w.fusd == null ? "—" : money(w.fusd)) + " test fUSD · " + qor(w.uqor) + " test QOR"],
                ["Address", short(w.address)],
              ]) +
              '<p class="helper">Private key (secp256k1)</p><p class="code" id="key' +
              i +
              '">' +
              esc(w.privateKey) +
              "</p>" +
              action("copy" + i, "Copy key") +
              '<p class="formnote">' +
              esc(w.account) +
              "</p></section>",
          )
          .join("") +
        '<section class="step"><h3>The six attacks, against the live network</h3><p class="helper">Clainova runs them every hour with the published key and an ML-DSA-87 key of the attacker’s own, and shows Diana’s answer word for word.</p>' +
        (latest
          ? '<ol class="notes">' +
            latest.results
              .map(
                (r) =>
                  "<li><strong>" +
                  esc(r.attack) +
                  ' · <span class="' +
                  (r.refused === true ? "pq-ok" : "pq-bad") +
                  '">' +
                  (r.refused === true ? "Refused" : r.refused === false ? "Accepted" : "No answer") +
                  "</span></strong><span>" +
                  esc(r.reason) +
                  "</span></li>",
              )
              .join("") +
            "</ol>" +
            '<p class="formnote">Latest round against ' +
            esc(short(latest.wallet)) +
            ", " +
            new Date(latest.at * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }) +
            ". Rounds since this server started: " +
            v.total +
            ". Transactions accepted: " +
            v.accepted +
            ".</p>"
          : '<p class="helper">The first round runs a minute after the server starts.</p>') +
        (v.log
          ? '<div class="log-total"><p><strong>Public log since ' +
            esc(new Date(v.log.since * 1000).toLocaleDateString("en", { dateStyle: "medium" })) +
            ": " +
            v.log.rounds +
            " rounds, " +
            v.log.attempts +
            " attacks, " +
            v.log.accepted +
            " accepted" +
            (v.log.unanswered ? ", " + v.log.unanswered + " without an answer from Diana" : "") +
            ".</strong> " +
            (v.log.balanceChanged ? v.log.balanceChanged + " rounds ended with a changed balance. " : "No wallet’s balance has moved. ") +
            "Every hour GitHub Actions attacks the three wallets again and adds Diana’s answers to a log on GitHub, so this record outlasts the server.</p>" +
            summary(
              v.log.recent.map((r) => [
                new Date(r.at * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
                short(r.wallet) + ": " + r.refused + " of " + r.attacks + " refused (" + r.runner + ")",
              ]),
            ) +
            '<p class="formnote"><a href="' +
            esc(v.log.page) +
            '" target="_blank" rel="noopener">Read every round on GitHub</a></p></div>'
          : "") +
        '<div class="actions">' +
        action("attackNow", "Run the six attacks now", true) +
        "</div></section>" +
        '<section class="step"><h3>Attack the contract’s own checks</h3><p class="helper">Each button asks ClainovaClaimsV' + Math.max(3, Number(cfg.version) || 3) + ' on Diana to pay out with something forged. It is a read-only call: nothing is sent and nothing can move, and you see Diana’s answer word for word.</p><ol class="notes" id="probes">' +
        PROBES.filter(([kind]) => kind !== "secret" || (cfg.version || 3) >= 4).map(
          ([kind, label, what]) =>
            "<li><strong>" + esc(label) + '</strong><span>' + esc(what) + '</span><span class="probe" id="probe-' + kind + '"></span>' +
            action("run-" + kind, "Try it") +
            "</li>",
        ).join("") +
        "</ol></section>" +
        watchSection(watch),
      "steal",
    );
    for (const [kind] of PROBES.filter(([kind]) => kind !== "secret" || (cfg.version || 3) >= 4))
      click("#run-" + kind, async () => {
        const out = el("#probe-" + kind);
        out.textContent = "Asking Diana…";
        const r = await api("/api/bait/probe", { kind });
        out.innerHTML =
          '<span class="' + (r.refused ? "pq-ok" : "pq-bad") + '">' + (r.refused ? "Refused" : "Accepted") + "</span> · " + esc(r.reason) +
          (r.control ? "<br>The same signature without the flipped bit: " + esc(r.control) : "") +
          (r.also ? "<br>" + esc(r.also) : "");
      });
    v.wallets.forEach((w, i) =>
      click("#copy" + i, async () => {
        await navigator.clipboard.writeText(w.privateKey);
        status("Key copied.", 3000);
      }),
    );
    click("#attackNow", async () => {
      status("Attacking on Diana… about 20 seconds.", 25000);
      draw(await api("/api/bait", {}));
      status("Round finished.", 4000);
    });
  }
  const [bait, watched] = await Promise.all([api("/api/bait"), api("/api/watch").catch(() => null)]);
  watch = watched;
  draw(bait);
}
// The hourly watchtower: does the escrow hold every payment it still owes?
function watchSection(w) {
  const last = w?.checks?.[0];
  if (!last) return "";
  const ok = w.checks.filter((c) => c.covered).length;
  return (
    '<section class="step"><h3>Can the escrow pay everyone it owes?</h3><p class="helper">Every hour the server finds every payment ever funded into the escrow from Diana itself, not from its own database, and compares what is still owed with the fUSD the escrow holds.</p>' +
    summary([
      ["Still owed", money(Number(last.owed)) + " fUSD, " + last.open + " open payment" + (last.open === 1 ? "" : "s")],
      ["Held by the escrow", money(Number(last.balance)) + " fUSD"],
      ["Result", last.covered ? (last.extra === "0" ? "Holds exactly what it owes" : "Holds everything it owes, plus " + money(Number(last.extra)) + " fUSD sent outside a payment") : "Holds less than it owes"],
      ["Payments so far", last.payments + " funded · " + last.collected + " collected · " + last.refunded + " returned"],
    ]) +
    '<p class="formnote">Block ' + last.block + ", " + new Date(last.at * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }) +
    ". Checks since this server started: " + w.checks.length + ", all covered: " + (ok === w.checks.length ? "yes" : "no") + ".</p></section>"
  );
}
function legal() {
  const privacy = currentPath === "/privacy";
  main(
    '<article class="copy">' +
      title(
        privacy ? "Privacy." : "Terms of use.",
        privacy
          ? "How Clainova handles a payment invitation."
          : "Clainova is a festival testnet application.",
      ) +
      (privacy
        ? "<h2>Phone numbers and codes</h2><p>The verifier stores the number encrypted and uses it to send the invitation and one-time codes. The ledger shows only its last four digits. Africa’s Talking receives the number and message in SMS mode. The rehearsal inbox stays on the local machine.</p><h2>Public payment records</h2><p>Escrow transactions expose addresses, amounts and timing. The private invitation link, note, number and code stay off-chain. The operator can read the organiser’s note and decrypt phone numbers. Sealed notes after collection are different: they are encrypted in your browser with ML-KEM-1024 to both wallets’ keys on QoreChain’s encryption-key registry, and the operator stores them without any key to open them. Ask the organiser who invited you to remove the off-chain record after settlement. Public chain records persist.</p><h2>Wallet storage</h2><p>Clainova creates your wallet in your browser. Your password encrypts it and its backup on this device. Save a copy before clearing browser data. Nobody can reset a lost password. Browser cookies keep organiser sessions separate.</p>"
        : "<h2>Test assets</h2><p>Only use festival test tokens. They have no cash value. Use a dedicated test wallet, send invitations only to people expecting payment, and confirm the phone number before issuing one.</p><h2>Collection and refunds</h2><p>A verification code establishes current access to the number. A single verifier authorises the receiving wallet. After expiry, anyone may call the escrow refund function. Only the original sender receives the refund.</p><h2>Rehearsal mode</h2><p>The local ledger and inbox are for practice. Testnet mode uses external services and requires network fees in test QOR. SMS delivery and transaction inclusion can take time.</p>") +
      "</article>",
    "legal" + currentPath,
  );
}
async function start() {
  cfg = await api("/api/config");
  local = cfg.mode === "rehearsal";
  wallet = lazyWallet(cfg, api, status, demoSend ? ".sender" : proofAddress ? proofWalletSlot(proofAddress) : "");
  // Fetched once the page has been drawn, before anyone needs it.
  if (link || currentPath.startsWith("/try") || proofAddress || cfg.session) setTimeout(wallet.preload, 400);
  el("#network").textContent = local ? "Local rehearsal" : "Diana testnet";
  const nav =
    currentPath === "/"
      ? "#sendNav"
      : currentPath === "/ledger"
        ? "#ledgerNav"
        : null;
  if (nav) el(nav).setAttribute("aria-current", "page");
  // A testnet recipient has no organiser session, so the organiser menu
  // would only lead to a sign-in page. Rehearsal keeps it for the demo.
  if ((link || currentPath.startsWith("/try") || proofAddress || currentPath === "/judges") && !local) el(".bar nav").hidden = true;
  if (currentPath === "/try") return tryDemo();
  if (currentPath === "/try/steal") return steal();
  if (proofAddress) return payoutProof();
  if (currentPath === "/judges") return judges();
  if (currentPath === "/pilot") return pilot();
  if (currentPath === "/assist") return assist();
  // A recipient’s invitation page speaks their language: English, French,
  // Swahili, Hausa or Yoruba, from the phone’s settings or the menu.
  if (link) {
    const lang = pickLanguage();
    el(".bar").insertBefore(languageMenu(lang), el("#network"));
    translatePage(lang);
    return collect();
  }
  if (currentPath === "/ledger") return ledger();
  if (currentPath === "/privacy" || currentPath === "/terms") return legal();
  return counter();
}
// Installable app: a service worker on the hosted site keeps the shell for
// offline starts, and phones that support it get an "Install app" button.
if ("serviceWorker" in navigator && location.protocol === "https:")
  navigator.serviceWorker.register("/sw.js").catch(() => {});
let installPrompt = null;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  el("#install").hidden = false;
});
el("#install")?.addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  el("#install").hidden = true;
});
addEventListener("appinstalled", () => (el("#install").hidden = true));
start().catch((err) => {
  if (!navigator.onLine) {
    main(
      title(
        "You’re offline.",
        "Clainova needs a connection to send or collect, because every step is a transaction on QoreChain. Your wallet stays safe on this device. This page reloads by itself when you’re back online.",
      ) + offlineWallet(),
      "error",
    );
    el("#copyOffline")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(remembered().address);
        el("#copyOffline").textContent = "Copied";
      } catch {
        status("Copy unavailable. The address is shown above.");
      }
    });
    addEventListener("online", () => location.reload(), { once: true });
    return;
  }
  main(
    title("Unable to open this page.", esc(err.message)) +
      '<a class="secondary" href="">Retry</a>',
    "error",
  );
});
