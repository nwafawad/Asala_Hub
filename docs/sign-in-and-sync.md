# Getting back online with saved work

Keep Asala Hub open and unlocked on the device where you worked. If you see **Sign in to sync** (**سجّل الدخول للمزامنة**), select it and enter the password for the account shown. You can stay on the current screen. If the app already has a usable session, it sends queued work automatically when due.

## What happens to my assignment?

```mermaid
flowchart TD
    Draft["Draft saved on this device"] -->|Submit| Queue["Queued on this device"]
    Queue --> Online{"Connected and unlocked?"}
    Online -->|No| Wait["Keep working locally"]
    Wait -->|Reconnect and unlock| Online
    Online -->|Yes| Session{"Can the app use or renew your session?"}
    Session -->|Yes| Send["Send when due"]
    Session -->|Password needed| Login["Select Sign in to sync"]
    Login -->|Same account verified| Send
    Login -->|Keep working offline| Queue
    Send -->|Matching receipt| Done["Submitted to the receiving server"]
    Send -->|Connection interrupted| Retry["Keep the same submission and retry"]
    Retry --> Online
    Send -->|Edit rejected| Review["Review the failed change"]
```

**Draft** means you still need to submit. **Queued** means the device has saved the submission for delivery. Wait for **Submitted** before assuming the server has it. On a campus network, that receipt confirms delivery to the campus server. The campus server forwards the work to the cloud separately.

## What should I do next?

| What you see | What to do |
| --- | --- |
| The app is offline | Keep working on previously opened material. Leave the device data intact. |
| The screen is locked | Unlock with your account password or configured PIN. A PIN unlocks this device only. If the app needs server credentials, use the password. |
| **Sign in to sync** | Check the displayed email. Enter the account password, or choose **Keep working offline** and return later. The same option is available from **Sync Now** for queued work. |
| A connection error | Give the server time to respond. Queued uploads retry automatically with a usable session. If a password prompt timed out, retry it when the server is reachable. |
| The password is rejected or the account differs | Check the account with your institution. Leave the original browser data in place, especially after a password reset. |
| **Your password changed** | The server accepted the new password, but the work on this device is protected by the previous one. Keep the browser data and ask your institution for help. |
| A submission needs review | Open the assignment and compare the saved work with the server copy. See [assignments and grading](03-frontend.md#assignments-and-grading). |

Before going offline for the first time, sign in online and open the lessons you need. A new tab may ask for your password even if the original tab could reload without it. **Keep site data and the app installed while work is pending.** A server backup cannot recover a draft that never reached the server.

For technical details, see [how login works](09-security.md#online-login-and-token-rotation), [how sync resumes](06-sync-engine.md#reconnecting-with-queued-work) and [how to check a slow connection](08-deployment.md#diagnosing-a-slow-sign-in).
