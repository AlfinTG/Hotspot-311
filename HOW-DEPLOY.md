# Put Hotspot 311 on Render

You need a GitHub account and a Neon account. The page works without a database.
The desk needs the database.

1. Go to render.com and sign in with GitHub.
2. Press **New**, then **Blueprint**. Pick the `AlfinTG/Hotspot-311` repository.
   Render reads `render.yaml` by itself.
3. Render asks for `DATABASE_URL`. In Neon, open your project, press **Connect**,
   and copy the connection string. Paste it into Render. Nothing secret goes in
   the repository.
4. Press **Apply**. Wait for the first build to finish.
5. Open the link Render gives you. Check `/api/health`. It must say `"db": true`.
   If it says `false`, open the Neon value again and check the whole string.
6. Free services sleep after some time with no visits. Open the link once before
   a demo to wake it. The first load can take a few seconds.

The app needs data in the database once. If the desk is empty, open a terminal
and run `npm run seed` with the same `DATABASE_URL`.

## Make the database real

The deploy needs one environment variable: `DATABASE_URL`.
Set it in the Render service settings (or in your shell for local work).
Never put it in the repository.

Seed the 8,000 New York cases once:

```
DATABASE_URL="your-connection-string" npm run seed
```

Run it again any time; it will not duplicate rows.

Check that it worked:

```
curl https://your-app.onrender.com/api/health
```

The answer must contain `"db": true`.

```
curl https://your-app.onrender.com/api/summary
```

The `totals.total` value must be `8000`, and `totals.open` must be `257`.
If `totals.total` is `0`, the database is empty and the page will show the
saved file instead; run the seed command again.
