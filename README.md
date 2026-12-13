# Electricity Billing MIS — Full Building / Multi-Shop Version

A self-contained **Electricity Billing & Meter Tracking Management Information System** for one building/tower with many shops, apartments, or offices. Every unit can have **multiple meters**, including grid and backup-generator meters. Tenants can change without losing history. Monthly readings generate bills, track payments and arrears, print invoices, and produce reports.

## Recommended stack

```text
Backend:     Node.js + built-in node:sqlite
Database:    SQLite (electricity.db), PostgreSQL / MySQL can be used later for production
Frontend:    HTML + CSS + JavaScript
Deployment:  Local Windows computer first; private LAN or hosted server later
```

**No external packages or internet downloads are required.** Node.js **24+** is required; Node.js **26** is what this version was tested with. SQLite is built into Node.

The original simplified app was backed up outside the project before this rewrite. The current app uses the **full five-table core schema**.

---

## 1. Start the app

### Windows

1. Open the `electricity-mis` folder.
2. **Double-click `start.bat`.**
3. **Google Chrome opens automatically** at **http://localhost:3000**. If it doesn’t, paste `http://localhost:3000` into Chrome yourself.

### PowerShell

```powershell
cd "C:\Users\ibrah\OneDrive\Documents\Default Project\electricity-mis"
node server.js
```

### Or with npm

```powershell
cd electricity-mis
npm start
```

**There is no `npm run dev`.** `node server.js`, `npm start`, and `start.bat` automatically open **Google Chrome**. Set `OPEN_BROWSER=false` to disable this. Set `CHROME_PATH=C:\path\to\chrome.exe` if Chrome isn’t found. If port 3000 is already serving this app, the server opens Chrome at the existing instance instead.

Leave the server terminal open. Stop it with **Ctrl+C**. Do not start a second copy if you see `EADDRINUSE`; the server is probably already running. Just open the browser URL.

### Language & Afghani currency

- Click **دری** in the lower corner to switch the interface between **English** and **Dari (دری)**. Dari uses right-to-left (RTL) layout and Persian-script numerals for formatted display. CSV exports retain numeric values. Your choice is remembered in this browser.
- **Afghani** is supported as **`؋`**, **`AFN`**, or **`افغانی`**. New empty installations use `؋`. An existing currency choice is never overwritten. Set it in **Admin → Settings / Account → Currency symbol / code**.
- Language changes translate the main navigation, forms, tables, dashboard, bills, reports, printable invoices, and status labels. Untranslated server messages or user-entered data remain as received.

### First test logins

```text
Admin username:  admin
Admin password:  admin123

Staff username:  staff
Staff password:  staff123
```

**Change both seeded passwords after testing.** Admin → Settings / Account → Change my password. An admin can create additional admin or staff users.

---

## 2. First-time building setup

### Admin → Settings / Account

Enter:

- Building name
- Address
- Currency symbol / code; **Afghani `؋` is the default**, with `AFN` (Afghani code), `افغانی`, `Rs`, `$`, `PKR`, `€` suggestions; existing currency choices are not overwritten
- Building manager / staff passwords

### Admin → Shops / Units

Add every shop, apartment, or office. Fields:

| Field | Meaning |
|---|---|
| **Unit number** | Unique identifier, e.g. `Shop-04`, `A-101`, `Office-12` |
| **Unit name** | Business or unit name |
| **Floor number** | Floor, e.g. `0`, `1`, `2`, `-1` for basement |
| **Unit type** | `Shop`, `Commercial`, `Residential`, `Office`, `Other` |
| **Status** | `Occupied` or `Vacant` |
| **Rate per kWh / unit** | Flat electricity charge per kWh for this unit; can differ by unit |
| **Fixed monthly charge** | Fixed service / common-area fee; enter `0` if none |

### Admin → Tenants

Add tenant contact details:

- Full name
- Phone number
- Email
- Move-in date
- Move-out date; blank means currently occupying

**Replacing a tenant:** add a new tenant for the same unit with a move-in date. If a currently active tenant exists, their move-out date is closed. The old tenant, old contact details, old dates, and old bills remain in history. Use **Move out** for a tenant leaving without an immediate replacement.

### Admin → Meters

Add one or more meters per unit:

- **Meter serial number** — unique physical meter number
- **Meter type** — `Grid`, `Backup Generator`, `Grid/Breshna`, `Generator`, `Other`
- **Unit**
- **Reading when meter added** — meter total at that time
- **Meter is active**

Multiple active meters on one unit are read and their **kWh consumption is added together**. Inactive meters are omitted from new reading lists. **Admin can permanently delete a meter**, including its readings; affected bills are recalculated. Mark it inactive instead if you only want to stop new readings while preserving history.

> The current flat-rate calculation does **not** use a separate tariff for backup-generator kWh. Generator meters are tracked and included in consumption. Separate grid/generator rates require an extension.

---

## 3. Monthly workflow

### Step 1 — Enter readings

Open **Meter Readings**.

1. Choose **Billing month**, e.g. `2026-12`.
2. Optionally filter by **Floor**. Staff can walk each floor and enter readings.
3. For every meter, enter **Current reading** — the total number shown on the meter, not the units used this month.
4. Leave a meter blank if its reading has not been collected.
5. **Meter reset / replaced** permits a lower reading. See *Meter reset* below.
6. Check the automatically calculated **Units** column.
7. Click **Save readings**.

A meter can have **one reading per month**. Re-saving a meter + month corrects it. If you correct an earlier month or insert a missing month, affected later bills are recalculated.

Reading validation normally requires:

```text
current reading >= previous reading
current reading <= next already-recorded reading
```

### Step 2 — Review bills

Open **Bills**, choose the month, and review:

- **Current charges**
- **Arrears** carried from earlier unpaid bills
- **Amount due**
- **Paid**
- **Outstanding**
- **Due date**
- **Unpaid / Partial / Paid / Overdue**
- Meter-level previous/current readings on the printable invoice

### Step 3 — Record payments

- **Mark paid** records full payment of **Amount due**.
- **Partial** asks for the **total paid so far on this bill**, not an additional increment.  
  Example: amount due `1000`, already paid `200`; enter `300` to set total paid to `300`, not `300` extra.
- **Undo paid** resets paid amount/date; it is shown when a bill is fully paid. Partial bills can be updated with **Partial**.
- Payment date defaults to today.
- **Outstanding = Amount due − Paid.**
- Unpaid/partial bills past their due date are **Overdue**; the `is_overdue` flag is included in API/CSV output.

### Step 4 — Print or export

- **Print** on a bill produces an invoice with unit, tenant, meter readings, consumption, rate, fixed charge, current charges, arrears, amount due, paid, outstanding, due date, and status.
- **Print 4 per page** prints all bills in the current filter in groups of four. Each printed page has a **2×2 grid** with a compact bill for each shop; automatic page breaks handle additional pages. The print stylesheet requests **A4 landscape**, but your browser print settings can override it. Browser print can **Save as PDF**.
- **Export CSV** downloads bills. Admin CSVs are also available for units, tenants, meters, readings, and bills.
- Invoice numbers are stable `EB-00001`, `EB-00002`, etc.; recalculation preserves `bill_id`.

---

## Offline Senior Electricity MIS Agent

Admin → **AI Agent**. This is a **local rule-based AI agent**, not an external/generative AI service. No local LLM runtime, API key, internet, cloud service, or additional package is required. It uses a **10-year-experience electricity-billing expert profile**, practical checklists, safe named tools, and an **audit log**; it does not claim to be human or to have real work history.

### What it can control

- List / add / edit shops and units
- Unit number, name, floor, type, occupied/vacant status
- Rate per kWh, fixed monthly charge, tariff changes
- Tenants, contact details, move-in/move-out, replacement while preserving history
- Meters, serial numbers, grid / backup-generator type, opening reading, active state
- Monthly readings, corrections, meter reset flag
- Bill inspection, current charges, arrears, outstanding, overdue, unpaid
- Full / partial payments, paid totals, paid reset
- Automatic recalculation
- Dashboard, monthly separate records, monthly summary, per-unit ledger
- Every individual / monthly / complete **saved PDF**
- PDF shops, tenants, meters, readings, bills, dashboard
- Print one bill, print monthly, **print 4 per page**
- CSV bills / shops / tenants / meters / readings
- Building name, address, currency, Afghani `؋`, `AFN`, `افغانی`
- Confirmation-protected permanent deletion:
  - shop/unit
  - meter
  - tenant
  - reading
  - generated bill
- Offline backup guidance + complete readable PDF backup
- Practical senior checklists for reading accuracy, meter reset/replacement, tariff, arrears, overdue, disputes, tenant changes, backup, Dari / Afghani

### Example commands

```text
help
list shops
add shop Shop-01 name="Karachi Cafe" rate=10 fixed=50 floor=1 type=Shop
rename shop Shop-01 Karachi Cafe
set rate Shop-01 12
set fixed Shop-01 50
set tariff Shop-01 rate=10 fixed=50
set floor Shop-01 1
set type Shop-01 Shop
set status Shop-01 Occupied
set currency ؋

add tenant Shop-01 name="Ali Khan" phone=123 email=ali@example.com move-in=2026-01-01
move out Shop-01 date=2026-12-10

add meter Shop-01 serial=M1 type=Grid initial=1000
reading M1 2026-12 1100
reading Shop-01 2026-12 1100        # only if shop has one meter
correct reading M1 2026-12 1095     # reading order + recalculation checks still apply
reading M1 2026-12 1100 reset
list readings 2026-12

list bills 2026-12
monthly 2026-12
report 2026-12
dashboard 2026-12
unit ledger Shop-01
overdue
unpaid
arrears

pay shop Shop-01 2026-12
pay shop Shop-01 2026-12 amount 500    # total paid=500, not an extra increment
pay bill 123
reset payment Shop-01 2026-12

pdf monthly 2026-12
pdf report 2026-12
pdf shop Shop-01
pdf bill 123
pdf every month
pdf all
pdf shops
pdf tenants
pdf meters
pdf readings
pdf bills
pdf dashboard 2026-12

print4 2026-12
print monthly 2026-12
print bill 123
csv bills 2026-12
backup
```

### Permanent deletion

Nothing is deleted until you explicitly repeat the exact command with **`CONFIRM` at the end**. Make an SQLite + PDF backup first.

```text
delete shop Shop-01 CONFIRM
delete meter M1 CONFIRM
delete tenant "Ali Khan" CONFIRM
delete reading M1 2026-12 CONFIRM
delete bill 123 CONFIRM
```

- Unit deletion removes meters, tenants, readings, payments, and bills.
- Meter deletion removes readings and recalculates.
- Reading deletion recalculates affected bills.
- Bill deletion removes readings for that unit + month and recalculates later arrears.
- Tenant permanent deletion clears links; generated bills remain. **Move out** is the history-preserving normal workflow.
- Unknown instructions, unsafe requests, and invalid operations make **no change**.

### Safety & offline operation

- **Admin only**; Staff can’t use the agent.
- Only named MIS tools are available; no arbitrary SQL, shell commands, code execution, file access, external AI, or internet.
- All existing validation, reading-order checks, recalculation, payment limits, printable invoice, PDF protection, Dari, and currency rules apply.
- `agent_audit` records time, user, command, response summary, and success/failure. Review it in **Agent audit log**.
- Correct bad commands rather than assuming changes occurred. Confirmation means the user authorizes a specific irreversible action; it doesn’t permit anything else.

---

## Monthly Separate Records

Open **Monthly Records** in the sidebar.

- **Every billing month has its own independently rendered section.** January is separate from February; February is separate from March; no months are merged into one table.
- Each section contains only shops/bills for that month, plus **monthly-only totals**.
- Shows shop/unit, name, tenant, kWh, current charges, arrears, amount due, paid, outstanding, and payment status.
- **Print month** prints that month only.
- **Print 4 per page** prints compact four-up pages for that month only.
- **Save month PDF** creates a saved PDF for that month only.
- **Monthly summary PDF** creates a separate summary report for that month.
- **Save every month PDF** renders one document with **one independent section/page break per recorded month**, never a single combined-month table.
- **CSV** for a month contains only that month.
- Empty months are not invented; a month appears when readings/bills exist.

## Billing formula

### Per meter

```text
units_consumed = current_reading - previous_reading
```

`previous_reading` comes from the last recorded reading for that meter, or `initial_reading` if there is no earlier reading. Reading date defaults to the last day of the billing month but can be supplied per reading through the API.

### Per unit per month

```text
units_consumed   = sum of units_consumed across all meters for that unit
current_charges  = (units_consumed × rate_per_unit) + fixed_service_fee
arrears          = outstanding balance carried forward from earlier months
amount_due       = current_charges + arrears
outstanding      = amount_due - paid_amount
payment_status   = Unpaid | Partial | Paid | Overdue
```

`total_amount` in the database stores **current charges**; `amount_due` includes arrears. This preserves the proposed base formula while supporting arrears. `fixed_service_fee` corresponds to common-area / service charges in the proposed plan; `meter_type` tracks grid/generator meters. No separate generator tariff is applied.

### Arrears

Unpaid and partial balances from earlier monthly bills are carried into later bills. Receiving payment on an earlier bill recalculates later arrears and amounts. **Overpayment rejection:** paid amount cannot exceed the bill’s current amount due. **Credit balances / negative arrears are not currently supported.**

### Overdue

Default due date is **10 days after the end of the billing month**. A due date can be changed in the database or through a future admin screen. Bills with outstanding balance and `due_date < today` are overdue.

### Meter reset / replaced

A lower reading normally means an error. **Meter reset / replaced** allows submission. Because old-meter residue + new-meter usage cannot be inferred from only two totals, the app currently assigns:

```text
reset-month units_consumed = current_reading   (assumes new meter starts at zero)
```

It does **not** automatically reconcile old meter final reading + new meter current reading. Check the reset month carefully; use **Correct reading** or adjust the database if you need a manually determined consumption amount. A replacement meter can also be added as a new serial while the old meter is marked inactive.

### Corrections

- Re-enter a reading for an existing meter + month to correct it.
- Add a missing earlier reading; later bills recalculate.
- Delete a reading; its month’s bill is removed if no other meter readings remain, and later months recalculate.
- Changing unit rate or fixed charge recalculates that unit’s bills.
- Existing payments are preserved when consumption changes; recalculated amounts may increase or reduce outstanding balance.
- **Admin can permanently delete a unit**, including all its meters, tenants, readings, payments, and bills. The app requires explicit confirmation; this cannot be undone. Mark a shop/unit **Vacant** or move out a tenant instead if you only want to stop billing while preserving history.
- **Admin can delete individual readings, generated bills, meters, and tenants.** Bill deletion removes that unit’s readings for that month; later arrears recalculate. Tenant permanent deletion keeps generated bills but clears tenant links; **Move out** preserves full tenant history.

---

## Dashboard, reports & MIS

### Admin Dashboard

For a chosen month:

- Total / occupied / vacant units
- Floor and active meter counts
- kWh read on meters vs kWh billed to tenants
- Unbilled units
- Unbilled difference; useful initial flag for investigating omissions, faulty meters, or unbilled consumption — **not by itself proof of electricity theft**
- Current charges
- Total billed
- Total collected on currently monthly-billed invoices
- Outstanding this month
- Arrears / total outstanding
- Overdue amount
- Overdue invoice list

### Monthly report

- Units in building / bills generated
- Consumed kWh vs billed kWh
- Current charges, arrears, paid, outstanding
- Paid / partial / unpaid / overdue counts
- Unbilled units
- Breakdown by floor
- Per-shop/per-unit detail

### Per-unit ledger

Month-by-month history for one unit:

- Readings and consumption
- Current charges and arrears
- Amount due, paid, outstanding
- Payment status
- Totals
- Tenant history
- Current unit and tariff details

### Securely saved PDF reports

**Real PDF files are generated locally; no internet is required.** A locally installed **Microsoft Edge, Google Chrome, Chromium, or compatible browser** is used as the offline rendering engine. Set `PDF_BROWSER=C:\path\to\msedge.exe` if it isn’t found automatically. No npm package, cloud service, or remote font is used. Page content has a restrictive Content-Security-Policy; external resources are not loaded, and rendering blocks network host resolution.

#### Available PDFs

```text
Individual bill                 GET /api/pdf/bill/:id
One month separate              GET /api/pdf/monthly/YYYY-MM
Every month separate            GET /api/pdf/monthly
Monthly summary                 GET /api/pdf/report/monthly/YYYY-MM
Per-unit ledger                 GET /api/pdf/report/unit/:id
Dashboard                       GET /api/pdf/dashboard?month=YYYY-MM
All shops / units               GET /api/pdf/units
Tenant history                  GET /api/pdf/tenants
Meter registry                  GET /api/pdf/meters
All meter readings              GET /api/pdf/readings
All bills & payments            GET /api/pdf/bills
Complete records + reports      GET /api/pdf/all
```

There are also **Save PDF** controls in **Monthly Records**, per-month **Print** controls, invoice **Print**, and **Complete PDF backup**. Browser **Print → Save as PDF** remains available, but these routes save actual `.pdf` files.

#### Secure local storage

- Files are saved in **`electricity-mis/pdfs/`** (or `PDF_DIR`), **not** in `public/`, and are not publicly served.
- Retrieval uses `GET /api/pdfs`, `GET /api/pdfs/:file`, and requires **Admin** login. `GET /api/pdf/...` generation also requires Admin.
- Session cookies are HttpOnly + SameSite; `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `application/pdf` are set.
- Filenames are server-generated safe slugs; path traversal is rejected; output is checked for `%PDF`; writes are atomic; files are chmod `600` where supported; directory permissions are restricted where supported.
- Content is HTML-escaped. Keep the `pdfs/` folder protected, apply normal Windows folder ACLs, and back it up if saved reports must be retained. **The SQLite database remains the authoritative full backup**; saved PDFs are readable snapshots.
- Confidential data in a PDF remains confidential only if you protect shared copies after downloading it.

### CSV exports

```text
GET /api/export/units.csv
GET /api/export/tenants.csv
GET /api/export/meters.csv
GET /api/export/readings.csv
GET /api/export/bills.csv
GET /api/export/bills.csv?month=YYYY-MM
```

CSV files are UTF-8 with a BOM for spreadsheet compatibility. Text-cell spreadsheet formula injection is escaped.

---

## Roles & permissions

Sessions use HttpOnly, SameSite=Lax cookies; passwords are hashed with Node `crypto.scrypt`. Session expiry is seven days.

### Admin / Building Manager

Can:

- Manage units/shops and tariffs
- Manage tenants and move-in/move-out history
- Manage meters
- Enter readings
- View and print bills
- Record / correct payments
- Change building settings
- View dashboard and financial reports
- Export CSV
- Create / delete users (cannot delete own account)
- Change own password

### Staff / Meter Reader

Can:

- List units and meters
- Enter monthly readings
- Correct readings
- View bills and print invoices
- Record paid / partial payments
- Change own password

Cannot:

- Change shop rates or fixed charges
- Add / edit / delete units or meters
- View or edit tenant history
- Change building settings
- View admin reports / dashboard
- Export CSV
- Manage users

> **Simple local security:** there is no HTTPS, IP restriction, CSRF token, login rate-limiting, or separate audit log. Do not expose this version to the public internet. Use a private LAN only after changing seeded passwords; use HTTPS, authentication hardening, backups, and server monitoring for production.

---

## Database schema

### Five core tables requested

#### 1. `units`

```text
unit_id           INTEGER PRIMARY KEY AUTOINCREMENT
unit_number       TEXT NOT NULL UNIQUE
unit_name         TEXT
floor_number      INTEGER DEFAULT 0
unit_type         TEXT DEFAULT 'Commercial'
status            TEXT DEFAULT 'Vacant'     -- Occupied | Vacant
rate_per_unit     REAL DEFAULT 0
fixed_service_fee REAL DEFAULT 0
created_at        TEXT
```

#### 2. `tenants`

```text
tenant_id     INTEGER PRIMARY KEY AUTOINCREMENT
unit_id       INTEGER NOT NULL → units.unit_id
full_name     TEXT NOT NULL
phone_number  TEXT
email         TEXT
move_in_date  DATE
move_out_date DATE              -- NULL = currently occupying
created_at    TEXT
```

#### 3. `meters`

```text
meter_id         INTEGER PRIMARY KEY AUTOINCREMENT
meter_serial_no  TEXT NOT NULL UNIQUE
meter_type       TEXT DEFAULT 'Grid'   -- Grid | Backup Generator | Grid/Breshna | ...
unit_id          INTEGER NOT NULL → units.unit_id
is_active        BOOLEAN DEFAULT 1
initial_reading  REAL DEFAULT 0
created_at       TEXT
```

#### 4. `meter_readings`

```text
reading_id        INTEGER PRIMARY KEY AUTOINCREMENT
meter_id          INTEGER NOT NULL → meters.meter_id
reading_date      DATE NOT NULL
billing_month     TEXT NOT NULL        -- YYYY-MM
previous_reading  REAL
current_reading   REAL
units_consumed    REAL
meter_reset       BOOLEAN DEFAULT 0
created_at        TEXT
UNIQUE(meter_id, billing_month)
```

#### 5. `bills`

```text
bill_id            INTEGER PRIMARY KEY AUTOINCREMENT   -- stable invoice number
unit_id            INTEGER NOT NULL → units.unit_id
tenant_id          INTEGER NULL → tenants.tenant_id
billing_month      TEXT NOT NULL                       -- YYYY-MM
units_consumed     REAL
rate_per_unit      REAL
fixed_service_fee  REAL
total_amount       REAL          -- current charges
arrears            REAL          -- carried prior outstanding
amount_due         REAL          -- current charges + arrears
due_date           DATE
payment_status     TEXT          -- Unpaid | Partial | Paid | Overdue
paid_amount        REAL DEFAULT 0
paid_date          DATE
created_at         TEXT
UNIQUE(unit_id, billing_month)
```

### Supporting tables

```text
settings(key, value)             building name, address, currency
users(user_id, username, password, role, created_at)   -- password stores a scrypt hash
sessions(token, user_id, expires_at, created_at)
```

Roles are `admin` and `staff`. Foreign keys are enabled. Relevant reading, meter, bill, tenant, and unit indexes are created.

---

## Full API

All API routes except `/api/health`, `/api/login`, `/api/me`, static assets require login. `A` below means **Admin**; `S` means **Staff or Admin**.

### Authentication & account

```text
POST   /api/login                     { username, password }
POST   /api/logout
GET    /api/me
POST   /api/change-password           { current_password, new_password }         S
GET    /api/settings                  S
PUT    /api/settings                  { building_name,address,currency }         A
GET    /api/users                                                               A
POST   /api/users                     { username,password,role }                 A
DELETE /api/users/:id                                                           A
```

### Units

```text
GET    /api/units                                                               S
GET    /api/units/:id                                                           S
POST   /api/units                                                               A
PUT    /api/units/:id                                                           A
DELETE /api/units/:id?force=true                                                A   permanently remove unit + history
```
`/api/shops` aliases list/create/update/delete for compatibility.

### Tenants

```text
GET    /api/tenants?unit_id=                                                    A
GET    /api/tenants/:id                                                         A
POST   /api/tenants                                                             A
PUT    /api/tenants/:id                                                         A
DELETE /api/tenants/:id                                                         A   generated bills remain; tenant links clear
POST   /api/tenants/:id/move-out      { move_out_date }                         A
```

### Meters

```text
GET    /api/meters?unit_id=                                                     S
GET    /api/meters/:id                                                          S
POST   /api/meters                                                              A
PUT    /api/meters/:id                                                          A
DELETE /api/meters/:id?force=true                                               A   remove meter + readings; recalculate bills
```

### Readings

```text
GET    /api/readings?month=YYYY-MM&floor=1                                      S
POST   /api/readings                                                            S
DELETE /api/readings?meter_id=&month=YYYY-MM                                    A
```

POST body:

```json
{
  "billing_month": "2026-12",
  "readings": [
    { "meter_id": 1, "current_reading": 1100 },
    { "meter_id": 2, "current_reading": 550, "meter_reset": false }
  ]
}
```

`month` can be used instead of `billing_month`. `reading` can be used instead of `current_reading`. A single reading can include `meter_id` + `current_reading` instead of `readings`. Per-reading `reading_date` is accepted. `/api/meter-readings` aliases this route.

### Bills

```text
GET    /api/bills?month=YYYY-MM                                                 S
GET    /api/bills?unit_id=                                                      S
GET    /api/bills/:id                                                           S
POST   /api/bills/:id/pay       { paid_amount?, paid_date? }                    S
POST   /api/bills/:id/unpaid                                                    S
DELETE /api/bills/:id                                                           A   remove month readings + recalculate later arrears
```
Omitting `paid_amount` records full payment. `paid_amount` is the **total paid**, not an incremental payment.

### Reports

```text
GET    /api/dashboard?month=YYYY-MM                                             A
GET    /api/report/monthly?month=YYYY-MM                                        A
GET    /api/report/unit/:id                                                     A
GET    /api/report/shop/:id                                                     A
GET    /api/months                                                              S
GET    /api/floors                                                              S
```

---

## Folder layout & data

```text
(server root — no subfolder)
├── server.js              HTTP + SQLite + API (also exports handleRequest for Vercel)
├── api/
│   └── index.mjs        Vercel function entry point (Web Signature; delegates to server.js)
├── public/
│   ├── index.html
│   ├── app.js
│   └── style.css
├── electricity.db         created automatically; your real data
├── electricity.db-wal     SQLite write-ahead log while running
├── electricity.db-shm     SQLite shared memory while running
├── pdfs/                  securely saved generated PDF reports
├── package.json
├── start.bat              Windows launcher
├── .gitignore
└── README.md
```

### Environment variables

```text
PORT=3000
HOST=127.0.0.1       use 0.0.0.0 only on a trusted private network
DB_PATH=C:\path\electricity.db
```

Example:

```powershell
$env:PORT = "8080"
node server.js
```

---

## Backup & restore

1. **Stop the server** with Ctrl+C.
2. Copy `electricity.db` to a safe backup location. Stopping first checkpoints SQLite WAL files.
3. Keep periodic backups; test restoring one.
4. To restore, stop the server and replace `electricity.db`; remove stale `electricity.db-wal` / `electricity.db-shm` if present.
5. CSV exports are convenient reports but are **not a full backup**; the SQLite file contains all data.

Copying the entire `electricity-mis` folder, including `electricity.db`, moves the app and data to another computer. Node.js must be installed on the destination.

### No automatic migration

This full version replaces the earlier simplified schema. The included `initDb()` creates new tables but does not migrate data from the old `shops` schema. The source backup does not contain a data migration. Keep a backup of any old `electricity.db` before replacing an older installation.

---

## Not included in this simple full version

- Slab / tiered rates or separate grid/generator tariffs
- Tax, penalties, late fees, discounts, advance payments, or credit balances
- A separate `payments` transaction table; payment status is stored on each bill, not a payment-by-payment receipt history
- Partial-payment installment history
- Automatic reset/replacement consumption reconciliation
- Automatic scheduled PDFs / PDF email; PDFs are generated on request, saved locally, and can also use browser printing
- Automatic monthly scheduling or reminders
- SMS / WhatsApp / email bills
- Multiple buildings in one installation
- PostgreSQL / MySQL adapters
- HTTPS or production hardening
- Automatic data migration from the simplified version

Anything above can be added. Other useful extensions include per-shop tariff schedules, generated PDFs, payment receipts, late fees, due-date editing in the UI, meter replacement workflow, tenant self-service, email bills, audit logs, and automated monthly readings.
---

## Deployment on Vercel

The project is laid out at the repository root (no `electricity-mis/` subfolder):

```text
server.js              HTTP + SQLite + API (also exports handleRequest for serverless use)
api/index.mjs        Vercel function entry point (Web Signature); delegates to server.js handleRequest
public/                static web UI (index.html, app.js, style.css, i18n.js, solar-panel.svg)
package.json
vercel.json            static outputDirectory = public, /api/* rewritten to the api function
```

### Static hosting (current vercel.json)

`vercel.json` sets `outputDirectory` to `public`, so importing this repo into Vercel (or running `vercel` with this repo) deploys the static web UI to a `*.vercel.app` URL.

The full app (login, units, meters, readings, bills, payments, reports, CSV, PDF generation) runs on a local Node.js 24+ server via `node server.js` (or `npm start`) and needs the local SQLite database (`electricity.db`). Vercel serverless functions cannot persist that SQLite file between invocations, so the API is not available on the Vercel static deployment.

### Using the exported request handler with a Vercel function (optional)

`server.js` exports `handleRequest(req, res)` and only starts listening when run directly. `api/index.mjs` is the Vercel function entry point (Web Signature `fetch` handler); it adapts the web `Request`/`Response` to Node-style `req`/`res` and delegates to `handleRequest`. The `vercel.json` rewrite sends `/api/*` to `/api/index`, so the API routes keep their original URLs. The SQLite database will still be ephemeral unless you point `DB_PATH` to a persistent external database.

