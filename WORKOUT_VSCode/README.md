# WORKOUT — Complete VS Code Project Pack

## Folder Structure
- `frontend/index.html` — Complete interactive web app (Admin Dashboard + Customer QR Form + Dark/Light Mode + Charts + Exports)
- `frontend/public/` — PWA `manifest.json` & `sw.js`
- `frontend/netlify.toml` & `vercel.json` — Ready-to-deploy configs
- `backend/` — Node.js + Express.js + Prisma ORM + PostgreSQL + JWT + Razorpay Webhooks + Official WhatsApp Cloud API + `node-cron`
- `google-sheets/Code.gs` — Private write-only Google Apps Script for Google Sheets sync
- `.vscode/` — VS Code extension recommendations & backend debug config

## 1. Run Frontend in VS Code (30 seconds)
1. Unzip `WORKOUT_VSCode_Complete.zip` and open the `WORKOUT_VSCode` folder in **VS Code**.
2. Install the **Live Server** extension (recommended automatically).
3. Right-click `frontend/index.html` → **Open with Live Server**.
4. To open the Customer QR Form directly, visit: `http://127.0.0.1:5500/frontend/index.html?mode=register`

## 2. Deploy Frontend Live (Free)
- **Netlify Drop:** Drag & drop the `frontend/` folder at https://app.netlify.com/drop
- **Vercel:** Run `npx vercel` inside `frontend/` (or push to GitHub and import)

## 3. Run Backend API in VS Code (Optional — for real PostgreSQL + Webhooks)
```bash
cd backend
cp .env.example .env
# Edit .env with your DATABASE_URL, JWT_SECRET, Razorpay, WhatsApp, & GOOGLE_SHEETS_WEBHOOK_URL
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run prisma:seed
npm run dev
```

## 4. Private Google Sheets Sync
1. Open your Google Sheet (**Restricted — Only You**).
2. Click **Extensions → Apps Script**.
3. Paste `google-sheets/Code.gs` → **Save**.
4. **Deploy → New deployment → Web app** (*Execute as: Me*, *Who has access: Anyone*).
5. Paste the generated `/exec` URL into:
   - App **Settings → Google Sheets Live Sync** (owner-only), OR
   - `backend/.env` as `GOOGLE_SHEETS_WEBHOOK_URL`
