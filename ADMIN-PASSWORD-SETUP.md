# Admin password setup

Use the backend `Server` folder for these commands. The password itself belongs in your password manager. The server stores only its hash.

## 1. Generate a new hash

Open PowerShell in the `Server` folder and run:

```powershell
$adminPassword = Read-Host "New admin password" -AsSecureString
$adminPasswordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($adminPassword)
try {
  [Runtime.InteropServices.Marshal]::PtrToStringBSTR($adminPasswordPointer) | node scripts/hashAdminPassword.js
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($adminPasswordPointer)
  $adminPassword.Dispose()
}
```

Enter a **unique password of 8 to 16 characters**. The terminal hides what you type. Copy the **entire single-line hash** that the command prints, including the colon. Keep the password itself so you can type it on the sign-in page.

## 2. Update local access

Open `Server/.env` and set these two lines:

```dotenv
ADMIN_EMAIL=admin@shivexalights.in
ADMIN_PASSWORD_HASH=PASTE_THE_NEW_HASH_HERE
```

Replace the placeholder with the printed hash. Save the file and restart the local backend. The local frontend at `http://localhost:5173/admin` uses this backend only when its `VITE_API_URL` points to `http://127.0.0.1:5001/api`.

## 3. Update production access

In Render, open the **backend web service** and select **Environment**. Edit or add `ADMIN_EMAIL` and `ADMIN_PASSWORD_HASH` with the same email and the hash you generated for the production password. Select **Save and deploy** so the running backend receives the new values. Check that the deploy succeeds before signing in at `https://www.shivexalights.in/admin`.

The production variables live in Render. Editing the local `.env` or the tracked `.env.production.example` does not update the running service. A frontend redeploy is unnecessary when only these two backend variables change and the latest login code is already live.

Do not put the plain password, hash, or backend environment variables in the frontend repository. Do not commit `.env` or paste credentials into screenshots. After changing the password, existing admin sessions may remain valid until their 30-minute expiry or a backend restart.

For everyday sign-in, see [Admin login](./ADMIN-LOGIN.md). [Render environment variable guide](https://render.com/docs/configure-environment-variables)
