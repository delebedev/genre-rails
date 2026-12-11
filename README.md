# Rails

Music genres drawn as rails through time. Each genre is a line that branches off the one it came from; a fixed needle marks the year, and whatever rail sits under it plays a record from then.

**[dlebedev.com/made/rails](https://dlebedev.com/made/rails/)**

[![Rails: jungle in 1994, with the rails it came from and led to](docs/screenshot.png)](https://dlebedev.com/made/rails/)

## What you can do

- **Tune and travel.** Drag sideways to change genre, down to move through the years.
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

The genre list in `data/genres.json` is prebuilt. To rebuild it from Wikipedia (slow the first time, cached after):

```sh
python3 tools/build_data.py
```

## Where things come from

- **Genres, origins, places and dates:** Wikipedia's music genre infoboxes, CC BY-SA.
- **Which records belong to a genre and year:** MusicBrainz tags.
- **The 30-second previews:** the iTunes Search API.

Records are looked up live in the browser, so a quiet moment usually means one of those services is busy.
