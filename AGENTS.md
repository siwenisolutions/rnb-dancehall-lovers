# Read this first if you are an AI working on this code

This is the website, the CRM (`/admin`), the vendor workspace (`/vendor`) and the API of **RnB Dancehall Lovers**, built by Siweni Innovative Solutions. It is live and takes real people's details.

## The rules, in order

1. **Change only what was asked.** Do not restyle, rename, move, tidy or "improve" anything else. Working code, content, data and screens stay exactly as they are.
2. **Read before you write.** Find the code that already does the job and extend it. If a helper exists, use it. Never add a second copy of something.
3. **When you replace something, delete the old version in the same commit**: markup, styles, scripts, settings, routes. No commented-out code, no `old`/`v2` files, no overrides stacked on top of old rules. An old rule left behind comes back later, and that has already happened here.
4. **Search the whole repo for a colour, class, label or function before and after changing it.** Every place that shows it must match.
5. **One design.** Use the colours, fonts, spacing, buttons, tags, pop-ups and icons that are already there. Do not bring in a new library or a second style of the same component.
6. **Never mix databases.** Each project has its own (see below). Never point one project at another's database, copy tables across, or create a second database because the first is hard to reach.
7. **Never delete or overwrite live data** (rows, tables, photos, tickets, orders) unless the owner names exactly what must go. Database changes only add: `ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`.
8. **No fake things.** No sample data, test tickets, pretend payments, invented numbers or reviews, and no "coming soon". If something cannot work yet, leave it out and tell the owner.
9. **No secrets in the code.** Keys, passwords and tokens live in the hosting dashboard. Never print, commit or paste one. Card numbers never touch our servers.
10. **Test before you publish**, on a phone size (390 wide) and a computer (1440 wide), and look at the pictures. Then check that the publish itself succeeded: a push is not live until the build is green.

## How it must look and read

- No shadows, except on buttons and pop-ups. Rounded button edges. No emojis: line icons only, and real company logos.
- Real photos of the brand only. Never stock pictures.
- Plain words. Short labels. No technical words on any screen, and no hints or subheadings that nobody needs.
- Messages slide in at the top and go away. Important questions open in the middle.
- People stay inside the product: outside pages open in the in-app browser.
- Every tap target is at least 44 pixels high. Nothing may scroll sideways on a phone.

## Seasonal themes

`season.js` picks the theme from the date in Zimbabwe (New Year, Christmas, Valentine's, Easter, Independence Day, Halloween). It only adds decoration; it never changes layout or brand colours. The same file is used in the website, the R&B app and Mukoto. Change it in one place and copy it to the others. Preview any season with `?season=christmas`.

## This project

| | |
|---|---|
| Database | Neon project **rnb** (`DATABASE_URL`). The website, CRM, vendor workspace and R&B app all use this one database through this API. Mukoto has nothing to do with it. |
| Tables and columns | Only in `db.js`. A new column goes in the statements **and** in `CRITICAL_REPAIRS`, and `SCHEMA_VERSION` goes up. |
| Photos and files | The storage bucket through `storage.js`. Company documents are private and never served from `/media`. |
| Shared helpers | `shared.js` (tokens, limits, phone numbers), `public/js/common.js` (website), `public/js/ui.js` (toasts and pop-ups). |
| Styles | Website: `site.css`. Vibes: `gallery.css`. CRM: `admin.css` then `admin-cavalry.css`. Vendor: `vendor.css`. |
| Site text | Editable in the CRM (`content.js`). Never hard-code words that can be edited there. |
| Tests | `node --test test/*.test.js` |
| Publish | Push to `cloudflare` only (pushing a second branch at the same moment makes its build fail). Cloudflare builds it. Check the "Workers Builds" result on the commit. |

### Things that must stay as they are

- Likes, comments and posts from the R&B app live in `appfeed.js` (tables `app_*`), one copy for all three apps. The key of a post (`u12`, `f3`, `p3-0`...) is explained at the top of that file: never change how a key is made, or its likes and comments are lost.
- Story rings are lime, mint and light blue. One value, `--ring` in `site.css`, used by every ring. Never pink, orange and yellow: that is Instagram's look and the owner refused it.
- Items without a price show **Ask on WhatsApp**. Items with a price show **Checkout**.
- Ticket phases change by date and by stock on their own (`tierstock.js`). There is no switch.
- An order is paid only when the payment company itself confirms it, for the right order and the full amount.
- A vendor sees only their own rows. Every query in `vendorportal.js` is limited by the vendor's own id.
- What the app shows of a vendor comes only from `publicVendors` in `vendors.js`: never add a phone number, email, contact person, note, fee or payment to it.
- Only R&B Dancehall Lovers posts merch and tickets in the app. The posts route drops the event and product of anyone else, and a business account cannot send any in.
- The Operations page has its own login and three places at most.
- The R&B app reads the same API. Do not rename or remove a field without changing the app in the same piece of work.

- R&B Dancehall Lovers is one account in `buyers` (`official`), with no email or password. People chosen in the CRM (Photos, "Who posts as R&B Dancehall Lovers") act for it from their own login: `people.js`. Never give it a password.
- A business account is also a row in `buyers`, run by `owner_id` and with no email or password. Business accounts are by invitation only (CRM, Vendors, "Business accounts in the app"): `organisers.js`. Lists and counts of people leave these rows out (`owner_id IS NULL`).
