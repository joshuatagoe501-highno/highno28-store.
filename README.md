# Highno28 Enterprise store

The Highno28 Enterprise online store, deployed on Vercel.

- `index.html`: the store
- `admin.html`: the store admin (sign in with an admin account)
- `data.js`: connects both pages to the Highno28 Supabase database. Orders go through server functions that check prices and totals.
- `media/`: product photos, adverts and the welcome video. Photos uploaded in the admin are kept in Supabase Storage.
