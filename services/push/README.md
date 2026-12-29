# Paired phone notifications

The environment signs in. Each phone app makes a separate Ed25519 registration key for its installation. On its authenticated link it calls `phone.push` with `{v:1, front?, off?, registration?:{app,env,token,publicKey,at,signature}}`. A first call without registration returns the account, environment device ID and phone ID. The phone checks both device IDs against the link. It signs the UTF-8 lines below, joined by LF with no trailing newline. The timestamp is Unix milliseconds.

```text
moss/phone-push/1
account
device
phone
app
env
token
at
```

The service checks the caller’s signed device kind, revocation, account, claim age and signature. A token’s first registration pins the public key in a separate token object. A second account needs a fresh claim signed by that same phone. The per-account target also names the environment, so another environment cannot deliver to it. A token pin survives target removal and contains no payload. This is first-use registration, without provider attestation.

A successful link response contains `{v:1,status:"registered",kid,key}`. The key stays in the device secret store and the phone’s local protected storage. The service receives only `{badge,sealed:{[phone]:{kid,nonce,ciphertext}}}`. Binary fields use unpadded base64url. AES-256-GCM uses a fresh 12-byte nonce and appends the 16-byte tag to the ciphertext. The plaintext holds title, body and optional bot/session IDs. Presence is transient and expires after 20 seconds. Existing browser and count-only sends never include paired targets.

## Owner setup

Start at the repository root with the packages installed and the private env file from [Deploying the services](../../docs/services-deploy.md). Keep the account signing key and any existing VAPID pair. If both VAPID lines are missing, use `scripts/pinned-bun scripts/services/deploy.ts --generate MOSS_VAPID_PRIVATE_KEY --out ~/moss-vapid.env`. Merge both lines from that private file, then remove it. The deploy needs Apple and Web Push settings. Firebase is optional for an iPhone-only setup.

1. In Apple Developer, check paid membership. Under Certificates, Identifiers & Profiles, enable Push Notifications on both app IDs below and register the two matching extension IDs with the suffix `.notify`. Use a separate shared Keychain group per app and extension, the app ID plus `.push` with the team prefix. Keep the existing app and pairing groups. Refresh signing profiles for all four targets.
2. In Apple Developer → Keys, create an APNs key for sandbox and production. Download the private file once. In the private, owner-only `~/moss-services.env`, set `MOSS_APNS_PRIVATE_KEY` to the single-line base64 body of the PKCS #8 file, `MOSS_APNS_KEY_ID` to the key ID, and `MOSS_APNS_TEAM_ID` to the membership team ID. Set `MOSS_APNS_TOPIC_MOSS=com.waifucave.moss.ios` and `MOSS_APNS_TOPIC_CODE=com.waifucave.moss.code.ios`.
3. In `apps/ios`, run `xcodegen generate --spec project-real-push.yml` to opt in. Sign both apps and their embedded extensions. The spec sets `MOSS_PUSH_ENV=sandbox` and `MOSS_APS_ENV=development` for development profiles, including direct Release installs. For distribution, set both to `production`. Run `xcodegen generate --spec project-real.yml` for the regular build without APNs, push groups or extensions. The free-team project also leaves push off.
4. In Firebase Console, create one project and add Android apps `com.waifucave.moss.android` and `com.waifucave.moss.code.android`. Put each client’s `google-services.json` in its own ignored directory, respectively `apps/android/moss/src/real/assets/` and `apps/android/code/src/real/assets/`. Build the real variants. Without this file the apps run without FCM.
5. In Google Cloud Console, enable the Firebase Cloud Messaging API for that project. In Firebase Project settings → Service accounts, generate the server private key. Set `MOSS_FCM_SERVICE_ACCOUNT` in the same private environment file to the compact, single-line JSON. Never put this file in an app. Keep the existing account, Cloudflare and VAPID settings from `services/deploy.env.example`.
6. From the repository root, first run `scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --only accounts,push --strict`. Fix any missing names. The owner runs `scripts/pinned-bun scripts/services/deploy.ts --env-file ~/moss-services.env --deploy --only accounts,push` in a real terminal and confirms there. With Wrangler login instead of an API token, add `--wrangler-login` to the real command only. Deploy accounts before push so new tokens include the environment kind. No automated deploy.
7. Sign in on the environment, open each paired app and allow notifications. Test one reply with the phone locked, tap it, then unpair and check that later replies stop. Repeat for MOSS Code with a question or a long-running session.

Provider references: [Apple membership capabilities](https://developer.apple.com/help/account/reference/supported-capabilities-ios/), [first unlock](https://developer.apple.com/documentation/security/ksecattraccessibleafterfirstunlockthisdeviceonly), [Keychain behavior after removal](https://developer.apple.com/forums/thread/36442), [FCM authorization](https://firebase.google.com/docs/cloud-messaging/auth-server), [data messages and size](https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type).
