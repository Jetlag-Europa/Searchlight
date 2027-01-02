# Map Creator

Makes a game's map from a place name, a drawn area or a file. Everything runs in the browser;
the components are in `src/components/creator`.

## Parts

| Where                             | What                                                                  |
| --------------------------------- | --------------------------------------------------------------------- |
| `state/`                          | The map (`CreatorDoc`), every change to it (`reduce`), undo, saving   |
| `build/`                          | Downloads a draft for a play area and keeps it up to date             |
| `catalogue.ts`                    | Everything there can be questions about                               |
| `sources/`                        | Asks the map services and turns answers into stations, places, shapes |
| `geometry/`                       | Cropping, simplifying and joining outlines                            |
| `import/`                         | Reads KML, GeoJSON and CSV files                                      |
| `checks/`, `readiness.ts`         | Tips on what could be better                                          |
| `assemble.ts`, `kml.ts`, `kmz.ts` | Turns the map into a game file or a My Maps file                      |

## From a name to a game

1. `sources/geocode.ts` finds the place, `sources/outlines.ts` its border, without the sea.
2. `startMap` (`build/build.ts`) opens a map with settings that suit the area and a list of what
   to download (`doc.downloads`). The list is saved with the map, so it goes on after a reload.
3. `keepDownloading`, started with the page, runs what the open map waits for. `Downloads`
   (one per play area) tries again when a service is busy and reports to `$jobs`.
4. Each result goes through `dispatch`, to every step of the history that has the play area it
   was for. A question removed meanwhile is no longer in the `downloads` of that step, so it only
   comes back when that is undone. `state/curate.ts` then decides what is in the game: nothing is
   deleted, only switched off with a reason, and changes made by hand win.
5. `assembleGame` makes the game. `readiness.ts` checks it after every change.

Station spacing defaults to zero for every map size. `changeArea` keeps the spacing and
reconsiders automatic transport choices when no stations remain. Above 500 zones it can
temporarily drop buses until the area shrinks again (`stationRules.unthinned`). `$rechosen`
tells the user. Questions about missing regions stay listed as `none` and come back with an
area that has them.

A question that takes the place of another (`loadLayer` with `replaces`) isn't in `downloads`: the
old one stays as it is until the new one is there, and a map opened again knows nothing of it.

Until a question arrives for the new area it is `isOutdated`; `$missing` (`build/missing.ts`)
lists those that failed, for the panel, the tips and Finish alike. `sources/parts.ts` sees to it
that only the added part is asked for; the answers for the rest are kept by the browser for a day
(`sources/net.ts`).

## Services

Overpass is asked first for places, stations and lines. QLever is for borders and how well known a
place is, and in countries also for lakes and which regions there are. The other one is asked when
the first is slow or fails (`firstAnswer`). Both ask for the same tags, from one list
(`sources/osmTags.ts`). When Overpass was slow or failed, QLever goes first for a while
(`overpassFirst`); after "too many requests" Overpass isn't asked at all then.
Transitous knows the timetables, Photon finds places, Wikipedia (through Wikidata) tells what is
well known. Our own `fare-zones.jl-e.org` has the fare zones and tickets. Nominatim is only asked when the user
presses a button, as its rules want it.

**What a service didn't say is unknown, not "no".** Where a rule needs to know how well known a
place is (`wikipedias`) and that couldn't be found out, the place stays as it was on the map, and a
new one is listed as doubtful. Counts are kept per item, so a changed area asks only for new ones.
A source that others can stand in for reports itself with `ctx.lacks(name)`, which is kept in
`doc.downloads` and becomes a tip. None can stand in for the one the map's stations are from
(`ctx.onMap`): they would get other names and ids. Then the download fails and the map stays.

## Onto Searchlight

`uploads.ts` adds a map to Searchlight or updates its game, one upload per map, also while another
map is open. `doc.replaces` then says which game the map is. An update names the revision the map
goes on from (`revisionId`), so it never replaces one its author hasn't seen.

**Zones and places keep their ids once they are published** (`state/publishedIds.ts`): running
sessions know switched off zones by them. So an id is never given to another zone, not even when
its own is gone.

## To add…

**A category**: an entry in `CATALOGUE`; `place` and `line` fill in what most have. Its `source` is one of

- `placeRule({ tags })`: places by their tags. `judge` sorts out doubtful ones, `bonus` helps
  ranking. Other tags they look at go in `reads`; reading any other one is a type error.
  What names give away is in `sources/placeNames.ts`: add words there to judge a kind better.
  `draftWhen` keeps it out of a first draft where there is nothing real: mountains in a flat city.
- `{ ways, as }`: lines by a tag filter, all as one or each by its name.
- `{ routes }`: transit lines.
- `{ load }`: anything else, as a function.

`draftIn` says for which sizes a new map has it.

**A source of stations**: a `StationSource` (`sources/stations/source.ts`) in its own file, listed
in `STATION_SOURCES`. If it knows `buses`, their `priority` says when it is asked. Stops of all sources are joined by `sources/stations/merge.ts`.

**Fare zones of another network or country**: nothing here. The
[fare-zones](https://github.com/Jetlag-Europa/fare-zones) repo collects them once a week and
serves all networks in the same way; a source is added there, and the Creator finds it by the
area it is in. Its README has the format; maps are saved with its ids. `lookUpFareZones`
(`sources/fareZones.ts`) gives each station the zones of the stop with its name, or of the one right
there, but trains never those of a bus stop. Bus stops are in a file of their own, loaded only for
maps with buses. The zones are chosen as a station rule (`stationRules.fareZones`), next to the
kinds of transport and the spacing.

**Tickets**, such as a rover or a travelcard, come from the same service; none is hardcoded here.
Each names the networks it is valid in. A chosen ticket is one of the chosen fare zones, as
`ticket:<id>`, but stations keep their `tickets` apart from their `fareZones`: unknown zones are no
reason to leave a station out, while a ticket only lets in what it covers. Only the chosen tickets
are looked up with the stations (`build/fetchedStations.ts`), and when one can't be, the stations
don't load either. The page for choosing looks up the others. On the start screen tickets are found
next to places (`tickets.ts`) and start a map of all they cover; a nationwide one asks for a part of
the country.

**Departures of another country**: nothing here. The
[frequencies](https://github.com/Jetlag-Europa/frequencies) repo cuts timetables into files for squares
of the map, with every departure to the minute; its README has the format. `countDepartures`
(`sources/departures.ts`) finds the stop for each station and counts what leaves in the best direction at
the time of the game, and the longest wait. Both are kept with the stations, and the limit is a station rule
(`stationRules.departures`), so moving it needs no download. `null` means that no timetable has the
station, and a missing count that it wasn't looked up; neither is the same as 0. Every operator's timetable
ends on another day: for one that isn't out yet, `dayFor` takes another day. `keepDepartures`
(`build/departures.ts`) counts for stations that come later, and once more for a map that is opened again. By
itself it only adds counts that are missing: newer ones that would change a station, in any undo step, wait for
the user to accept the tip.

**Accessibility of another region**: nothing here. The
[accessibility](https://github.com/Jetlag-Europa/data/tree/main/datasets/accessibility) collector refreshes step-free station data
once a week from open sources (starting with Great Britain via TfL, UK metro/tram operators, and
OpenStreetMap fallback) and serves `v1/regions.json` + `v1/regions/<id>/stations.json`.
`lookUpAccessibility` (`sources/accessibility.ts`) matches stations by OSM id or name + distance
with strict mode likeness (never matching bus stops to rail stations) and keeps raw per-mode/per-line
scopes on each station (`accessibility.ts`). Modes outside a region's covered `modes` (such as buses)
are treated as not assessed rather than unknown. `keepAccessibility` (`build/accessibility.ts`) loads
lazily when the Step-free panel is opened or a rule is set, fills missing stations silently, and
waits for user confirmation before changing already-assessed stations. Hosts can review partial
stations with keep/exclude verdicts and player-facing notes (`accessDecision`), which persist in
`.game.json`, Discord rules text, and KML export.

**A source of places**: a `PlaceSource` (`sources/types.ts`), listed in `sources/places.ts`. It says
which categories it `has` and finds places by category; they need no OpenStreetMap tags. The first
source of a category has to answer; when another one fails, a tip says so.

**Regions** come in sets, one per admin level or kind of place (`sources/regions.ts`). A set with
gaps is filled up with coarser regions (`sources/regionGaps.ts`), and a first draft never has one
that leaves zones out.

**What is special about a country's regions**: an entry in `sources/countries.ts`: what they are
called (words in their own names come first), which level towns are, and official regions that OpenStreetMap lacks, such as UK wards.

**A tip**: a function in `checks/` that returns a `Tip`, called from `findTips`. Give it a `fix`
where one click can do it.

## Names

`names.ts` is the only place that compares names. `shareName` says whether two stations are the
same one, whoever wrote the name; stations keep their other names in `altNames`.
