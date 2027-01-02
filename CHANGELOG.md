# Changelog

Notable changes for players, game managers and server admins, newest first.
Lines marked **Upgrading** are for whoever runs a Searchlight server.
[Releases](https://github.com/Jetlag-Europa/Searchlight/releases) sum these entries up a few at a time.

## Step-free accessibility and game copies in the Map Creator (2027-01-02)

- **Step-free stations:** under **Hiding zones**, filter stations by **To platform** (step-free to the platform; manual ramps may be needed to board) or **To train** (level boarding without a manual ramp), backed by [Jetlag Europa Data](https://github.com/Jetlag-Europa/data/tree/main/datasets/accessibility). Starts with Great Britain (TfL detailed station accessibility, UK metro and tram systems, curated checks and conservative OpenStreetMap rail fallback), designed for additional regions without app changes.
- **Review partial stations with player notes:** partial stations (such as National Rail Category B, mixed-line hubs like Farringdon or Waterloo, and unverified OpenStreetMap tags) appear in a **Needs review** queue where hosts can inspect details, keep them with a player-facing note, or exclude them (freeing spacing slots for nearby step-free stations).
- **Bus stops stay untouched:** on Creator-generated maps, transport modes not covered by a region's dataset (such as buses) are treated as not assessed rather than unknown, so they are never wiped out or mixed into rail counts.
- **Make a copy of a hosted game:** **Edit a game** now offers a **Copy** button next to each game to start a detached variant (such as an accessible version of a regular game) without risking overwriting the original.
- **Export and round-trip:** step-free rules and host notes persist in `.game.json`, appear in **Copy rules** (with a live lift reminder where stations use lifts), and export to Google My Maps KML with colour-coded pins, descriptions, and a **Left out (step-free)** reference folder.

## Stations by how often something leaves, in the Map Creator (2027-01-01)

- **Departures:** under **Hiding zones**, choose the day and time of your game and how often something has to leave, such as every 60 min on Saturday 10:00 to 18:00. Stations with less are left out. What counts is the average towards one next station, with all lines together, or the longest wait if you choose **Never longer**.
- There are timetables for Switzerland, Great Britain, Northern Ireland's buses, the Netherlands, Belgium and Germany: trains, metros, trams, boats, cable cars and buses.
- **Each kind of transport** can have its own limit, such as 60 min for trains and 15 min for buses. Stations in no timetable stay unless you choose to leave them out.
- **Days far ahead:** where the timetable isn't out yet, the Creator says so and goes by the latest ordinary day of the same weekday, or by one you pick. Open the map again later, and it tells you how many stations the new timetable changes.
- A station on the map shows how often something leaves, where to and when.
- Games keep the day and limit. Open one in the Creator, and it points out stations that have too few departures by now.

## Tickets in the Map Creator (2027-01-01)

- **Start with a ticket:** type its name on `/create`, such as Kent Rover, or open **Tickets by country**. The map covers everywhere it is valid, with only its stations. For a ticket for a whole country, such as the GA travelcard, the Creator asks which part you play in.
- **Ticket or zones:** under **Hiding zones**, pick a ticket for a map you already have. Tickets and fare zones add up, such as Kent Rover or London zones 1–2. **Fit play area to ticket** covers everywhere it is valid.
- There are the GA travelcard, the Swiss Travel Pass, all of ZVV, 32 British rovers and rangers, and Oyster, also beyond zone 9 to Gatwick, Hertford and Shenfield. Only stations are known, not which trains or times a ticket is valid for, so each has a link to its rules.
- Maps from before there were fare zones look for them when you open **Ticket or zones**, instead of with a **Find** button.

## Fare zones in the Map Creator (2026-12-30)

- **Choose fare zones:** under **Hiding zones**, pick the zones of a ticket, such as London zones 1–2 or ZVV zone 110, and only their stations are in the game. Stations on the border of two zones count for both, and those you added or removed by hand stay as they are. There are zones for about 120 networks so far, among them London, all of Switzerland, Berlin, Munich, Vienna, Paris, Madrid, Prague, Copenhagen, Oslo and New York's trains.
- **Fit play area to zones** makes the chosen zones the play area with one click, also where they reach beyond the area you started with.
- London has zones 1 to 9 for the Tube, the DLR, the Overground, the Elizabeth line and trains. Buses and trams there have no zones, so they are left out once you choose some. Switzerland has 18 networks, among them ZVV, Libero, Ostwind, TNW, A-Welle and Mobilis.
- Maps you made in these places before have a **Find** button for them.

## A new Map Creator (2026-12-29)

- **A finished game from a place name:** type a city, region or country on `/create` and the Map Creator makes the whole game: play area, hiding zones and the questions that suit the place. A city takes a few seconds when the map services answer quickly. Then change whatever you like, directly on the map.
- **Hiding zones:** switch kinds of transport on and off, set the spacing between stations and the hiding radius, also per kind of transport or for single stations. Train stations and the busiest stops stay. Closed stations and those of heritage lines are left out, and a list says why.
- **Questions:** Matching, Measuring and Tentacles can be switched on per category. Opening one colours the map by answer and shows how evenly it splits the zones. Besides the rulebook's categories there are others, such as castles and stadiums, and a search for anything else in OpenStreetMap.
- **Play area:** add or remove towns, districts and regions with a click, draw a shape or a circle, cut parts out, or use a file.
- **Your own data:** open Google My Maps files and links, KML, KMZ, GeoJSON, CSV, a list of station names or an existing game. A My Maps file exported from the Creator comes back with its questions and hiding radii.
- **Checks:** the Creator points out what would spoil a game, such as zones outside the play area, two stations with the same name or a question with nearly always the same answer. Most have a fix with one click.
- **Finish:** try the game in a new tab, add it to Searchlight or update it there, or save it as a game file, a Google My Maps file with up to 10 layers, or a text with the rules for players.
- Every step can be undone. Maps are saved in the browser as you work, and everything works on phones and with the keyboard.

## Faster Map Creator, question list, map and downloads (2026-12-27)

- **Map Creator** keeps up with games of thousands of stations: opening **Stops**, switching a station on or off and renaming one take a few hundredths of a second instead of up to several seconds, and the **Export** step no longer freezes the page for seconds. Fetching regions from QLever or Overpass, simplifying layers and finding overlaps is 2 to 20 times faster.
- The question list opens faster on phones: with 60 questions the first cards show in about 0.4 s instead of 2.5 s and the rest follow a few at a time. Changing one question, or getting a teammate's change, no longer draws every card again.
- Moving a question updates the map about twice as fast, and opening a session works out its questions 1.2 to 1.7 times faster. Viewing a hiding zone no longer freezes the map for a moment.
- A device that missed many changes catches up about 4 times faster, and shows the latest board rather than each step in between.
- Pages show without waiting for the fonts, and the login and link pages load almost no script.
- **Upgrading:** a migration adds an empty column to the game revisions. The API compresses a revision after a browser first downloads it and keeps the result there, so later downloads are quick after a restart too: about 0.05 s instead of 0.5 s for a 5 MB game.

## Faster map (2026-12-18)

- The map works out answered questions about 4 times faster when a session first opens, and about 30 times faster when you come back to it on the same device, because the results are kept in the browser. Moving a question redraws about 2.5 times faster. On a fast computer a Randstad session now opens in about 1.2 s instead of 4–5 s, and a Belgium one in 1.7 s instead of 6.4 s.
- The app downloads about 3.4 MB instead of 8 MB, so the first visit and app updates are quicker on mobile data.
- Distance buffers are now drawn more accurately (circles at most 0.007% of the distance inside the line instead of about 0.03%). In rare cases a hiding zone a few metres from a question's line is now ruled in or out correctly where it wasn't before.
- Kept map results are deleted when you log out or another account logs in on the device.
- **Upgrading:** the API now keeps brotli-compressed copies of game revisions in memory (up to 64 MB) and serves them to browsers that accept brotli. Nothing to configure.

## Map Creator finds OSM places with QLever again (2026-12-13)

- Fetching places and lines with **QLever** in the Map Creator found nothing after QLever updated its OpenStreetMap data on 2026-12-07. It works again. The first fetch of a common category over a whole country can take a minute or more; if it times out, use **Retry with Overpass** or a smaller play area.

## Anyone can upload Casual games, delete games, and a tidier /games (2026-11-25)

- Everyone in one of the JetLag Discord servers that use Searchlight can now upload Casual games, on `/games` or from Map Creator, without a role. The **Create Casual games** role on `/admin` is gone. Casual games stay unlisted: only their creator and the Searchlight admins see them on `/games`, and others play them through game links. If you leave all of those servers, you keep your Casual games: you can still export them, manage their links and delete them, but not change them.
- Each player can have up to 20 Casual games, using up to 100 MB in total. Older versions that sessions still use count too. The Casual Games section on `/games` says how many of your 20 you have. Uploading, previewing and changing games or game links is limited to 60 times in 10 minutes per player, and to 2 uploads at a time. Searchlight admins have no limits.
- Game files can be at most 10 MB. Larger ones couldn't be imported anyway.
- You can now delete your own Casual games. Games with sessions can now be deleted too, on every server: the game disappears from `/games` and from the games offered for new sessions, and its game links stop working at once. Sessions already started keep working until their creators delete them. Importing a file with the same id afterwards adds a new game. The confirm suggests **Export JSON** first, as there is no undo.
- Casual games now keep only the versions still in use: the current one, the newest, and those sessions still play. The others are deleted when the game gets a new version or is deleted. Games on the JetLag servers keep all their versions, as before.
- `/games` shows each game as a row with who added it and when it was last updated. Click a row for its details and buttons. A server with more than 10 games starts with its rows closed, lists the most recently updated first, shows 20 at a time and has a search by game or uploader. Each section heading says how many games it has. Casual Games comes last, with a link to jump to it.
- **History** on each game shows who uploaded each version and when, and who created or revoked its game links. Everyone who manages the game sees it, Casual creators included, and it goes back to each game's first upload, from before the audit log existed.
- The session picker on `/map` no longer lists Casual Games when you have no sessions there, so players in one JetLag server get it picked for them. Its Casual note links to `/games` to upload your own.

## Safer role permissions on /admin (2026-11-25)

- Unticking **Server admin** for a role now asks first, since everyone whose admin access comes only from that role loses it, possibly you too. If you lose admin access to a server, its card now says so instead of showing the old permissions.
- Permissions can only be given to the server's own Discord roles. Permissions of roles since deleted in Discord, which `/admin` didn't show, now appear as "Deleted role" rows, where you can untick them.

## Map Creator imports keep zone radii (2026-11-25)

- Stations imported into the Map Creator from a My Maps file keep their hiding zone radius when the file gives one: a `radius_m` on the station, or on a zone circle with the same name, as in the Luxembourg map. A station whose file names a tier gets that tier with the radius. When you load stations into an empty list or replace the list, the radius most stations without a tier share becomes the game's hiding zone radius, and other radii become tiers named after them, such as "1000 m". So a map with mixed radii comes in right without setting stations one by one.
- The Creator's `.kml (My Maps)` export now includes each station's radius, so importing it again gives the same zones and hiding zone radius.
- Picking a file's "Hiding Zones" folder under Layers → Import File now says you don't need it as a layer: Searchlight draws the circles itself, and as a layer it would add a "Distance to …" question.
- **Import to Searchlight** in the Creator now opens the import page on a server you can import to, instead of Casual Games.

## Live boards and saving (2026-11-25)

- When a game maker updates a game (import, **Settings**, **Replace with file…**), boards that are already open now show "Game update available" within a second, instead of only after a reload. A board that was offline catches up when it reconnects.
- The **Live** chip and your teammates' avatars no longer disappear after your first save. They stay while the board is connected.
- Changing an option on one device no longer undoes options changed on another: each device now saves only the options it changed. The other device shows the change after a reload.
- With Auto save off, the Save button says "unsaved changes" while there are changes to save, and reloading or leaving the page asks first (except on iPhone, where browsers don't ask). Turning Auto save back on saves them. As before, the map updates when you press Save.

## New questions wait for an answer (2026-11-25)

- A new question no longer removes zones before the hiders have answered. Its shape is drawn dashed, its card says "Waiting for answer" with no answer selected, and the zones left stay as they are until someone taps an answer. Auto zoom doesn't move the map for it either. A locked card still takes its first answer from a tap. Hider mode answers waiting questions that aren't locked, as it does other questions.
- Questions already in a session keep their answers.
- Matching has a new **Station Name Length** question, for games that turn it on in their file (`"stationNameLength": true`) or in the Map Creator: is the hider's station name as long as the seekers'? Every character counts, as the game map spells it. The seekers' station is the zone nearest the question's pin; the card shows its name and how many characters it has. The answer crosses out the zones that don't fit in the zone list, lists them after the live ones and leaves them out of the zones left.
- Make sure every device has updated before the next game. An older version of the app shows a waiting question with a guessed answer, which for some questions isn't the answer its map uses, and removes Station Name Length questions when it saves (History can restore them).

## Question card fixes (2026-11-25)

- Tapping the answer that is already selected (a new card's Inside, Warmer or Hider Closer) keeps it. Before, it switched to the opposite answer and removed the hider's real zone.
- A negative latitude or longitude typed into a card, such as Google Maps' `-0.12395`, is used as typed, and a coordinate typed right before closing its dialog is kept. Before, a card already west of Greenwich turned it east, and closing within half a second kept only part of the value (51.0 for 51.4876).
- Moving or deleting the points of a custom question no longer changes the points of other custom questions drawn earlier on the same page. Before, deleting one point could empty another question's points for everyone.
- A custom point's coordinate dialog stays open while you type, and the map no longer goes blank when the drawing tools' edit mode ends some other way than Save or Cancel (switching or deleting the card, unticking its drawing box, or a teammate changing the same question).
- Loading a custom preset, or applying one from the clipboard, changes only the question's places or points. Before, it also moved the question and changed its answer and colour.
- Auto zoom no longer moves the map right after you drag a marker. While a custom question's drawing is on, it waits.

## Audit log for admins (2026-11-22)

- `/admin` now records who changed what: game imports and updates (including name and size changes), listing changes, deleted games, game links created or revoked, and Discord role permissions granted or revoked. Server admins see their server's entries on the **Activity** tab of its card; global admins also get an **Audit log** of every server, Casual Games included. Both can be filtered by type of change, user and game, and the global log by server. Entries are kept, and still read the same, after a game is deleted. Games preloaded at startup show as "System".
- Changes made before this update aren't in the log.
- `/admin` is tidier: each server card has **Roles** and **Activity** tabs, permissions have readable names, and the page fits a phone screen.

## Discord login on iPhone (2026-11-19)

- Logging in with Discord no longer sometimes ends on a page saying "Failed to exchange OAuth code". Safari on iPhone can open the page Discord returns to twice, and the second time failed, because Discord accepts each login only once. Both now log you in.

## Game ids per server, and Replace with file… (2026-11-15)

- A game file's `id` now only has to be unique on its server, and on Casual Games among each creator's own games. Importing a file updates the game with that `id` on the server it is imported to. The same `id` on another server, or in another player's Casual games, is a different game, so those imports are no longer refused. When you import a file to a server other than the one it names, the import page says that this adds a new game there.
- Each game on `/games` that you may update has **Replace with file…**. It opens the import page for that game, and the file replaces it whatever its `id` and server, with the same preview, "may be a different game" check and protection against changes made since the preview. The game keeps its own ID. Global admins use it to update another player's Casual game: importing the file themselves now makes a Casual game of their own.
- The API addresses games by their internal id only: the `/games/<id>/…` routes no longer accept the file's `id`, so use the `gameId` an import returns. For now `GET /games/<id>/export` still accepts a file's `id` that names one game, so **Export JSON** keeps working in apps that haven't reloaded yet.
- Exter Rotterdam 26 is no longer bundled with Searchlight. It stays as it is, its owner's like any uploaded Casual game. Casual games can't be preloaded.
- **Upgrading:** migration `20261113120000_game_ids_per_server` replaces the unique index on `Game.gameKey` with one on server, owner and id. Back up the database before updating (`infra/backup.sh`). Going back to an older version is safe only while no two games share an id: see "Roll back" in DEPLOY.md.

## Save a session's questions to a file (2026-11-15)

- Options has **Export Questions**, which downloads the open session's questions as a file, and **Import Questions**, which replaces the session's questions with those from such a file, after asking. Questions the session's game doesn't have are left out, and the questions replaced can be restored from the History. Spectators can export, not import.
- Import is refused until your last changes are saved and any question that needs a decision is decided, so nothing is replaced that the History couldn't bring back. With Auto save off, changes you haven't saved are replaced too and aren't in the History; the confirm says so.
- A question in the file whose radius is under 1 m or over 20,000 km is left out, and so are questions past the first 200 corners of drawn lines or the first 300 custom places in the file: the map would take minutes to work those out, for every player. The confirm says how many are left out.

## Disabled zones sync with the session (2026-11-14)

- Hiding zones disabled by hand in the zone sidebar are now saved with the session, so everyone in it sees them right away, and they're there when you open the session on another device. Before, they stayed on the device that disabled them. Players disabling or enabling different zones at the same time keep each other's changes. Zones disabled or enabled while the connection is down are sent once it's back, like other changes.
- Zones a device disabled before this update are added to the session the next time it opens there, on top of any the session already has.
- Spectators see the session's disabled zones and can't change them. Before, a spectator could disable zones on their own device.
- **Upgrading:** with the web app on Cloudflare (see `DEPLOY.md`), update the API first: an older API ignores the new app's disabled-zone changes, so they don't reach other players and are gone after a reload. A device's old disabled zones wait until the API is updated.

## Pins for custom points show again (2026-11-04)

- The points you place for a custom tentacle, matching or measuring question show their blue pin again, instead of a broken image.

## Session list, invite and join pages on a bad connection (2026-11-03)

- The session list shows **Try again** when it can't load, and loads again by itself once the phone is back online. Invite and game links do the same: a link page that gets no answer within 15 seconds says it can't reach Searchlight and offers Try again.
- Opening a session that was deleted after the list was shown now says it was deleted.
- Invite no longer shows the previous session's links after switching sessions.
- "Your sign-in has expired" has a **Sign in** button, as the installed app has no reload.

## A session is changed in one tab at a time (2026-11-03)

- With a session open in two tabs or windows of one browser (or in Chrome and the installed app on Android), the two could undo each other's question changes. Now the tab that opened the session last changes it; the other shows "This session is open in another tab" and, with **Use here**, takes it back. The iPhone Home Screen app counts as its own device, as before.
- A save on a connection that died without saying so no longer holds up every later save for minutes: it is tried again after 45 seconds.
- When the device's storage is too full to keep an edit, a message now says the change wasn't saved, with **Retry**, instead of losing it without a word.

## Google Maps as a basemap (2026-11-03)

- Options → Base map style now offers **Google Maps**, so seekers see the same footpaths and alleys as in the Google Maps app, which hiding spots are often defined by. Zones, shading, markers and drawings stay on top as with the other maps.
- With Google Maps chosen, **Google Maps view** picks Roadmap, Satellite, Hybrid (the photo with streets and names) or Terrain. **Show transit lines** adds Google's public transport map (train, metro and tram lines in the operators' colours, and stops), and **Hide shops and places** takes the pins of shops, restaurants, schools, sights and other places off the map, so the paths stand out; stops, street names and park names stay. Neither applies to Satellite, which is the photo alone. All of them are drawn by the same Google map, at no extra cost, and are saved with your other options.
- Until Google's map has drawn, the map shows CARTO Voyager, so it isn't empty while Google loads, and it stays on CARTO if Google's map can't load, offline for example. Once Google's map has drawn, going offline keeps what's on screen, and Google fills in the rest once the connection is back. Google's terms don't allow storing its map, though, so other areas can stay empty offline or on a weak connection: choose CARTO Voyager in Options there. A page printed from the browser leaves Google's map out.
- Options says that Searchlight includes Google Maps features and content, and links Google's terms and privacy policy, as Google's terms require.
- **Upgrading:** the option only appears when the web image is built with `PUBLIC_GOOGLE_MAPS_API_KEY`, a Google Maps Platform key for the Maps JavaScript API. See "Google Maps basemap" in DEPLOY.md for restricting and capping the key. Migrations `20261103130000_google_map_loads` and `20261103140000_drop_google_map_loads` create a table and drop it again, which leaves the schema as it was.

## A session that can't load keeps your edits and recovers by itself (2026-11-03)

- A session is only forgotten, with the edits not yet sent from this device, when the server says it was deleted or you lost access to it. Any other error, such as a server update in progress, no longer drops you on the session list.
- When a session can't be loaded, the board shows the copy saved on this device and says so. Once the server answers again, the board reloads by itself and sends your edits, without reloading the page. It waits while you're typing in a field, so what you type isn't replaced.
- Loading a session no longer hangs behind the spinner: after about a minute the board shows the saved copy and keeps trying. A game still downloading by then shows once it arrives, with the "game not loaded" banner until it does.

## Question history (2026-11-03)

- A **History** button at the bottom of the Questions sidebar shows, for everyone in the session, who added, answered, moved, renamed, locked, turned off or deleted each question, and when, newest first. A change that adds or deletes 3 or more questions at once, such as a preset or Delete All, is one line, and quick edits by one player to the same question, other than answers, are shown as one.
- A deleted question has a **Restore** button there, long after its Undo is gone. It puts the question back where it was, for everyone. A "Radius 2 is back" message then offers **Undo**, and **Show**, which opens the Questions list at that question. Spectators can read History but not restore.
- The message after a delete now names the question ("Radius 2 deleted"). Its Undo still puts the question back as if never deleted while the delete hasn't reached the server; once it may have, Undo puts back a copy, which History shows as "restored".
- History shows only the questions: hider positions and drawings aren't in it. Times are when a change reached the server, so an edit made offline shows when it synced. A session copied from a link starts its history at its first save, which lists every copied question as added.

## Smoother hiding-zone map on big games (2026-11-03)

- With Zone Labels on, turning a zone on or off, Clear Disabled, switching the zone style and pinch-zooming no longer freeze the map for seconds on games with hundreds of zones, such as Belgium (424 zones). The labels look the same.
- "No Overlap" merges the zones without freezing the page, and the map keeps what it showed until the new outline is ready. Turning Zone Labels on or off, or leaving a viewed zone, redraws the outline at once.
- An answer or a teammate's update that rules out no zone no longer redraws the zones.

## Deleting a session asks first (2026-11-03)

- Deleting a session from the session list now opens a confirm that names the session and says it is deleted for everyone in it, with its questions and drawings. Before, two taps on the right end of a row deleted it on a phone, where the button couldn't be seen.
- On a phone or other touch screen, each row's Delete and Leave are always shown and big enough to tap. With a mouse they still appear on hover, and now also on keyboard focus.
- Teammates who had the session open are told it was deleted, instead of landing on the session list without a word.

## Casual Games (2026-11-03)

- Home Games is now **Casual Games**, for games outside the JetLag servers. Anyone with the role a global admin maps on `/admin` (a JetLag EU role, given `games.create` on Casual Games) can upload their own games there, and rename or resize them with **Settings**. Casual games are always unlisted: only their creator and global admins see them on `/games`, and every session of one starts from a game link, which the creator makes on `/games`. Casual Games is no longer offered when creating a session; it only lists your existing sessions there. Exter Rotterdam 26, its one game until now, is unlisted too, and is now its owner's: they make the game links that start new sessions of it.
- Importing a file whose `id` is already taken now always says that it will update that game, names it and gives its revision. When the file looks like a different game (another name, or a play area that doesn't overlap), the import page flags it as a likely mistake and asks for confirmation before replacing it. If the game changes between the preview and the import, the import is refused and the preview redone, so it never replaces a revision you didn't see. An id taken by a game you can't edit is refused, and the page asks you to give the file a new `id`.
- **Upgrading:** migrations rename the server, link it to JetLag EU's roles, unlist its games and give Exter Rotterdam 26 its owner. Map a role on `/admin` to let people create Casual games; until then only global admins can.

## Question cards stay usable while the map calculates (2026-11-03)

- While the map works out the remaining area, which can take several seconds for a distance-to-border question in a big game such as Belgium, the question cards, **Add Question**, **Delete All Questions**, **Save** and the hiding-zone list no longer grey out. Change an answer or add the next question straight away: the map shows the result of your latest change, and "Calculating…" shows while it works. A field you are typing in no longer loses focus when a teammate saves. Tapping a card's lock, hide or delete button, or **Add Question**, right after typing a question's name no longer does nothing.
- Renaming or folding a question, locking or unlocking it outside planning mode, or a teammate's save that changes no answer no longer recalculates the map or the hiding zones, or moves your map back to the remaining area.
- **Set to current location** now only greys out its own location while it waits for a GPS fix, not every card.

## Spectator links (2026-11-03)

- A session's creator can now make a spectator link next to the invite link (Invite in the menu). Whoever opens it follows the board live but can't change anything: no questions, answers, drawing or planning mode. It suits people watching a game, or someone helping a player without the risk of breaking their board. Spectators never see the hider's position, even while hider mode is on.
- Invite lists who's in the session, and the creator can turn a player into a spectator ("Make spectator", which asks for a second tap, as that player's edits not yet sent are lost) or back ("Let them edit"). The change reaches their open board right away. Someone already in the session keeps their role when they open a spectator link, and a spectator stays one when they open an invite link.
- Spectators show as "Spectating" on the map and in the session list, and don't count as players in a game's stats.
- **Upgrading:** an API from before this one fails on sessions with a spectator and turns spectator links into invites. Going back to one takes the steps in DEPLOY.md → Roll back.

## One page for checking and importing games (2026-11-02)

- `/designer` is gone: the import page, `/games/import`, does everything it did and imports the file too. Old links to `/designer` open the import page, which needs you to be signed in.

## Zone sidebar stays with "No Overlap" (2026-10-31)

- With "No Overlap" chosen, the hiding-zone sidebar no longer disappears on reload, after a session switch, when every zone has been ruled out, or after Disable All. If the zones can't be drawn, a message says so and the sidebar stays. If the sidebar itself fails, it shows a message and a button to reset the zone view, instead of vanishing.

## Map no longer freezes after closing a confirm (2026-10-31)

- The map's buttons (the question and hiding zone sidebars, the options) could stop responding to taps until a reload, with only the map's zoom buttons still working. It happened when a confirm dialog closed together with the window it was opened from, for example deleting a question from its map marker, or turning a phone sideways while a delete confirm was open in the sidebar.

## Game settings on the games page (2026-10-28)

- Game editors (`games.edit` or `server.admin`) can now rename a game and change its size from `/games` → **Settings**, without importing its file again. The game's ID stays the same, so its links and exports keep working.
- Saving makes a new revision, as an import of the edited file would: **Export JSON** has the new name, the new name shows in game lists and links right away, and sessions already started are offered the update ("Game update available"), even for a rename alone; a new size applies there once their creator accepts it. Changing the settings back makes the earlier revision current again instead of adding one.
- If the game changed since the page loaded, for example through an import, the save is refused and the game isn't changed: reload the page and edit again. For a preloaded game, the next change to its file replaces the edit, as it replaces an upload.

## Paste field when the clipboard is blocked (2026-10-26)

- The paste buttons (Paste Question, Apply from clipboard on presets, paste coordinates, and Paste GeoJSON in the options) still read the clipboard directly where the browser allows it. Where it doesn't, because clipboard access is blocked, the Clipboard API is missing, or the browser's own "Paste" prompt was dismissed, they now open a field to paste into, instead of showing an error.
- Pasting a coordinate pair or a Google Maps link into the Latitude or Longitude field now sets both. A single number still pastes as before.

## Asked before a question is overwritten (2026-10-24)

- When your questions reach the server after the connection was down, or while another player was saving, and you and another player changed the same question differently, Searchlight now asks which version to keep instead of picking one. It also asks when one of you deleted a question the other changed. Everything else still merges on its own: new questions, changes to different questions, and folding or locking.
- A window lists each of these questions with both versions side by side, as the question cards put them ("2 km, Inside" against "500 m, Outside"), and names who made the other change. Keep mine or Keep theirs for each, or for all at once. On a phone it opens from the bottom of the screen.
- The rest of your changes are saved straight away. Until you choose, the question keeps the other player's version, for everyone.
- Closing the window leaves "1 question needs a decision" under the session at the top right; tap it to choose later. Questions waiting for a decision are kept on the device for the account that changed them, so they survive a reload or the app being closed.
- Your choice is saved like any other change. If the other player changes the question again before it arrives, you're asked again rather than overwriting their newer change. Changing a waiting question yourself, once it shows the other player's version, also decides it: your new change is kept. The choices wait while the session is loading, or while this device can't save. A version the game no longer offers (after the game was updated) can't be kept, and a question neither of whose versions it offers isn't asked about until it does.
- **Upgrading:** the API has a new route, `GET /sessions/:id/questions/changes`, which the window uses to name the other player. Without it (an older API), the window says "another player".

## Install Searchlight as an app (2026-10-23)

- Searchlight can be installed on a phone or computer: **Install app** in Chrome and Edge (Android and desktop), or **Share → Add to Home Screen** in Safari on iPhone and iPad. It opens on the map in its own window, with the new Searchlight logo as its icon.
- It keeps working when the connection drops for a while. The app itself is kept on the device, so its pages open without a connection, and questions are still worked out: ArcGIS's projection engine now comes with the app instead of from js.arcgis.com. Changes made meanwhile are sent once the connection is back, as before.
- Reopening or reloading the map while the server can't be reached shows your session and its game as you left them, with "Can't reach the server, retrying…", and catches up once the server answers. This works for the last account that logged in on that browser, for up to a week after it last reached the server (a map already open and playing offline carries on past that until the server answers), and only until it logs out: logging out also deletes the games kept for it (the 4 most recently played game versions). Starting to log in on that browser ends it too, until the server confirms who logged in.
- Questions saved after the connection was down, or by two players at the same moment, no longer overwrite questions other players added or changed meanwhile. Searchlight merges the lists: other players' new questions and answers stay, and your changes are applied on top. Where both sides changed the same question differently, Searchlight asks which version to keep (see above). Folding or locking a question on your device never overrides someone else's answer.
- Map tiles you've looked at are kept on the device, so those areas still show while you're offline: CARTO and Thunderforest tiles for up to 30 days after they were downloaded (3,000 tiles at most), and OpenStreetMap tiles for up to 7 days. OpenStreetMap tiles still come from the network first, following its caching headers as its tile policy asks; the kept copy is used when the network fails or takes over 3 seconds.
- A new version shows "A new version of Searchlight is available" with a **Reload** button instead of replacing the page mid-game. Reload also reloads the app's other open tabs, which can't keep running the old version (a tab showing "This session is open in another tab" waits until you tap **Use here**); the map saves its state first. Open pages check for a new version every hour, and when they come back to the foreground (at most every 10 minutes).
- A game or invite link opened when Searchlight can't be reached now says so, and tries again once the connection is back, instead of calling the link invalid.
- The coloured question markers come with the app instead of from GitHub and cdnjs.
- On iPhone and iPad, an app added to the Home Screen keeps its own cookies, so you may have to log in once more inside it.
- **Upgrading:** players keep running the web version they have until they click **Reload**, so after an update some browsers still run the previous one for a while: keep the API working with the previous web version. Saving questions stays compatible: a save without the new `baseSequence` replaces the list as before. The web image's nginx now serves the app's manifest as `application/manifest+json` and compresses the WASM file; a web app hosted on Cloudflare gets `no-cache` for `/sw.js` and the manifest from `public/_headers`. Players' browsers download the whole app (about 7.5 MB, 2.6 MB compressed) on their first visit after the update. Browsers keep the app's service worker from then on, so going back to a web version from before this one takes the steps in DEPLOY.md → Roll back: deployed as it is, an older web build answers every page with the home page.

## Game link previews (2026-10-21)

- A game link (`/play?token=…`) posted in Discord, Slack, Telegram, WhatsApp and similar apps now previews as the game's name, its server and an image of its map (the play area and hiding zones), instead of the site's general description. A revoked link previews as "Link no longer active".
- **Upgrading:** the web container's nginx now forwards link-preview requests to the API at `http://api:3000`, the name the compose files give it, found through Docker's DNS on the compose network. Without it, previews fall back to the general one. A web app hosted on Cloudflare (see `DEPLOY.md`) keeps the general preview.

## Numbered releases (2026-10-20)

- Searchlight now has numbered releases on [GitHub Releases](https://github.com/Jetlag-Europa/Searchlight/releases), each summing up the changes since the one before. 1.0 is Searchlight as Jules built it on top of JetLagHideAndSeek, up to 26 September 2026; 2.0 is everything since, starting with importable games.
- **Upgrading:** when a release is published, its Docker images are also tagged with its version, such as `2.0.0` and `2.0`. Set `SEARCHLIGHT_IMAGE_TAG=2.0` in `.env` to stay on a release and still get its fixes, instead of following `latest`.

## Overlap check agrees with the checker (2026-10-20)

- The import page's and `/designer`'s overlap check now measures an overlap by how far it reaches into a region, as `check-game.mjs` does, instead of by its average width, and no longer ignores one under 1 m² however far it reaches. A border corner poking about 1 m into a neighbour used to pass as rounding on the page, which then marked the layer `noOverlaps`, while the checker flagged it as a defect. The page now finds and fixes such corners. The preloaded games had none.
- The overlap check, which the import button waits for, runs 3–6 times faster: a game with about 50,000 border vertices, such as Belgium or Greater Manchester, now takes under a second instead of 3–4 s. It also works from the regions' coordinates, so a region carrying a stale or 3D `bbox` no longer makes it miss an overlap.

## Radar listed once, at any radius (2026-10-19)

- The import page's and `/designer`'s "Questions offered" list shows a game's radar as one question, such as "Radar: any radius (presets 400 m, 600 m)" or "Radar: any radius (starts at 1 km)", instead of one "Radar (1000 meters)" line per declared size. The declared sizes were always only where a new radar starts and the radar card's quick picks; players can ask any radius. `check-game.mjs` lists it the same way.

## Fewer false heavy-geometry warnings (2026-10-19)

- The game checker (on the import page, `/designer` and `check-game.mjs`) no longer warns about a region layer only used for matching because of its total vertex count: matching only ever works with the one region a seeker is in. It counts every vertex of layers used for measuring and of line layers used for matching, and the largest region of a region layer used for matching.
- It only suggests simplifying where the vertices lie closer than about 50 m, and now says to use a topology-preserving simplifier, since simplifying each region on its own opens gaps and overlaps between neighbours. A heavy layer whose vertices are already far apart gets a note instead.
- Belgium's "Arrondissement" layer (24,748 vertices, already about 330 m apart) and Greater Manchester's "Ward" layer (36,201 vertices), both only used for matching, are no longer flagged.

## Faster distance-to-border questions on fixed layers (2026-10-19)

- On a region layer marked `"noOverlaps": true` (see below), a distance-to-border question now buffers the whole border network once, each shared border once, instead of buffering every region and cutting them together. In Belgium, a province-border question takes about 1 second at most distances (down from 1 to 2.5 seconds), and 3 to 4 seconds about a kilometre from a border (down from 8 to 12 seconds). The zones it leaves are the same.

## Import page, with a fix for overlapping regions (2026-10-19)

- Importing a game now has its own page, `/games/import`, opened from **+ Import Game JSON** on the games page. It draws the file on the map like `/designer`, lists the checker's findings, and imports it, with the same server, update and unlisted options the import dialog had.
- The import page and `/designer` check every region layer for overlapping regions, such as provinces whose borders were traced separately. For each layer they show how many overlaps there are, their area, the widest, and how many hiding zones reach into one, and draw them on the map.
- **Fix** gives each overlap to the first region in the file, as the game already does when it decides which region a player is in: players stay in the regions they were in (new corners are rounded to about 0.1 m), and a distance to a border moves by at most the overlap's width. Regions that only touch their neighbours are left as they were. The page then offers the fixed file for download, so your copy stays in step.
- A layer already marked `noOverlaps` whose regions do overlap can't be imported until it's fixed or the mark is removed, and `check-game.mjs --strict` fails on one.
- Fixed layers, and layers found without overlaps, are marked `"noOverlaps": true` in the file, and distance-to-border questions on them are answered faster (see above).
- The preloaded games are fixed and marked. Their overlaps were up to 42 m wide (Bucharest, Exeter-Rotterdam and Rotterdam), 29 m in Belgium's provinces.
- **Upgrading:** 21 of the 22 preloaded games changed (all but Brussels), so the API imports a new revision of each of them on its next start.

## Enclaves no longer ruled out by distance questions (2026-10-19)

- A distance-to-boundary question could wrongly rule out the middle of an enclave: a place inside a hole in a region, such as Brussels inside Flemish Brabant. In Belgium, a hider in central Brussels who answered "farther" from a province border than a seeker near one was eliminated, and a "closer" answer kept all of Brussels possible. Measuring and radius questions now keep holes inside holes as they should.

## Faster measuring questions (2026-10-19)

- Measuring questions now build their distance buffers in a map projection centred on the area, which is several times faster than working on the globe directly and just as accurate: the buffer stays within the same tolerance as before (0.05% of the distance, at least 3 ft). In Belgium, "closer to a province border" now takes about 2 seconds instead of 7 to 8 at most distances.
- Borders are never simplified, so answers and the zones they leave are unchanged.
- Working out a distance-to-boundary question no longer blocks the page while it cuts up the regions.
- On a big game, a question asked about a kilometre from a border is still slow (about 10 seconds in Belgium, down from 15 to 19). On a layer marked `noOverlaps` it's faster still (see "Faster distance-to-border questions on fixed layers" above).

## Link copying, place search and full screen fixes (2026-10-19)

- The **Invite** and **Share a copy** drawers only say "Copied!" when the link was really copied. When the browser refuses, as iPhone Safari does after creating a link, they show the link in a field to copy by hand. A failed revoke now shows an error.
- Place search shows the results for what you typed last, not a slower answer to an earlier search. Names with `&`, `#` or `+`, such as "Bahnhof & Post", are searched in full.
- Short Google Plus codes use the whole town after the code ("Q9CM+3P Bad Homburg", not just "Bad"), also with a comma after the code as Google Maps copies it. A short code without a town asks for one.
- The map's full-screen button shows the right icon after leaving full screen with Esc, and is hidden where the browser can't go full screen, such as on iPhone.

## Old questions are back (2026-10-19)

- The old Searchlight looked many questions up in OpenStreetMap while playing. The questions players asked there are now part of their games, with the data looked up once and stored in the game:
  - Bern: Same Canton (also Distance to Canton Boundary), Same Bezirk and Same Administrative Region.
  - Zurich: Same Bezirk, Distance to International Border, Distance to Airport and Distance to Canton Boundary.
  - Budapest: Same District and Distance to Coastline.
  - Brno: Nearest Mountain and Distance to Mountain.
  - Belgium: Nearest Aquarium, Distance to Aquarium, Nearest Mountain and Distance to Mountain.
  - South Limburg: Same Postcode.
  - Rotterdam 12-09: Nearest Park and Distance to Park.
  - London and Accessible London: Distance to High-Speed Rail and Distance to Coastline.
  - Greater Manchester: Distance to Coastline, plus Nearest Library, Distance to Library and Tentacles: Library.
  - North London: Nearest Airport.
  - Paris: Distance to High-Speed Rail and Distance to Coastline.
  - Stockholm 2026 and Luxembourg 2026: Distance to Coastline.
  - Bucharest: Tentacles: Theme Park.
- Sessions already running keep their game version. New sessions get the new questions.
- "Same train line" and a few other old questions still have no equivalent.

## Back where you were after logging in (2026-10-19)

- Logging in now takes you back to the page you opened, such as `/games`, `/admin` or a game link, instead of always the map.
- After logging in from an invite link you're back on the invite page; click **Join** to join the session. Before, you were joined automatically.
- The **Invites** button is now called **Invite**.

## Server list loads without waiting on Discord (2026-10-19)

- The server list in the session picker now shows what Searchlight already knows about your servers and checks with Discord in the background, so it only waits on Discord the first time you open it.
- It checks the servers you aren't in less often. After joining a Discord server, click **Check again** under the server list to see it straight away; otherwise it can take up to half a day to appear.
- Opening a game or session still checks your membership and roles as before.

## Game designer page (2026-10-18)

- A new page, `/designer`, shows a game file on a map before you import it: its play area, bounds, hiding zones and each feature layer, with a panel listing its details, the questions players will be offered and any problems found. No login is needed, and the file never leaves your browser.
- Importing a game now shows the game checker's warnings and notes, and marks the ones that are always data mistakes as defects. They don't block the import, except a layer marked `noOverlaps` whose regions overlap (see "Import page" above).
- `check-game.mjs` no longer starts with `#!/usr/bin/env node`, so run it as `node check-game.mjs`, as the game guide does.

## Planning mode previews each answer (2026-10-18)

- In planning mode, unlocked radar, thermometer, matching and measuring cards show how many hiding zones each answer would leave, such as "Outside → 31 zones" and "Inside → 12 zones", so you can pick the question that splits the zones most evenly. The counts start from what the locked questions leave and skip zones you disabled by hand.
- A zone the line runs through stays possible either way, so it counts for both answers, and the two numbers can add up to more than the zones left.
- The counts update shortly after you stop changing the question. On a big game, a question about the distance to a boundary can take a while to count.

## Undo after deleting questions (2026-10-18)

- Deleting a question, or all of them, now shows a notice with an **Undo** button for 8 seconds. Undo puts the questions back where they were and syncs to everyone, without undoing what your teammates changed in the meantime.
- Only the latest delete can be undone, and switching sessions ends it.
- On phones, notices can now be tapped while the Questions sidebar is open.
- The "No solutions found" error no longer goes missing while another notice is showing.

## Asked questions are marked (2026-10-18)

- The type pickers of matching, measuring and tentacle questions mark the types already asked in the session with "✓ asked", and a radar's quick-pick sizes show the sizes already asked muted. Hidden questions count as asked; custom ones don't.
- A new matching, measuring or tentacle question starts at a type not asked yet, and a new radar at a size not asked yet.
- Nothing is blocked: any type or size can still be picked, since house rules vary.

## New questions start where you are (2026-10-18)

- With Follow Me on, questions added from **Add Question** start at your last GPS position instead of the middle of the map. Without a position they start at the map centre as before, and right-clicking the map still places them where you clicked.
- Thermometers added from **Add Question** no longer have their start and end swapped.
- Follow Me no longer turns itself off when the phone is slow to find your position, for example indoors or on a train. Only refusing location access turns it off. If the phone loses your position, your dot fades until it's found again.

## Hiding zones left (2026-10-18)

- The map and the zone sidebar show how many hiding zones are left, such as "23 of 155 zones left", while "Display hiding zones?" is on. Zones you disabled by hand don't count, and the sidebar says how many it left out.
- Switching sessions no longer briefly shows the previous session's zones.

## A lighter map page (2026-10-18)

- The map page loads about 50 KB less JavaScript (gzipped) and the games page about 27 KB less, so both open faster on slow connections.
- Browsers delete an old local copy of drawings from before drawings synced with the session, which could take up megabytes of storage.

## The board survives a reload (2026-10-18)

- Zones you disabled by hand stay disabled when you reload the page or the game gets a new revision. They are kept per session, so each session has its own, and switching back brings yours back. Zones disabled before this update are cleared once.
- A pasted overlay and the zone display settings also survive a reload and a new revision. Opening another session still resets them.
- Zone names now appear from the zoom that suits the game's size, instead of a medium game's until they were toggled.

## Network blips no longer log you out (2026-10-18)

- A slow connection or a server error, such as during a deploy, no longer sends you to the login page. The page shows "Can't reach the server, retrying…" and carries on once the server answers. Only being logged out takes you to the login page.
- The games and admin pages and your saved preferences also load once the server is back, instead of failing until you reload, and changing a setting before your preferences have loaded no longer overwrites them.
- A change the server refuses, such as a question list that's too large, no longer jams syncing. Before, it was retried forever, held up every later change, made the board ignore other players' changes to the same thing and came back after a reload. Now a notice says what couldn't be saved, and the board reloads to show what the server has.

## Uploaded fixes to preloaded games survive restarts (2026-10-18)

- When a game manager uploads a new version of a preloaded game (one that ships with Searchlight, such as paris-2026), or rolls it back to an older one, a server restart no longer quietly puts the shipped version back. The shipped file replaces the game again only once the file itself changes.
- **Upgrading:** the first start after this update can still reset a preloaded game to its file once, if the file holds content the server never preloaded before, such as a reverted file or an upload copied into it.

## Smoother server restarts (2026-10-18)

- Restarting or updating the server no longer cuts off requests in flight. The API now shuts down within a second instead of being killed after 10 seconds, and players' live sync reconnects and catches up, as after any dropped connection.
- A player removed from a session, or whose session was deleted, while their live connection was being set up could keep receiving the session's updates. That connection is now refused.
- A player whose connection stalls is disconnected after 30 seconds and catches up once it recovers, instead of the server holding every update for them in memory.

## Changes from other websites are refused (2026-10-18)

- Another website can no longer make changes in Searchlight with a logged-in player's account. Before, a page elsewhere could, for example, join a visiting player to a session through one of its links, which showed the page's owner the player's Discord name and avatar.
- **Upgrading:** `FRONTEND_ORIGIN` must be exactly the origin the web app is opened on: the API now refuses changes sent from any other origin with a 403. Scripts that send no `Origin` header, such as game import scripts, work as before.

## No more upstream analytics (2026-10-18)

- Searchlight no longer sends page views and session recordings to Google Analytics and Microsoft Clarity. Both trackers came from the upstream project and reported, boards included, to its author's accounts. Searchlight has no analytics now.
- The app's icons now load from Searchlight itself, and the installed app is called "Searchlight" instead of "Jet Lag Hide and Seek Map Generator".

## Game stats for server admins (2026-10-17)

- The games page now shows server admins how much each game is played: how many sessions are live and how many players are connected to them, how many were active in the last day and week, totals for sessions, players and questions asked, and when the game was last played.
- The live count starts from zero whenever the server restarts.

## A server picker with only your servers (2026-10-17)

- The session picker lists the Discord servers you belong to, plus Home Games. Servers you aren't in no longer appear with an empty game list.
- A server you aren't in still appears while you have sessions there, for example from a game link or a join link, so you can always get back to them. After you join a Discord server, it shows up within about 10 minutes.

## Sharing sessions by link (2026-10-17)

- Sessions are now shared with links instead of invitations to specific users. From **Invites**, a session's creator makes join links that bring people into the session; from **Share a copy**, they make links that give each person a private copy of it. Either kind can be revoked at any time.
- New sessions no longer ask whether they are private or shared: a session becomes shared once its creator makes a join link.
- If a link doesn't work, the join page now says why. A creator who opens their own join link is simply taken to the session.
- Searchlight no longer lets anyone search its users. The invitation search had let any logged-in user list every account.
- **Upgrading:** pending invitations are deleted. Players who had already accepted one stay in their sessions.

## Security fixes (2026-10-17)

- Names in a game, such as hiding-zone and station names, are now always shown as plain text. Before, a maliciously crafted game could run code in the browser of everyone playing it.
- Other websites can no longer embed Searchlight in a frame.

## Curses that resize the hiding zones (2026-10-17)

- Curses that make the hiding zones bigger or smaller can be added from **Add Question → Resize Hiding Zones (Curse)**. The card takes a multiplier, with ×1.5 and ×0.5 a tap away, and shows the zone radius from that point on.
- The question list follows the order in which things happened. Questions below a curse are checked against the resized zones, and questions above it against the size the zones had when they were asked, so a hider who answered from the edge of a large zone isn't ruled out when the zones later shrink. A curse added late can be moved to where it was cast with **Earlier** and **Later**.
- Several curses multiply together, a hidden curse has no effect, and the map and zone sidebar always show the current size. Polygon zones keep their shape.
- Everyone in a session should reload the page after this update. An older page doesn't know about curses, and if it saves the question list, it removes them for everyone.

## Erasing with a pen's eraser button (2026-10-17)

- In Pen Mode, the eraser end of a pen and its side button now erase, whichever tool is selected, and letting go switches back. On Windows, press the button before the pen touches the screen. The side button no longer opens the map menu.
- The right and middle mouse buttons no longer draw in Pen Mode.

## Your distance on measuring questions (2026-10-17)

- Measuring questions show how far the seeker is from the nearest thing being measured, and which one it is, for example "Your distance: 1.243 km to Brussels Airport". In hider mode, the hider's distance is shown too, so the automatic Closer or Further answer is easy to check.

## A sign when results take a while (2026-10-17)

- When the map needs more than half a second to work out the questions' results, a small "Calculating…" pill appears under the Live indicator until it's done, so a slow question no longer looks like a frozen page.

## Question names (2026-10-17)

- Questions can be given a name, such as "Airport radar" instead of "Radius 2". The name appears on the question's card and its map marker, and everyone in the session sees it.

## Region-boundary questions across the whole play area (2026-10-17)

- Some games' regions don't quite cover their play area, such as Belgium's provinces along the French border and at sea. Questions about the distance to a region boundary used to get those strips wrong: they were always kept for "Hider Further" and always eliminated for "Hider Closer". They are now measured to the nearest region's boundary.
- These questions also no longer leave thin slivers along the borders between regions.

## Every session plays a game (2026-10-17)

- Free play, inherited from JetLagHideAndSeek, is gone: every session now plays one of Searchlight's games. Questions and hiding zones come from the game itself rather than from live OpenStreetMap lookups.
- If a session's game can't be loaded, for example while offline, a "Game not loaded" banner offers to retry or change session. The board and drawing tools keep working in the meantime, and questions resume once the game has loaded.
- The free-play tools went with it: the place picker, drawing a custom play area, "Exclude Country", copying and pasting hiding zones, the tutorial, and the zone sidebar's station lookups and imports. A game's polygon hiding zones are now drawn as areas.
- The old built-in question types are gone, among them airports, major cities, McDonald's and 7-Eleven, train lines, OSM zones and international borders. Any such questions left in a session are hidden.
- New custom questions with nothing drawn yet no longer break the map, and clearing a radar or tentacle radius keeps the previous value.
- The map reopens on the game you last played, hider mode starts at the centre of the game, and the session picker can be closed with **Back to board** or Escape.
- **Upgrading:** `OVERPASS_URL`, `OVERPASS_CF_ACCESS_CLIENT_ID` and `OVERPASS_CF_ACCESS_CLIENT_SECRET` are no longer used and can be removed from `.env`.

## Hider mode turns off again (2026-10-17)

- Turning hider mode off didn't stick: it came straight back on, even after a reload. This is fixed, and sessions it happened to open normally again.

## Unlisted games and game links (2026-10-17)

- Games can be unlisted. An unlisted game isn't offered when creating a session; sessions of it can only be started from a game link. Game managers still see it on `/games`, where they can list or unlist it, and they can import a new game as unlisted.
- A game link (`/play?token=…`) lets anyone who has it start a session of that game, listed or not, even without being on the game's Discord server. Game managers create, copy and revoke links from **Links** on `/games`. Links don't expire, and sessions started from one keep working after it is revoked.
- Game managers can reach `/games` from a new cog in the session picker.

## Kilometres by default (2026-10-16)

- Players who haven't chosen a unit now get kilometres rather than miles, and new thermometers start 5 km apart. A unit you've already chosen is kept.

## Feedback moves to GitHub Issues (2026-10-16)

- "Report a bug / suggest a feature" in the map menu now opens [GitHub Issues](https://github.com/Jetlag-Europa/Searchlight/issues/new/choose) and replaces the in-app feedback pages.
- **Upgrading:** all in-app feedback is deleted, so export it first if you want to keep it. `DISCORD_FEEDBACK_WEBHOOK_URL` is no longer used.

## Making games from an announcement (2026-10-16)

- The game creation guide (`/skills/create-game.md`) now starts where most games do: a Discord announcement linking a rules document and a Google My Map. It walks through turning both into a game and handling the usual My Maps problems, such as mixed point layers, placeholder names and regions drawn in several pieces.
- The guide explains who can upload games (a Discord role with `games.create` or `games.edit`, granted under **Manage Roles** on `/admin`), and the import dialog links to it.
- Game files now point their `$schema` at `https://searchlight.jetlageuropa.org/schemas/game-definition.v1.schema.json`.

## Prebuilt images for self-hosting (2026-10-16)

- Searchlight's Docker images are published as `ghcr.io/jetlag-europa/searchlight-{api,web}` for amd64 and arm64, so a server can pull them instead of building its own. See `DEPLOY.md`.
- **Upgrading:** `docker-compose.vps.yml` is renamed `docker-compose.cloudflared.yml`, and `infra/deploy-vps.sh` is removed. Set `COMPOSE_FILE` and `COMPOSE_PROJECT_NAME` in `.env` (the project name is required), then update with `docker compose pull && docker compose up -d`.

## Question layers for Brno, Brussels and OLD Luxembourg (2026-10-15)

- Brno 2026, Brussels 2026 and OLD Luxembourg 2026 had no matching, measuring or tentacle questions. They now have their own:
  - **Brno 2026:** museums, airport, parks, hospitals, libraries, theme parks, zoo, golf courses, cinemas, bodies of water and its 29 districts.
  - **Brussels 2026:** the airport, museum, cinema, golf course, theme park, zoo, consulate, library, hospital and high-speed rail layers of Belgium 01.08, limited to the sites that matter in its play area.
  - **OLD Luxembourg 2026:** the layers of Luxembourg 2–3 October, apart from its stop-distance and castle questions.

## New games and more reliable sync (2026-10-13)

- New games: Greater Manchester 19-09, North London 26-09 (with its 55 council-listed parks) and Stockholm 19-09.
- Brno 2026, Brussels 2026 and OLD Luxembourg 2026 placed every hiding zone off the map; their zones are back where they belong.
- Switching sessions can no longer save one session's questions into another, and edits that haven't reached the server yet are no longer lost. Failed saves are retried, and a session that reconnects catches up on everything it missed.
- Nearest-line matching questions now update in milliseconds when a marker moves, where they could take minutes.
- A hider just inside a tentacle's radius is no longer eliminated.
- Radars start at the radii the game sets, and **Export Game JSON** exports the version of the game being played.
- **Upgrading:** this release starts from an empty database; sessions from before it are not kept.

## Games decide their own questions (2026-10-12)

- A game offers exactly the questions its definition declares. Radar and thermometer questions are now switched on in the game (`radars`, `thermometer`); every preloaded game has both.
- Tentacle, matching and measuring questions come only from the game's own layers, never from live OpenStreetMap lookups.
- The game creation guide is rewritten, with `game-tools.mjs` for converting map data and `check-game.mjs` for checking a game before uploading it.

## Luxembourg 2–3 October (2026-10-01)

- New game: Luxembourg 2–3 October 2026.
- Sessions no longer show a stray "At least one place type must be selected" message while loading.

## Safer saving (2026-09-25)

- A save that fails can no longer undo newer answers or settings.
- The game update notice is smaller, stays clear of the map controls and asks before upgrading.

## Answer and sync fixes (2026-09-23)

- Matching and tentacle answers stay tied to the right place, even when a game reuses feature IDs.
- Unsent edits survive switching sessions, and offline edits stay with the account that made them.
- Deleted drawings no longer reappear.

## Faster questions (2026-09-22)

- Question results are worked out in the background and reused where possible, so the map stays responsive while answers change.
- Planning mode shows matching and measuring outlines and tentacle areas again.

## Rotterdam 12-09 (2026-09-11)

- New game: Rotterdam 12-09, with NS stations for matching and measuring questions and municipal borders for measuring to the nearest border.
- Your session reopens even after the browser clears the tab's storage.

## Games defined in JSON (2026-09-07)

- Games are created and updated by importing their JSON definition, and each session stays on the version of its game it started with.
- A game's definition is only available to players allowed to see the game.

## Roles and permissions (2026-05-21)

- Server admins choose on `/admin` which of their Discord server's roles may manage games and settings in Searchlight.

## Discord login (2026-05-21)

- Searchlight now requires logging in with Discord, and the map moves to `/map`.
