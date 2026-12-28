# Key backup and account recovery

The identity key is the only thing that opens an account's message history. It
is an ECDH P-256 key pair generated on the device; the private half is wrapped
with a key derived from the account password and kept in the device's
IndexedDB. Nothing about it ever reached the server, so losing the phone meant
losing the account: `/v1/me/key/reset` deliberately refuses to install a new key
once the account has messages, which is right, but left nothing to recover from.

This document describes the recovery path added in this change.

## What the person gets

1. In **الإعدادات ← نسخة احتياطية للمفتاح**, "إنشاء كود استرداد" produces a
   recovery code: 20 random bytes (160 bits) written as 32 Crockford base32
   characters in eight groups of four, for example
   `MH6X-6WKN-9VSK-29KG-H2WM-0AK5-R42N-JXQ1`. The alphabet leaves out I, L, O
   and U, so nothing in a written code is easy to misread.
2. The code is shown once. The app asks for it back before it uploads anything:
   a code nobody wrote down is not a backup.
3. The app wraps the private key with a key derived from the code
   (PBKDF2-SHA256, 310,000 iterations, 16-byte salt) and uploads only the
   ciphertext to `POST /v1/me/key/backup`. The blob is about 600 bytes.
4. "تنزيل نسخة مشفرة" saves the same ciphertext as a `.json` file, for someone
   who wants a copy that does not depend on the server at all.

On a new phone: sign in with the account password. The app finds that this
device has no key and that the account already has one, and instead of
generating a useless new key it asks for the recovery code. The code unwraps the
blob, the app checks the recovered key against the key the server publishes for
the account, then stores it on the device wrapped with the account password. The
chat list opens and the history decrypts as usual.

If the account has **no** message history yet, the recovery screen offers "مفيش
عندي كود", which asks the server for a key reset. That still works while the
account is empty, so a person who never made a backup is not stuck.

## What the server holds, and what that costs

The server holds ciphertext, the salt, the IV, the iteration count and the
public key. It never sees the recovery code, the derived wrapping key or the
private key. A dump of `user_identity_key_backups` opens nothing on its own: the
code carries 160 bits of entropy, so the blob cannot be brute-forced even with
the whole table.

The trade-off, stated plainly: **whoever has the recovery code and the account
password can read the account's history.** That is true of any account that can
be recovered at all. It is why:

- the code alone is not enough: fetching the blob needs a signed-in session, so
  an attacker also needs the password;
- the password alone is not enough: a new device still cannot produce the key,
  and the server still refuses a reset once the account has history;
- the code is shown once and cannot be read back from the server or the app. If
  it is lost, the old messages are lost with it, and the app says so on the
  screen rather than after the fact;
- "تغيير كود الاسترداد" re-wraps the same key under a new code and replaces the
  blob, so an old code stops working.

Message encryption is untouched. A conversation key is still derived by ECDH
between the two identity keys, and the admin copy still works exactly as before.
This change adds a second way to *store* the same private key, not a second way
to encrypt anything.

## What is stored where

| Thing | Where | Who can read it |
| --- | --- | --- |
| Identity private key | device IndexedDB, wrapped by the account password | the device |
| Device unlock copy | device IndexedDB, wrapped by a non-extractable device key | the device |
| Recovery blob | `user_identity_key_backups` in D1 | nobody without the recovery code |
| Recovery code | paper, or wherever the person keeps it | the person |

## Limits worth knowing

- Losing the phone, the password **and** the code loses the account. There is no
  support path that can decrypt history, by design.
- A backup made on an account whose key later changes (only possible while the
  account has no history) is rejected on restore instead of installing a key the
  server does not use.
- The downloaded file is the same ciphertext as the server copy; it is useless
  without the code and it is not encrypted any further.
- The Android WebView may not honour an `<a download>` for a blob URL. If the
  download does nothing on a phone, the server copy is still there and the
  recovery code still works.

## How to test it by hand

1. Create a backup in settings, write the code down, confirm it.
2. Clear the app's site data (or install on a second phone), sign in with the
   same account and password.
3. The recovery screen appears instead of a chat list. Enter the code with the
   dashes removed and in lower case; it should still open.
4. Check that the old messages decrypt and that a new message still reaches the
   other side.
5. Enter a wrong code once: it must fail without changing anything on the
   account.
