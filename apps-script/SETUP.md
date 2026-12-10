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

## Using the Sheet (your lead tracker)

Every lead lives on the **Leads** tab until it's worked. The email alert is a heads-up, and the Sheet is the record.

- **Newest leads sit at the top.**
- **Status:** tap the cell and pick New, Contacted, Quoted, Booked, or Lost. Moving a lead off New stamps **Contacted On** with the date.
- **Follow-up Date:** pick a date to be reminded about that lead.
- **Notes:** write anything you want. The script never overwrites it.
- **Row colors:**
  - Red: New and not contacted for 24+ hours.
  - Orange: follow-up date is today or past.
  - Yellow: New.
  - Blue: Contacted or Quoted.
  - Green: Booked.
  - Grey: Lost.
- **Open Leads tab:** a live, read-only list of every lead that isn't Booked or Lost, newest first. Make changes on the Leads tab.
- **Daily 8 AM email:** goes to `ALERT_EMAILS` and lists every lead still New plus any follow-up that's due. If nothing needs attention, nothing is sent.
- **Customer Email column:** shows `Sent` or `Failed: reason`. If it failed, follow up by text.
- Don't rename the **Leads** tab or reorder its columns. You can add your own columns to the right.
- Run `setupTracker` from the editor once after updating the script. It's safe to run again, and it reinstalls the 8 AM trigger.

## Client retention (Clients and Due This Week tabs)

The Sheet is named **Olympia Detailing - CRM System**. Tabs: Due This Week, Leads, Open Leads, Clients, Import.

- **Clients tab:** one row per client. Fill in **Cadence** and **Last Service**. **Next Due** and **Flag** calculate themselves, so don't type in those two columns.
- **Flags:**
  - **Overdue:** past Next Due.
  - **Due this week:** due within 7 days.
  - **Seasonal:** March, April, October or November, and no service in 120+ days.
  - **Reactivate:** no schedule and no visit in 90+ days.
  - **Needs cadence** or **Needs last service:** the row can't be scheduled yet.
  - **Reached out:** Last Reached Out is within the last 7 days, so the client is hidden for a week.
- **After a job:** update Last Service and Last Package. Next Due resets on its own.
- **After you text or call:** set Last Reached Out to today. The 8 AM email has a "Mark reached out" button that opens that cell.
- **Booked leads:** marking a lead Booked on the Leads tab adds it to Clients automatically, unless that email or phone is already there. Set its Cadence and Last Service after the job.
- **Due This Week tab:** a live list of everyone flagged, most urgent first. It's view-only, so edit on Clients.
- **8 AM email:** lists clients to reach, each with a ready-to-send text and Text, Call, Email and Mark reached out buttons. New leads and lead follow-ups come after the clients.

### Importing clients from Urable

1. In Urable, export your customer list as a CSV file.
2. In the Sheet, open the **Import** tab, then go to **File → Import → Upload**, pick the CSV, and choose **Replace current sheet**.
3. Go to **CRM → Import clients from the Import tab**. The CRM menu only shows on a computer, not in the phone app.
4. Columns are matched by name (name, phone, email, city, vehicle, last appointment). Anyone already on Clients, matched by email or phone, is skipped.
5. Every imported client starts as **Needs cadence**. If the export has visit counts and first and last dates, the Notes column suggests a cadence, for example "Suggested cadence: Monthly (10 visits, about every 30 days)."
6. On the Clients tab, use **Data → Create a filter** and filter Flag = Needs cadence to work through the list. Pick a Cadence on each row, and Next Due appears right away.

## Changing the script later

After editing `Code.gs`, go to **Deploy → Manage deployments → pencil icon → Version: New version → Deploy**. The URL stays the same, so the website needs no changes.

Customer emails reply to, and lead alerts go to, `support@olympiadetailing.com` (`FROM_EMAIL` and `ALERT_EMAILS` near the top of `Code.gs`).

## Limits

- A Google Workspace account (support@) can email **1,500 recipients a day** from a script. Each lead uses 2 (customer and you).
- A repeat submission from the same email on the same form within 10 minutes is skipped, so a double tap doesn't send two emails.
- Spam guards: a hidden field that bots fill in, a too-fast-submit check, and server-side email and phone checks.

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
