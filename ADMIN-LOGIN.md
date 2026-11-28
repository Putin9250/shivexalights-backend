# Admin login

## Production

1. Open [Shivexa Lighting Admin](https://www.shivexalights.in/admin).
2. Enter the email configured as `ADMIN_EMAIL` on the backend. The current intended email is `admin@shivexalights.in`.
3. Enter the **plain password you chose** when generating `ADMIN_PASSWORD_HASH`. Do not enter the hash.
4. Use **Show password** if you need to check your typing, then select **Sign in**.

For local testing, use `http://localhost:5173/admin` while both the frontend and the backend are running. Local access reads the backend's `Server/.env`. Production access reads the backend service's Render environment variables.

The admin session lasts 30 minutes. Refreshing the same browser tab keeps you signed in while the session is valid. Sign in again after it expires or the backend restarts. A new tab may ask you to sign in. Use **Log out** when you are finished.

## If sign-in fails

- **Admin sign-in has not been configured.** Set both `ADMIN_EMAIL` and `ADMIN_PASSWORD_HASH` in the backend service's Render Environment page, then choose **Save and deploy**. For local testing, set them in `Server/.env` and restart the backend.
- **Invalid email or password.** Check the configured email and type the original password used to generate the hash. If you no longer know it, generate a new hash with [Admin password setup](./ADMIN-PASSWORD-SETUP.md).
- **Could not sign in. Try again.** Check that the backend is running and that the frontend's API URL points to it. The local backend health URL is `http://127.0.0.1:5001/api/health`.

Keep passwords in a password manager. The login page has no password recovery email flow.
