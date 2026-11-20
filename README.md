# City 311 Dashboard

Read [PS.md](PS.md) for the challenge and [START-HERE.md](START-HERE.md) for a quick walkthrough.

I put the borough counts on a page for the morning operations meeting.
The desk can narrow it down to a single problem or borough.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open http://127.0.0.1:8000/ from the computer serving the folder. The
bundled file is a sample from NYC Open Data. Use **Open CSV** for another
extract with the same columns. The browser reads that file locally.
The bundled file holds the first 2,000 requests from each of four days, so it only covers the early part of each day.

The table is a quick look at recent requests. The closure figures and
timeline still need a second look. See [my notes](DEVLOG.md) and
[data source](DATA_SOURCE.md).
