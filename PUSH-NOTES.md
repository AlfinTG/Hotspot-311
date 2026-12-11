# Push notes

The `alfin` branch is built and tested in this workspace. The push was refused
because this machine has no GitHub login, so the branch is local only.

## What is waiting

14 commits wait on the local `alfin` branch: the six from turn 1, the Arijit
merge, the push notes, the dark screen, the desk fix, and the README and phone
fit. Run
`git log --oneline origin/alfin..alfin` to see the exact count and messages.

## Publish it

From a clone of https://github.com/AlfinTG/Hotspot-311 with your GitHub login:

```sh
git fetch origin
git checkout alfin
git pull --ff-only origin alfin    # only if the remote alfin branch moved
# copy the workspace branch in, or run the push from that workspace:
git push -u origin alfin
```

If you get this branch as a folder, not as a git clone:

```sh
cd Hotspot-311
git checkout alfin
git remote set-url origin https://github.com/AlfinTG/Hotspot-311.git
git push -u origin alfin
```

Never push these commits to `main` or `arijeet`. Merge to `main` only after the
demo, and only with Alfin's go-ahead.

## Check after the push

```sh
git fetch origin
git log --oneline -8 origin/alfin
```

The top commit must be the design commit. The branch must contain
`index.html`, `style.css`, `board.js`, `server/`, `tests/` and
`PUSH-NOTES.md`.

## If git still refuses

Use a personal access token with repo write as the password when git asks:

```sh
git push https://<github-user>@github.com/AlfinTG/Hotspot-311.git alfin
```

Do not commit the token and do not paste it into a chat.
