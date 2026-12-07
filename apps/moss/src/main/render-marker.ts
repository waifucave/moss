// The marker the signed-out Account scene of the renders writes in the render folder while it is drawn (test-runs.ts); the fake engine's
// `account.status` reads it (scripts/render.ts passes its path). Its own file so the render script can import it without Electron.
export const ACCOUNT_SIGNED_OUT_FILE = ".account-signed-out";
