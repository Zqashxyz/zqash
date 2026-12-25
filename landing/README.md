# zqash.xyz

Landing page and How it works. Static files, no dependencies, no outside requests.

```
node src/build.mjs                     # into dist/
node test/landing.mjs <chrome> [address]   # links, console, widths. Without an address it serves dist itself
deploy/deploy.sh <ssh key> <root@server> [rollback]
```

- `src/build.mjs`: texts and sections, `src/how.mjs`: How it works, `src/art.mjs` and `src/parts.mjs`: drawings, `src/site.css` and `src/doc.css`: styles.
- `static/js/config.js`: addresses of the app and X.
- `deploy/site.caddy`: headers. The page has one inline script, it is allowed by its hash.
- Terminal marks belong to their owners. Fonts: OFL, licenses are next to them.
