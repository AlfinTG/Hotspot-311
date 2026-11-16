# City 311 Dashboard

I put the borough counts on a page for the morning operations meeting.
The desk can narrow it down to a single problem or borough.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open http://127.0.0.1:8000/ from the computer serving the folder. The
bundled file is a sample from NYC Open Data. Use **Open CSV** for another
extract with the same columns. The browser reads that file locally.
