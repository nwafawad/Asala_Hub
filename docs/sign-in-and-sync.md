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
    Send -->|Course access ended| Held["Keep the saved answer on this device"]
    Held -->|Access restored, work reviewed and added to queue| Queue
    Send -->|Edit rejected| Review["Review the failed change"]
```

**Draft** means you still need to submit. **Queued** means the device has saved the submission for delivery. Wait for **Submitted** before assuming the server has it. On a campus network, that receipt confirms delivery to the campus server. The campus server forwards the work to the cloud separately.

## What should I do next?

| What you see | What to do |
| --- | --- |
| The app is offline | Keep working on previously opened material. Leave the device data intact. |
| The screen is locked | Unlock with your account password or configured PIN. A PIN unlocks this device only. If the app needs server credentials, use the password. |
| **Sign in to sync** | Check the displayed email. Enter the account password, or choose **Keep working offline** and return later. The same option is available from **Sync Now** for queued work. |
| **No courses saved on this device** | Sign in online and choose **Refresh courses** to download your courses. If you already saved lessons before the upgrade, you can keep working on them offline. |
| **No courses assigned yet** | Ask your administrator to check your cohort and its courses, then choose **Refresh courses**. |
| A connection error | Give the server time to respond. Queued uploads retry automatically with a usable session. If a password prompt timed out, retry it when the server is reachable. |
| The password is rejected or the account differs | Check the account with your institution. Leave the original browser data in place, especially after a password reset. |
| **Recover saved work** | Enter the password you used to save the work. If you cannot remember it, select **Continue and recover later**. The work stays on this device. Select **Recover saved work** at the top of the app when you remember the password. Keep the browser data intact. |
| **Sign in again** after another tab changed the account | Copy any open text before signing out of this tab. Saving and sync are paused here. Sign in again with your current password. |
| Two answers to the same assignment | Open **My work** to review the older answer and download its files. The newer answer stays in the editor. The older copy will not upload over it. |
| Course access ended | [Review the saved upload](#if-course-access-ended-before-delivery) after an administrator restores access. |
| An edit conflicts with another version | Open the assignment and compare the saved work with the server copy. See [assignments and grading](03-frontend.md#assignments-and-grading). |

## If course access ended before delivery

1. Open **My work** and choose **Needs review** to find the saved answer and its files. Ask your administrator to check your course access.
2. Once access is restored, sign in online and choose **Refresh courses**. Open **Sync Queue** and select **Review saved work** on the failed item.
3. Check the answer and attachment names. If they are correct, choose **Add to sync queue**. The app checks access and the assignment again. Wait for **Submitted** to confirm delivery.

If the task has changed, a newer draft exists or the answer is already graded, keep the saved copy and check with your educator. **Sync Now** alone cannot resend an item refused because access ended.

## Before going offline

Sign in online first. If prompted to **Create your password**, choose and confirm a personal password, then select **Save password and sign in**. Wait for the course list to refresh and open the lessons you need. Hosted recordings need a connection. A new tab may ask for your password even if the original tab could reload without it.

**Keep site data and the app installed while work is pending.** A server backup cannot recover a draft that never reached the server.

For technical details, see [how login works](09-security.md#online-login-and-token-rotation), [how sync resumes](06-sync-engine.md#reconnecting-with-queued-work) and [how to check a slow connection](08-deployment.md#diagnosing-a-slow-sign-in).
