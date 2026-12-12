# Rails

Music genres drawn as rails through time. Each genre is a line that branches off the one it came from; a fixed needle marks the year, and whatever rail sits under it plays a record from then.

**[dlebedev.com/made/rails](https://dlebedev.com/made/rails/)**

[![Rails: jungle in 1994, the route to it in solid ink, and a record passing under the needle](docs/screenshot.png)](https://dlebedev.com/made/rails/)

## What you can do

- **Tune and travel.** Drag sideways to change genre, down to move through the years.
- **Read it like a print.** The line you are on is solid ink: the way history got there from the root, and what branches off it. Every other rail is a tint, a screen of dots in its ink, each ink at its own angle. With the sound on, the record is cut into its rail like a groove: the rail swells with the loudness of each moment and slides under the needle as it plays.
- **Start anywhere.** Search takes a genre (`drill`), an artist or DJ (`tiësto`), a place (`detroit`), a year, or a night (`pirate station 2013`).
- **Move on.** `↓` plays the next record further down the same rail.
- **Leave it running.** The next few records are found and fetched ahead, so moving on is instant and a phone carries on with its screen off, with the title, sleeve and next button on the lock screen.
- **Ride.** The chart carries you forward in time, taking switches onto genres that grew out of the one you are on. `♥` pulls it towards what you keep.
- **See the record.** Tap the sleeve and it is printed as halftone dots in four inks. The dots are particles: they leave the sleeve and become a globe of spectrum hoops, a record whose grooves are the song's loudness, a landscape, the genre's name. The preview is measured first (tempo, beats, spectrum), so everything moves on the song's own beat.

![The globe: sixty hoops, each a slice of the spectrum](docs/scene.png)

## Run it

No build step and no API keys: plain ES modules, a canvas for the chart and WebGL 2 for the record.

```sh
python3 tools/serve.py        # http://127.0.0.1:4747/
```

To judge a change to the look, shoot the page in a set of states before and after (headless Chrome, no packages), then compare them side by side in `shots/index.html`:

```sh
node tools/shots.mjs before
node tools/shots.mjs after    # --only chart shoots just the states with "chart" in the name
```

Three address parameters exist for this: `?scene=12` opens the record scene 12 seconds in, `?sound` asks for sound on arrival, and `?tints=flat` or `?tints=screen` picks how the rails off the route are printed (a device that cannot keep up with the dot screens falls back to flat tints by itself).

The genre list in `data/genres.json` is prebuilt. To rebuild it from Wikipedia (slow the first time, cached after):

```sh
python3 tools/build_data.py
```

## Where things come from

- **Genres, origins, places and dates:** Wikipedia's music genre infoboxes, CC BY-SA.
- **Which records belong to a genre and year:** MusicBrainz tags.
- **The 30-second previews:** the iTunes Search API.

Records are looked up live in the browser, so a quiet moment usually means one of those services is busy.
