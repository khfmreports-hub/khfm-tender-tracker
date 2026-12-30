# KHFM — one app, one login

KHFM Report, KHFM Tracker and KHFM Tender Tracker in **one Render service**,
with one sign-in page for everyone.

| Address | What it is |
|---|---|
| `/login` | Sign in (User or Admin) |
| `/` | Home: the apps you can open. Admins also get **Users & access** |
| `/report/` | KHFM Report |
| `/tracker/` | KHFM Tracker (Housekeeping & Pest Control) |
| `/tenders/` | KHFM Tender Tracker |
| `/biddesk/` | KHFM BidDesk: AI tender analysis |
| `/payroll/` | KHFM Payroll |

All data is kept in your existing Postgres database
(`khfm-tender-tracker-db-prod`): tenders and price bids (already there),
Report and Tracker data, bill PDFs, logins. **No Render disk is needed.**

## Who can do what

Each person gets their own username and password. On the home page an admin
picks, per person and per app:

- **Report:** No access, Full access, Payroll, or Procurement (same sections as before)
- **Tracker:** No access, Full access, Housekeeping, or Pest Control
- **Tenders:** No access, Admin (can delete), or Entry (add/edit)
- **BidDesk:** No access or Full access
- **Payroll:** No access, Payroll admin (rules, lock/unlock), Run payroll, or Site login (attendance and new joiners for its own sites only; pick the sites under Payroll → Site logins)
- **Admin** tick box: full access to everything except Payroll (given by name), plus managing logins

## Deploy on Render

**1. Put this code on GitHub**
- On github.com click **+ → New repository**, name it `khfm-hub`, click **Create repository**.
- Click **uploading an existing file**, drag in everything from this folder
  (`server.js`, `db.js`, `store.js`, `auth.js`, `package.json`,
  `package-lock.json`, `seed_data.json`, `README.md`, `.gitignore`, and the
  `apps` and `public` folders), then **Commit changes**.

**2. Create the new service**
- Render → **New + → Web Service** → pick `khfm-hub`.
- Build Command `npm install`, Start Command `npm start`, instance type **Starter**.
- Under **Environment Variables** add:

| Key | Value |
|---|---|
| `DATABASE_URL` | Copy it from your **khfm-tender-tracker** service → Environment (or from the database's **Internal Database URL**) |
| `SESSION_SECRET` | Click **Generate** |
| `ADMIN_USERNAME` | The username for your first admin login, e.g. `admin` |
| `ADMIN_PASSWORD` | A strong password for that login |

- Click **Create Web Service** and wait for the log line `KHFM running on port …`.

**3. Copy your data over (once)**
- Open the new address (e.g. `https://khfm-hub.onrender.com`), choose **Admin**, sign in.
- Under **Move data from the old apps**, enter the old Report app's
  full-access password and click **Copy Report data**. Do the same for the
  Tracker with its Dashboard password. Bill PDFs come across too.
- Tenders need no copying: they're read straight from the same database.

**4. Add your team** under **Users & access**, check everything looks right,
then share the new address.

**5. Switch off the old services** (this is where the saving starts)
- Delete the web services `khfm-report`, `khfm-tracker` and `khfm-tender-tracker`
  (their disks go with them).
- **Do NOT delete the database `khfm-tender-tracker-db-prod`**: the new app uses it.

Expected cost: one Starter service (~$7/month) + the existing database
(~$10.50/month) ≈ **$17.50/month**, down from about $31.

## BidDesk
BidDesk reads tenders with Claude, using KHFM's own API key. In Render →
**Environment** add:

| Key | Value |
|---|---|
| `ANTHROPIC_API_KEY` | A key from platform.claude.com (needed) |
| `BIDDESK_DAILY_LIMIT` | Most AI requests a day for everyone, 400 if left out |
| `BIDDESK_MODEL` | Model when a person picks Automatic, `claude-sonnet-5-6` if left out |

Set a monthly spending limit on the key's account too. Tenders, documents and
settings are kept in the same database, in tables starting with `biddesk_`.
## Payroll, month by month
1. **Once:** Staff → Load everyone from Excel → Download workbook, fill Sites, Wage rates and Employees, upload.
2. Salary → Upload attendance Excel (or type it). Salaries are worked out by themselves.
3. Look at the total and the "things to check", then press "Salary is correct".
4. Download the SBI file (Notepad), payslips, wage register, PF and ESIC files.

**Who is paid:** a person goes into an SBI file only for what is still due, so a second file never pays anyone twice. Hold a salary, mark a transfer the bank sent back, or mark cash under Pay > Hold salary or failed payment. A returned salary goes into the next file with the bank details saved now.

**Staff papers:** ID card, bio-data with the PF joining particulars, and gratuity nomination (Form XI in Maharashtra, Form III elsewhere), under Staff. PF Forms 11 and 2 and gratuity Form F ended in 2026.

**SBI file:** `account#IFSC#date#debit#credit#file number#name#NEFT#` (no `NEFT#` for SBI accounts),
one debit line then one line per person. SBI accounts and other banks are separate files.
It must match the file structure set in YONO Business; try a small test file first.
The app only makes the file. Uploading and approving happen in YONO Business.

**Daily attendance:** Attendance → Mark a day. Site logins can correct the last 7 days.
Unmarked days are not paid; the Salary page lists them.
**Loans** (under More) are cut monthly, with all deductions kept within half the pay.
**Payslip cards** (under More): workers scan a QR code and enter their date of birth.
**Reminders** (under More) is a reminder only. Ticking it records a date, it pays nothing.

**New joiners:** a site login fills the form on a phone with photos and a signature;
the office checks and approves under Staff → New joiners. That creates the employee.

**Bonus, leave, gratuity, tax:** load figures from before this app through the
Opening balances sheet of the setup workbook, or yearly totals will be short.
Recording a payment keeps a record only; it does not move money.

**Forms:** Form I, IV and IX registers per site; payslips and the wage register use the Form XIX and Form XVII layouts KHFM already gives clients. Form 130 and
138 downloads are working papers, not the official forms.

Rates and ceilings are under **Rules**; locked months keep the rules they used.
Payroll starts from October 2026 (first full month of the Rs 25,000 PF ceiling).
Keep this repository **private** and never upload salary files to it.
Tests: `node --test test/*.test.js`

## Backups
Report and Tracker each still have **Access & backup → Download backup**
(admins). The database itself is backed up by Render.

## Running locally
```
npm install
DATABASE_URL=postgres://… SESSION_SECRET=anything ADMIN_PASSWORD=… npm start
```
