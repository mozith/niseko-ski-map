# Niseko Easy Way

An unofficial phone map for Niseko United (Grand Hirafu, Hanazono, Niseko Village, Annupuri), made for beginners:

- shows where you are and which way the phone points
- names the run you are on and warns when it is above your level
- gives the easy-runs way to any lift, step by step, and flags lifts whose top has no easy way down

It is a plain web page. Open it on a phone, allow location, and add it to the home screen.
Your location stays on the phone; nothing is sent anywhere.

**Not official.** It can be wrong, and it does not know which lifts or runs are open. Always follow the signs and ski patrol.

## Layout

- `docs/` the page itself (served by GitHub Pages)
- `tools/build_data.py` builds `docs/data.json` and `docs/hillshade.png` from an OpenStreetMap extract and GSI height tiles
- `tests/routes.test.js` checks the way-finder: `node tests/routes.test.js`

## Credits

- Runs, lifts and places: © OpenStreetMap contributors, Open Database Licence (ODbL)
- Heights: Geospatial Information Authority of Japan (GSI) elevation tiles
- Map drawing: Leaflet
