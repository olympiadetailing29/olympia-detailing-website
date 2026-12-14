# Lead Capture Setup: Website Forms to Google Sheets

**Time:** about 10 minutes. **Cost:** $0.
**Device:** use a laptop for setup. The Apps Script editor doesn't work in phone browsers. After setup, the Sheet and lead alerts work fine on your phone.

## What it does

Every website form (10% off popup, contact form, sign-up page) sends the lead to one free Google Apps Script. For each lead, it:

1. Adds a row to your **Leads** Sheet.
2. Emails the customer a branded confirmation from your Gmail.
   - Popup and sign-up page: the **MAINLINE10** code
   - Contact form: "Request received" with your booking link and phone number
3. Emails you a **New lead** alert with Call, Text, and Open Sheet buttons. Hit Reply to answer the customer directly.

Photos from the contact form go to a private Drive folder named **Olympia Detailing - Lead Photos**.

---

## Step 1: Create the Sheet

1. Signed in as **support@olympiadetailing.com**, open **sheets.new**. Lead emails send from whichever account owns the script.
2. Name it **Olympia Detailing - Leads**.

## Step 2: Paste the script

1. In the Sheet: **Extensions → Apps Script**.
2. Rename the project (top left) to **Olympia Lead Capture**.
3. Delete everything in `Code.gs`.
4. Open `apps-script/Code.gs` in the GitHub repo, click **Raw**, select all, and copy.
5. Paste it into `Code.gs`, then click **Save** (the disk icon).

## Step 3: Run setup and grant permissions

1. In the toolbar's function dropdown, choose **setup**, then click **Run**.
2. Click **Review permissions** and choose support@olympiadetailing.com.
3. You'll see **"Google hasn't verified this app."** This is normal for your own script. Click **Advanced → Go to Olympia Lead Capture (unsafe) → Allow**.
4. Go back to the Sheet. A **Leads** tab now has a black header row.

## Step 4: Send test emails

1. In Apps Script, choose **sendTestLeads** and click **Run**.
2. Check your inbox. You should have 4 emails: two customer confirmations and two New lead alerts.
3. Delete the two test rows in the Sheet.

> The logo in the emails appears once the website PR is merged. The emails load it from olympiadetailing.com.

## Step 5: Deploy as a web app

1. Click **Deploy → New deployment**.
2. Click the gear next to "Select type" and choose **Web app**.
3. Fill in:
   - Description: `Website leads`
   - Execute as: **Me**
   - Who has access: **Anyone**
4. Click **Deploy**, then copy the **Web app URL** (it ends in `/exec`).

## Step 6: Connect the website

Paste the Web app URL into the project thread. Claude adds it to the PR. Then you merge.

To do it yourself: in each HTML file, replace `PASTE_WEB_APP_URL_HERE` with the URL. That's `index.html`, the 8 `mobile-detailing-*.html` pages, and `sms-signup.html`.

## Step 7: Test the live site

After Netlify deploys:

1. Open olympiadetailing.com on your phone in a private tab.
2. Wait 30 seconds for the popup and submit it with your own email.
3. Confirm you get the code email, you get the alert, and the row appears in the Sheet.
4. Do the same with the contact form.

---

## Text-message consent (added Dec 2026)

The 10% popup now has an **unchecked, optional** box for text messages. Every lead logs three extra columns at the end of the Leads tab: **Consent Time**, **Consent Page** and **Consent Wording** (the exact text the visitor saw, and whether the box was checked).

- **SMS Consent = Yes**: OK to text the code and offers.
- **SMS Consent = No** (popup or sign-up page): email or call only. Do not text. The New lead alert hides the Text button for these.
- **Contact form**: OK to text about that request only. No marketing texts.

After pasting the updated `Code.gs`: run **setup** once (adds the three column headers), then **Deploy → Manage deployments → Edit → New version → Deploy**. The web app URL stays the same.

## Using the Sheet

- **Status** column: set each lead to New, Contacted, Quoted, Booked, or Lost from the dropdown.
- **Customer Email** column: shows `Sent` or `Failed: reason`. If it failed, follow up by text.
- **Notes**: write anything you want. The script never overwrites it.
- Don't rename the **Leads** tab or reorder its columns. You can add your own columns to the right.
- You can add other tabs. A **Clients** tab is coming in the next step and will match on Email and Phone.

## Changing the script later

After editing `Code.gs`, go to **Deploy → Manage deployments → pencil icon → Version: New version → Deploy**. The URL stays the same, so the website needs no changes.

Customer emails reply to, and lead alerts go to, `support@olympiadetailing.com` (`FROM_EMAIL` and `ALERT_EMAILS` near the top of `Code.gs`).

## Limits

- A Google Workspace account (support@) can email **1,500 recipients a day** from a script. Each lead uses 2 (customer and you).
- A repeat submission from the same email on the same form within 10 minutes is skipped, so a double tap doesn't send two emails.
- Spam guards: a hidden field that bots fill in, a too-fast-submit check, and server-side email and phone checks.
- **Flood guard (added Dec 14, 2026):** after **20 leads in one hour**, new leads are still saved to the Sheet, but no emails go out until the next hour. You get one warning email. Photo uploads stop after **40 in one hour**. This keeps a bot from using your Gmail to spam strangers or filling your Drive. Change the caps at `MAX_LEADS_PER_HOUR` / `MAX_UPLOADS_PER_HOUR` in `CONFIG`.
- Apps Script is free. When a Google quota runs out, it stops for the day. It never bills you.

## Keep the data private (check once)

- **Sheet:** Share button > General access must say **Restricted**. Only you (and anyone you add by name) can open it.
- **Photo folder** ("Olympia Detailing - Lead Photos" in Drive): same check, **Restricted**.
- **Web app:** "Who has access: Anyone" is correct. It's the only way the website can send leads. The public URL can only *add* a lead. It can't read the Sheet.

## Retire the old tools (after the live test passes)

- **Formspree:** delete the form or let it sit. The site no longer uses it.
- **EmailJS:** the site no longer uses it. Cancel only if you're paying.
- **Old Apps Scripts:** the old Sheet logger and photo uploader are no longer called. Keep the old Sheet for its history.

## Troubleshooting

| Problem | Fix |
|---|---|
| The form shows "That didn't go through" | Open the Web app URL in a browser. It should show `{"ok":true,...}`. If it asks you to sign in, redeploy with **Who has access: Anyone**. |
| No row and no email | In Apps Script, open **Executions** (left sidebar) and read the error. |
| Customer email lands in spam | Ask a few customers to reply or mark it "Not spam." Gmail learns quickly. |
| You edited the code but nothing changed | You need a new version. See "Changing the script later." |
