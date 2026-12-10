# Family Secret Santa 🎄

## Before you host
1. Open `server.js` and edit the top section:
   - `FAMILY` — the 6 names and each person's password
   - `EXTRA` — the person who only receives a gift
2. Delete your old `data.json` (the new version creates a fresh, encrypted one automatically).

## Run it
```
node server.js
```
Open http://localhost:3000.

## How it works
- Picks are random only. On first start the server assigns everyone a person (never themselves, nobody picked twice) and secretly chooses who also gets the extra person.
- Each person's pick is encrypted with a key made from their own password, and the readable version is discarded. `data.json` only holds scrambled data plus who has opened theirs.
- Signing in with the right name + password unlocks that person's pick. It never changes, so signing in again shows the same result.
- 8 wrong passwords for one name from one device locks it for 10 minutes.

## Important: changing passwords or names
Passwords are used when the picks are first generated. If you change a password or the name list later, delete `data.json` and restart so everything is regenerated (this reshuffles all picks).

## About the encryption
`data.json` can't be read by opening it. But whoever controls the server and knows the passwords (you) could still write a script to unlock a pick. It keeps the file unreadable, it doesn't make the organizer unable to cheat. If you want to stay in the dark, don't run such a script.

## Starting over
Set an `ADMIN_KEY` environment variable, then:
```
curl -X POST https://YOUR-SITE/api/reset -H "Content-Type: application/json" -d '{"key":"YOUR_ADMIN_KEY"}'
```
(or stop the server, delete `data.json`, and start it again).