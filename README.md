<a href="https://drivine.org/"><img src="https://raw.githubusercontent.com/liberation-data/drivine/master/website/public/images/splash.jpg" alt="Drivine: graph database client for TypeScript, Python and the JVM"></a>

# Drivine Studio

Browse a [Drivine](https://github.com/liberation-data) model, load its views and fragments as `loadAll` does, and
see what came back as a graph; run Cypher, and see it as a graph or as rows. By default the studio reads and never
writes: a connection can be set to allow writes from the Cypher window, and the Canvas only ever reads.

The browser app talks only to this app's own server, which connects to the databases with Drivine (TypeScript). The
same build runs from `npm start`, as a desktop app in Electron, and is meant to run in a container too.

![Drivine Studio's desktop app on a Mac, its Cypher window on Postgres: a statement above, and below it a metro network drawn as a graph of stations and their routes, with the station China Town chosen and its properties shown beside the graph](docs/studio-cypher.png)

*Cypher on Postgres, compiled to SQL by Drivine: the metro network from [Rock ’n’ Roll Traffic Routing, with Neo4j](https://liberation-data.com/saxeburg-series/2018/11/28/rock-n-roll-traffic-routing.html), now on any store. The station chosen is shown beside it.*

## Model files

Each Drivine library writes a module's model as `.drivine/model.json`, beside its build file, when it builds: its
fragments, relationship fragments and views, and how each is stored. The
[format](https://github.com/liberation-data/drivine-cypher-spec/tree/main/model) is shared by the three libraries.

The Catalogue's Folders sheet names the folders the studio looks in: each, and the folders in it, for model files,
leaving out those a build fills (`node_modules`, `build`, `target` and the like). A model file may be named itself.
`DRIVINE_STUDIO_MODELS` names more, separated as `PATH` is. The studio keeps the rest in `models.json` in its home.

It reads the files afresh for each load, so a model the build has just written is the one loaded. Every module's
entries are merged by id. An entry the code no longer declares is greyed out, as the store may still hold it; an id
current in one module and removed in another, as when a class moves, is the current one.

## Loading

Drag a view or fragment to the Canvas, and the studio loads it on the connection in use. Drivine (TypeScript) writes
the Cypher, from Drivine's own models of the file's entries and its own query DSL: the Cypher `loadAll` runs for the
query, which the Canvas shows, and opens in the Cypher window. Conditions are on the root's properties, or on the
nodes a relationship leads to, that one of them meets them or that none does; the roots are ordered by a property of
the root, and limited.

What comes back is drawn as a graph. A node is told apart by its fragment's id, and one whose fragment has none by
all it holds. A temporal value in a condition goes over Bolt as a Bolt temporal value, as drivine4j stores one, and to
FalkorDB as text.

## Icons

Each label in a graph is drawn with an icon from [Lucide](https://lucide.dev), found in this order:

1. **The one you chose.** Press a label in the graph's legend, or in Settings, to choose another, or none, or
   Automatic to have it found again. An icon is a label's: a node's first label, the one it is told by, so a choice
   shows on the Canvas and in the Cypher window alike, for every model and connection with the label. The studio
   keeps your choices in `icons.json` in its home.
2. **A common word in the label.** About eighty words, such as Person, Organization, Issue, Order and Note, each
   with its icon, and the words you add in Settings. The label's words are looked up whole, then each from the last,
   in your words first, so `GithubPerson` is a person, `SampleDocNode` a document, and a word of yours can give one
   of the built-in words another icon.
3. **The nearest icon by meaning.** A small model, `all-MiniLM-L6-v2`, on your computer (below),
   compares the label's words with each icon's name and tags, and takes the nearest. The icon is used only when it
   is near enough: below that, the model was as often wrong as right in a test of sixty labels, and the node is drawn
   plain. An icon of one particular thing, such as a cigarette, a rat or a phone, is taken only for a label that names
   it, as the model would give one to Patient, Disease and Plan; for other labels the next nearest is taken. You can
   add icons of your own to that list in Settings.

**Icons** in Settings (Drivine Studio ▸ Settings…, ⌘, or Ctrl+,) shows every label in the graphs of the connections
that are up, and every label with an icon chosen, with its icon and why it has it: chosen, a common word (and which),
the model's (and how near), or none. A label with none has the model's nearest few icons beside it, to choose one with
a click. Your own common words and icons taken only by name are kept in `icons.json` with your choices, as
`{ labels, words, onlyByName }`; the built-in lists are shown beside them, and are changed only in the studio's code.
Try a Label shows what a label you type would get, and why, with the model's nearest icons and how near each is.

Run on its own (the desktop app, or `npm run dev`), the studio asks the model of the
[Fornax4j](https://github.com/liberation-data/fornax4j) server that the apps on your computer share, and carries no
model or model runtime of its own. It joins that server as the Cypher window opens, read-only: it never starts,
installs or updates Fornax4j, and never downloads the model to it. It checks the server is the one its `server.json`
names, by the proof that server gives before the studio sends it anything. With no Fornax4j server running, one too
busy to give that proof within ten seconds, one whose `server.json` isn't taken (the studio's log says why, and the
`chmod` that fixes it), or one without the model (`all-minilm-l6-v2`), labels get their chosen and common-word icons
alone, and the studio looks again a minute later. The labels on a page are asked about in one call. Hosted in a Desk app, the studio asks nothing
of the computer it runs on: labels get their chosen and common-word icons alone. The page build (`npm run build:page`)
runs the same model in the browser, from the page's own files. The icons' own vectors are in the repository, made by
`npm run icon-vectors` after an upgrade of Lucide or the model.
`npm run test:icons` runs the model, through a running Fornax4j server, over sixty labels with the icons that would be
right for them, and fails on a wrong icon, or on fewer right than before: run it after a change to the model, the
common words or the icons taken only by name, or to Fornax4j's build of the model.

Earlier versions of the studio ran the model themselves, and kept it in `models` in its home (`~/.drivine-studio/models`); that folder
is no longer read.

## Appearance

Appearance, in Settings (Drivine Studio ▸ Settings…, ⌘, or Ctrl+,), is Light, Dark, or System, which is as the system
is and changes when it does. The choice is kept in the browser, or in the desktop app, whose own menus and dialogs
follow it.

## Connections

The Connections window (its dock item; Drivine Studio ▸ Connections…; or Connections… in the connection menu at the
end of the menu bar) adds, tests, changes and removes the databases the studio reads: Neo4j, Memgraph, Neptune,
FalkorDB, Postgres, Oracle and SQLite. Each may be set to allow writes from the Cypher window: see Allowing writes. The studio keeps them in `connections.json` in `~/.drivine-studio`, or in
`DRIVINE_STUDIO_HOME`. The file holds passwords, so the studio writes it readable by its owner alone; the browser
is only ever told whether a connection has one.

The connection in use is the connection menu at the end of the menu bar, with its lamp before its name where the
studio draws the bar itself: off while it is first tried, then green, or red where it doesn't answer or can't be used
as set. The menu lists each connection with its database, or why it can't be used now, and choosing one switches to it.

On Postgres and Oracle, the connection names the graph as well as the database: the graph names its tables,
`<graph>_node` and `<graph>_edge`, and is `drivine` unless named, as in Drivine. A test reads the graph's nodes, so
it says when the tables are not there. The studio makes no tables in a database it is pointed at unless asked to: an
application using Drivine makes them, as it first connects. Where a test says the graph is not there, **Create the
Graph** makes it, with Drivine's own first connection, as that application would: a change to the database's schema,
made whether or not the connection allows writes, never on its own, and never on the environment's
connection, which never writes. Where the connection's user may not make
tables, or the database may only be read, it says that it made no graph. A graph that is there already is left as it is.

**New in Docker…**, in the desktop app and the studio run on its own (never hosted: see "Hosted in a Desk app"), runs
a database here in Docker instead (any kind but Neptune and SQLite), with Drivine's test settings, and makes the
connection to it once its container's start is under way; the connection's editor then shows
how the start goes, with Start to try again. The studio runs one container of each kind, so a second database of a
kind New in Docker already made is refused before anything is kept, naming the connection that container is for. On Postgres and Oracle, that database is the studio's own scratch one, so
the studio makes its empty graph, with Drivine's `connect()`, before the connection's first statement: only while the
studio's own container is running on the connection's port, and only while the connection still points where New in
Docker made it (changing its type, host, port or database makes it an ordinary connection). A container made before
may hold a graph in an earlier Drivine's layout: `connect()` gives an empty one the current layout, and refuses one
that holds anything. Such a connection's editor starts, stops and removes its container, and where its test fails
because the container is stopped or gone, it says so and offers to start or make it again. Where Docker isn't running,
it says how to start it on this system (Docker Desktop on macOS and Windows; on Linux `sudo systemctl start docker`, or
Docker Desktop's user service), and where Linux refuses this user Docker's socket, to join the `docker` group; the
studio never starts Docker itself.

**New Sample Graph…**, beside New in Docker and on the empty Connections window, in the desktop app and the studio run
on its own (never hosted), makes a sample graph to look at, with no server and nothing downloaded: a new SQLite file in
`samples/` in the studio's home (`northwind.db`, then `northwind-2.db` beside it, never over one there), the sample
loaded into it with Cypher through Drivine, and a connection to it named after the sample. The connection is added only
once the sample is in, and only reads, as an opened file's does: Allow writes, in its editor, is the person's to turn on.
The studio then uses it, and opens the sample's first saved query in Cypher. Where the sample doesn't load, it says why,
and keeps neither the file nor a connection. There are two samples, each saying where it is from and under what licence:

- **Northwind**, Microsoft's sample trading company, converted to a graph (`scripts/samples/northwind.mjs`) from
  `instnwnd.sql` in [microsoft/sql-server-samples](https://github.com/microsoft/sql-server-samples/tree/master/samples/databases/northwind-pubs),
  under the MIT licence, whose notice is in `src/server/samples/northwind/LICENSE`.
- **Kitchen**, a small graph of recipes written for the studio, under its own Apache-2.0 licence.

Each is a folder in `src/server/samples`: its `sample.json` (what it is, its source, licence, size and saved queries),
its `load.cypher` (its statements, each ending in a `;` at the end of a line) and its rows, `data.json`.

Any other connection only connects, to a database already running, a Docker one included. Once a connection to this
machine passes its test, its editor names the Docker container that publishes its port and serves its kind, with the
image it was made from, and **Link It** links the connection to that very container (not one found in its place since
it was named, which is said instead). A linked container is only ever started: where the
connection's test fails because it is stopped, the editor offers to start it (`docker start`, by the very container
linked, and only while it still publishes the connection's port), and the studio never stops, removes, replaces or
makes it. Where two containers would serve the connection, none is offered, as which is meant can't be told. Changing the connection's
type, host or port forgets the link, as **Forget It** does. The environment's connection is never linked.

The studio works with Podman as well as Docker: wherever Docker is said above, Podman does the same. Settings'
**Containers** chooses which: Docker, Podman, or Automatic, which uses the one that keeps the studio's containers, else
the one whose engine is running, else Podman on Linux and Docker elsewhere (and Podman where `docker` is Podman under
Docker's name). The choice is kept in `settings.json` in the studio's home; `DRIVINE_STUDIO_CONTAINERS` (`docker` or
`podman`), in the environment the studio is started in, sets it instead, and Settings then can't change it. Podman is
given an image's whole name (`docker.io/library/…`), as it asks which registry a short one is from. A connection keeps
the tool its container was made or linked with, and the studio asks after that container with that tool alone, whatever
is chosen later; a connection made before the studio knew Podman is Docker's.

A SQLite connection is a file, with no host, port, user or password: its **File** is the file's whole path, from the
root or from `~` (in the desktop app, **Choose…** picks it), and its graph names its tables in the file, as on
Postgres. Drivine makes a file that is not there, and the graph's tables on its first connection, but the studio
makes neither unless asked to (it makes the tables, with **Create the Graph**, but never the file): a test says when
there is no file at the path, or when the file has no `<graph>_node` table, which it reads with the file opened read-only. SQLite needs no server, so there is nothing to run in Docker for it.

An application may have the file open while Studio reads it. Drivine keeps its files in WAL mode, and any SQLite
connection to such a file, even a read-only one, joins the application's shared index (the file's `-shm`) and writes
to it, which can crash that application. So Studio never opens a file in WAL mode to read it. It reads a copy of the
file and its `-wal`, taken again whenever the file has changed, so each statement sees what the application last committed.
Where the disk can clone a file (APFS on a Mac, Btrfs or XFS on Linux), the copy costs next to nothing; elsewhere, as on
ext4, it takes about as long as reading the file once, each time the file has changed. While the file's `-wal` or `-shm`
is beside it, meaning another application has it open, Studio writes nothing to it and doesn't make a graph in it, even
on a connection that allows writes: write through that application, or close it first. Testing the connection then
says that another application has the file open.
`DATABASE_TYPE=SQLITE` with `DATABASE_NAME` set to the file's whole path describes one in the environment.

Drivine's own environment variables, as an application reads them (`DATABASE_TYPE`, `DATABASE_HOST`,
`DATABASE_PORT`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_NAME`, `DATABASE_DEFAULT_GRAPH_PATH`), add one more
connection, which the studio cannot change: so a container needs no file. `DRIVINE_STUDIO_CONNECTION_NAME` names it.

## Cypher

The Cypher window runs a statement on the connection in use, with parameters as a JSON object, and shows what came
back as a graph, when there are nodes in it, and as rows. It reads 1000 rows unless told otherwise, and at most
10,000. ⌘↵ runs it. The **SQL** tab beside them shows what the statement last run is run as: on Postgres, Oracle and
SQLite, the SQL Drivine compiles it to, to copy, with what runs first and its parameters bound by name rather than
written into it, or why the compiler refuses it, in its words; on a graph engine, that the engine runs the Cypher
itself. It is the statement as Drivine compiles it, not the one the studio wraps it in to read each node whole (see
below).

On Postgres, Oracle and SQLite, **SQL as you type** shows the same beside the editor for what is typed, compiled again
each time typing pauses, without running it: the compiler's refusal while a statement is unfinished, or why the
parameters can't be read. It only compiles, on the studio's server or in the page, and is on until turned off.
**Compare stores**, at its top, compiles what is typed for Postgres, Oracle and SQLite at once, whichever the
connection is: whether each compiles it or refuses it, in its own words, a note where some compile it and some don't,
and each one's SQL. It needs none of those databases, in the page too. Neo4j, Memgraph and FalkorDB run the Cypher
itself, so they have no SQL to compare.

A list of more than 32 numbers, or of more than 64 items of any kind, as an embedding is, is shown as a chip, such as
`[1536 numbers]`, in the rows and in what is shown of a node or relationship chosen in a graph, on the Canvas too. Size
alone decides. The chip opens every value, with how many there are, to copy as JSON; a list or map that holds one shows
it as its chip and opens the whole of it. A node's property is called an embedding, `[embedding · 1536 dims]`, only
where a model read declares it a vector on a fragment whose labels the node carries.

The editor draws Cypher in colour, and completes labels and relationship types after a colon, property keys after a
dot or in a map, and Cypher's own words. The names are the connection's graph's, read only: on Neo4j and FalkorDB
from what they keep (`db.labels()` and the others), on Memgraph and Neptune from a sample of 10,000 nodes and
relationships, and on Postgres, Oracle and SQLite every label and type from the graph's tables, and property keys
from a sample of them, so a key on only a few nodes may not be offered. The studio keeps them in the browser, per
connection, and reads them again when the connection is chosen, after a statement that wrote, and when the studio
comes back to the front, in the browser or the app, a minute or more since.

A graph of up to 300 nodes can be drawn in 3D as well as 2D, with the switch above it; a bigger one is drawn in 2D,
and the choice is kept for the next small one. In 3D a click focuses a node and its neighbours, the legend's
checkboxes fade a label's nodes, and an icon is chosen in the 2D legend.

By default the studio never writes. A statement that writes (`CREATE`, `MERGE`, `SET`, `REMOVE`, `DELETE`, `FOREACH`,
as the Cypher compiler reads it) on a connection that doesn't allow writes is refused before it is sent, on every
store, with what to do: turn on Allow writes for the connection in Connections (see below). Anything else, a procedure
call included, is sent, and runs where it can't write. Over Bolt (Neo4j, Memgraph, Neptune), a statement runs in a read session, whose
transaction the database will not let write, and which the studio rolls back all the same. On FalkorDB, which has no
transactions, it runs as a read-only query, which FalkorDB will not let write. A procedure that opens transactions of
its own, as some of APOC's do, is beyond both: give the studio a user that may only read, and that is the whole
guarantee.

On Postgres, Oracle and SQLite, Drivine (TypeScript) compiles the Cypher to SQL over the graph's tables, with the compiler a
`PersistenceManager` compiles a Cypher statement with there: what it takes, and how its results can differ from a
graph engine's, is in Drivine's guide, under [Cypher on a relational database](https://github.com/liberation-data/drivine/blob/master/docs/04-cypher-on-a-relational-database.md). Drivine gives a node there as its
properties alone, so the studio runs the statement inside another that gives each item of its `RETURN` whole, a node with its id and labels
and a relationship with its type and ends, and draws them as it draws a graph engine's: `MATCH
(p:Person)-[r:ACTED_IN]->(m) RETURN p, r, m` is a graph, and `RETURN p.name` rows. A node in a map, or picked by an
expression, as `head(collect(p))`, comes back as its properties: name it first, as in `WITH p LIMIT 1 RETURN p`. A path is refused there: return `nodes(p)` and
`relationships(p)` in its place. A graph kept in an earlier Drivine's store layout is refused too, and left as it is.
The studio never brings a graph's tables up to date either, even as a user who could: on Postgres, until the graph's
owner, or another user with DDL rights, opens it once with an application on Drivine 11 or later, a statement that
takes `toFloat()` of a text fails, as `toFloat(p.name)`, and on a graph last opened before Drivine 10 one that takes
`toString()` of a property or a list too, as `toString(p.name)` or `toString([1, 'a'])`, whatever the value turns out
to be, saying that the graph needs ensuring (see
[store layout drivine:18](https://drivine.org/store-layout/18/)). A
statement that writes (`CREATE`, `MERGE`, `SET`, `REMOVE`, `DELETE`, `FOREACH`, in a `CALL { … }` too) is
not sent; the rest runs in a transaction made read-only before anything runs in it, which the studio rolls back all
the same, or on SQLite on the file opened read-only, which SQLite will not let write. Views and fragments are not loaded on them yet: Drivine loads them with SQL of its own, not Cypher.

### Allowing writes

A connection's **Allow writes** setting, in the Connections window, lets a statement run in the Cypher
window write. It is off unless turned on, and kept in `connections.json` with the rest of the connection; the
environment's connection never allows writes. The Cypher window says, above what a statement gives back, that the
connection in use allows writes. The Canvas, its loads and a connection's test only ever read, whatever the setting.

With it on, a statement in the Cypher window runs in a transaction that may write, and is committed: over Bolt, in a
write session; on FalkorDB, as a query that may write, which FalkorDB, having no transactions, has done once it
answers; on Postgres, Oracle and SQLite, a statement that writes runs as Drivine compiles and runs it, as a
`PersistenceManager` does, in a transaction that is committed, and a statement that only reads runs as above. Beside
the rows, the window says what changed, as the database counts it: nodes and relationships created and deleted,
properties set, labels added and removed, from Neo4j's and Memgraph's summary counters and from FalkorDB's statistics.
Drivine gives no counts on Postgres, Oracle and SQLite, so there the window says only that the statement ran, and what it
returns comes back as Drivine gives it, a node as its properties alone: a later `MATCH` draws it.

Where the connection is lost as a write is committed, or on FalkorDB as it runs, the database may have done it: the
window says so rather than that it failed, so look before running it again. Where FalkorDB has run a write, and what
it returned can't be read, the window says that it is written.

The server answers only the studio's own pages, on `localhost`: a page of another site, or one whose name has been
pointed at this machine, is refused. `DRIVINE_STUDIO_ALLOWED_HOSTS` names the hosts to answer to in its place, as a
container behind a name of its own needs.

## Trying it

```sh
npm install
npm run dev                                    # http://localhost:5187
```

Add a connection in the Connections window, and a folder with model files in the Catalogue's Folders sheet: a
drivine4j checkout, say, whose `drivine4j-sample` has one. Then drag a view to the Canvas, or run Cypher in the
Cypher window.

`npm run build && npm start` serves the standalone build on the same port. `npm test` runs the tests, SQLite's among
them, since it needs no database running, and `npm run test:db` the ones against Neo4j, FalkorDB, Postgres and Oracle, in Docker, the sample domain's loads among
them, and New in Docker end to end on each engine it runs, Memgraph too. `npm run build && npm run test:standalone` starts the built server, run on its own and hosted by the `DESK_*`
variables, and checks it serves as it always has. On Linux, `npm run package:linux && npm run test:memory` starts the
packaged desktop app and holds its memory, idle and after a session on a SQLite file, to the budgets in
`memory-budget.json` (nightly, in memory.yml).

## Desktop app

The desktop app runs the same standalone server inside Electron and opens a window on it. Its log is
`drivine-studio-electron.log` in the system's temporary directory (Drivine Studio ▸ Open Log File). On a Mac the
studio's menus are the app's menu bar, at the top of the screen, with the connection menu a menu bar extra. On Linux
and Windows the window draws the studio's own menu bar, as the browser does, with the connection menu at its top right,
and the app has none of its own: Ctrl+Q quits, Ctrl+R reloads, Ctrl+Shift+I opens the developer tools, Ctrl+0, Ctrl+=
and Ctrl+- zoom, and F11 is full screen, as the native bar's were, on any keyboard layout: where a layout types no
Latin letter or digit on a letter or digit key (Russian, Greek, AZERTY's à), the one printed on it on a US keyboard
counts.

```sh
npm run electron            # build, then open the app
npm run electron:watch      # the dev server, with the app on it and its dev tools open
npm run package:mac         # an unpacked app in dist/; package:mac:dmg, package:win, package:linux and package:all too
```

Each [release](https://github.com/liberation-data/drivine-studio/releases) carries the macOS app for Apple silicon,
signed with a Developer ID and notarized by Apple, and the Linux `.deb` and `.rpm` (x86_64, also served from a signed
package repository; and, from the release after v0.7.1, arm64). There is no Windows or Intel Mac download yet: build the
app yourself for those ([below](#install-it-yourself)).

`package.json`'s `overrides` hold electron-builder's `tar` at 8 (`app-builder-lib`'s own, and node-gyp 13's), as tar 7
has advisories fixed only in 8 and electron-builder still asks for `^7`. electron-builder calls tar only to make and
read archives by file, which tar 8 keeps; packaging rebuilds no native module, so node-gyp is not run. Remove them once
electron-builder depends on tar 8 itself.

### Opening a SQLite file

An application built on Drivine that keeps its graph in a SQLite file can hand that file to Studio. On a Mac or on
Linux, right-click a `.db`, `.sqlite` or `.sqlite3` file and choose Open With, then Drivine Studio; on a Mac you can
also drop it on Studio's Dock icon. From a terminal:

```sh
drivine-studio ~/my-app/store.db                  # Linux: the .deb and .rpm put it on the PATH
open -a "Drivine Studio" ~/my-app/store.db        # macOS
```

On a Mac, installing Studio doesn't change which app opens SQLite files: double-clicking one still opens the app that
opened it before, and Studio opens it only where no other app does. On Linux, a default you have chosen for SQLite files
stays; where none is chosen, the desktop picks among the apps that open them, and may pick Studio.

Studio opens the file on a connection named after it, read-only, and draws its graph in Cypher. A file it has opened
before, by any path to it, opens on the same connection, as does one you added yourself, which keeps its own settings:
Studio says where its graph is one the file doesn't have. A file with several graphs opens on the graph named `drivine`,
where an application writes when it names no graph. A file without one opens on its first graph by name. Studio names
the others: choose one in Connections to see it. What Studio opened, or why it didn't, is said in a note that goes on
its own. A file that holds no Drivine graph (no `<graph>_node` and `<graph>_edge` tables) is refused, with why, and no
connection is added. Several files handed over at once are opened in turn, each with its own note, and Cypher shows the
last. Where Studio is running already, the window there takes the file. To let a connection write, allow it in
Connections.

### The drivine command

The macOS and Linux apps carry `drivine`, the Drivine command, at the version `package.json` pins (`drivineCli`): the
signed binary of drivine4j's release, checked against the sha256 `package.json` pins for it and the one drivine4j
published beside it (`npm run fetch:cli`, which each macOS and Linux `package:` script runs for its system).
**Drivine Studio ▸ Install drivine Command…** puts it on your PATH, as a link to the one in the app, so an update of the
app updates it too:

- **For you:** Studio links it in `~/.local/bin`, with no password.
- **For all users:** Studio runs nothing as an administrator. It shows the one line an administrator runs in a terminal
  (`sudo mkdir -p '/usr/local/bin' && sudo ln -sfn '…/cli/drivine' '/usr/local/bin/drivine'`), with Copy, and only for an app only an administrator can
  change, as the .deb and .rpm put it under `/opt`: the command runs for every user, root too, so it never points at an
  app you copied in yourself, such as one dragged into Applications. That link is the administrator's: Studio never reads
  or changes it (to remove it, `sudo rm /usr/local/bin/drivine`). Studio's menu is about its own link, in `~/.local/bin`.

Where that folder isn't on a new terminal's PATH, the app shows the one line to add to your shell's profile, with Copy:
it never edits a profile. It replaces or removes only a link it made, and leaves any other `drivine` as it is. Run from
a disk image or another disk in /Volumes, or a copy macOS has moved to open it, it asks you to move the app to Applications first. Once installed,
the item reads **Uninstall drivine Command…**; while Studio's link runs another copy's `drivine`, it stays Install, which asks before pointing it at this copy. Where the copy it ran is gone (the app was moved), Studio points its link at itself as it starts. There is no Windows build of `drivine` yet, so no item on Windows.

### Install on macOS

On a Mac with Apple silicon (M1 or later), download `drivine-studio-mac-arm64.dmg` from the
[releases page](https://github.com/liberation-data/drivine-studio/releases), open it, and drag Drivine Studio to
Applications. `drivine-studio-mac-arm64.zip` holds the same app, for those who'd rather unzip it. The app is signed and
notarized, with the ticket stapled to it, so on first launch macOS asks only whether to open an app downloaded from
the internet, and opens it. The app doesn't update itself: to update, download the new release and replace the app in
Applications. An Intel Mac has no download: build the app yourself ([below](#install-it-yourself)).

### Install on Linux

Install `drivine-studio` from Liberation Data's package repository (x86_64), so `dnf upgrade` or `apt upgrade` brings
each release:

```sh
# Fedora, RHEL and other dnf systems
sudo curl -fsSLo /etc/yum.repos.d/liberation-data.repo https://packages.liberation-data.com/liberation-data.repo && sudo dnf install drivine-studio
# Ubuntu (22.04+) and Debian (12+)
sudo curl -fsSLo /etc/apt/keyrings/liberation-data.asc https://packages.liberation-data.com/liberation-data.asc && sudo curl -fsSLo /etc/apt/sources.list.d/liberation-data.sources https://packages.liberation-data.com/liberation-data.sources && sudo apt update && sudo apt install drivine-studio
```

The repository is signed, and its key is trusted for it alone. The same lines, and how to downgrade or remove the
repository, are in [liberation-data/packages](https://github.com/liberation-data/packages#readme), which keeps them in
one place.

To install just this once instead, the `.deb` and `.rpm` are on the
[releases page](https://github.com/liberation-data/drivine-studio/releases):
`sudo apt install ./drivine-studio-linux-amd64.deb` or `sudo dnf install ./drivine-studio-linux-x86_64.rpm`. A package
installed that way doesn't update itself; the repository install upgrades with the rest of the system.

On an arm64 machine (a Raspberry Pi 4 or 5 on a 64-bit OS, an Ampere server, an arm64 VM), releases after v0.7.1 carry
`drivine-studio-linux-arm64.deb` and `drivine-studio-linux-aarch64.rpm`, to install this way:
`sudo apt install ./drivine-studio-linux-arm64.deb` or `sudo dnf install ./drivine-studio-linux-aarch64.rpm`. The
package repository has no arm64 packages yet ([liberation-data/packages#15](https://github.com/liberation-data/packages/issues/15)),
so the lines above install nothing there, and an arm64 install is updated by hand, with each release's package.

### Checking a download

Each release after v0.7.1 carries `SHA256SUMS`, the sha256 of every file on it, and an attestation of each file's
build provenance: that this repository's release workflow, at the release's commit, made it. With the files you
downloaded in one folder:

```sh
sha256sum -c --ignore-missing SHA256SUMS                                   # shasum -a 256 -c on a Mac
gh attestation verify drivine-studio-mac-arm64.dmg --repo liberation-data/drivine-studio
```

### Install it yourself

You can also build the app yourself, on the machine that will run it. That is the way to have it on Windows or on an
Intel Mac, which have no download yet. A downloaded app is marked by the browser that fetched it, and Windows's
SmartScreen stops an unsigned one; an app built here was never downloaded, so it opens like any other.

You need git and Node.js 22 or later. Then:

```sh
git clone https://github.com/liberation-data/drivine-studio.git
cd drivine-studio
npm ci
```

- **macOS:** `npm run package:mac` makes `dist/mac-arm64/Drivine Studio.app` on Apple silicon (`dist/mac/` on Intel).
  Drag it to Applications. It is signed for this Mac alone, which is all a Mac needs to run what it built. An app built
  on an Intel Mac carries no `drivine` command, as drivine4j publishes none for Intel Macs.
- **Windows:** `npm run package:win` makes `dist\win-unpacked\Drivine Studio.exe`, to run where it is;
  `npm run package:win:installer` makes an installer in `dist\` as well. Build it on Windows.
- **Linux:** `npm run package:linux:installers` makes a `.deb` and an `.rpm` in `dist/`. Install with
  `sudo apt install ./…deb` or `sudo dnf install ./…rpm`. Build it on Linux. The `.rpm` needs `rpmbuild` on the machine
  (`sudo dnf install rpm-build`, or `sudo apt install rpm`). Each installs `drivine-studio.desktop`, whose
  `StartupWMClass` is the running window's class, `drivine-studio` (`desktopName`), so GNOME and KDE show the window
  under the launcher, with its icon. Each also owns `/usr/share/drivine-studio/installed-by-package`, which says apt or
  dnf installed the app in `/opt/Drivine Studio` (`build/linux/`): an updater leaves such a copy to the package manager
  (`installed-by-package.cjs`), and Liberation Data's package repository takes no package without it. The `.rpm` owns
  no `/usr/lib/.build-id` links (`_build_id_links none` in `build.rpm.fpm`): another Electron app's package owns the
  same links, and dnf would refuse whichever of the two came second. Each depends on electron-builder's own list plus
  the ALSA and GBM libraries (`build.deb.depends`, `build.rpm.depends`), which a minimal Ubuntu or Fedora lacks and the
  app won't start without.

The app serves the studio on port 5187, as `npm run dev` does, so stop a dev server before opening it, or open it from
a terminal with `PORT` set to another port. To update, `git pull`, `npm ci` and package again.

## Hosted in a Desk app

A Desk host, such as Embabel Worlds, can run the studio as one of its workspaces. The installed app says it can be
hosted with `"deskHost": { "protocol": 1, "sessionCookie": "drivine-studio-session" }` in its `package.json` (Studio
0.4.0 and later), and the host starts it with its own Node:

    node desk-server.cjs        (in resources/app/.next/standalone, with nothing secret in argv or env)

That folder is regular files only, with no symlink, as a host's runtime takes it: `npm run build` replaces the
symlinked aliases Turbopack makes for the server's external packages with each package's own name
(`scripts/standalone-externals.cjs`), so neo4j-driver, Drivine and its compiler are each still loaded once.

The host writes the launch to stdin as one line of JSON:

```json
{
  "schema": 1,
  "deskSession": { "secret": "<32 bytes, base64url>", "workspace": "drivine-studio", "origin": "http://127.0.0.1:47213" },
  "listen": { "host": "127.0.0.1", "port": 47213 },
  "dataDir": "<the host's private directory for the studio>",
  "database": { "type": "neo4j", "uri": "bolt://127.0.0.1:7687", "database": "neo4j", "user": "reader", "password": "…", "readOnly": true, "label": "My world" }
}
```

- **stdin stays open as the lease:** its end means the host has gone, and the studio stops. So does SIGTERM, each
  within the host's 4 seconds.
- It listens on `127.0.0.1` and that port alone, and only once it is ready, so the host's first answered `GET /` is
  the sign it is up.
- A launch it doesn't understand, or one whose origin isn't where it is told to listen, exits 2 before it listens.
- `dataDir`, where given, is where it keeps its connections and queries; `database`, where given, is the world's
  database (below). The launch stays in the server's memory: never in its environment, nor its log.

The registration a host gives it: `{ id: 'drivine-studio', title: 'Drivine Studio', origin, icon` (a `data:` URI of
`resources/app/build/icon.png`, 512px, within a host's 256 KB for an icon; the 1024px `build/icon-1024.png` is the
packages' own)`, start: 'lazy', restart: 'backoff', restartLimits: { tries: 5, withinMs: 60000 },
stoppable: true, idleStopMs: 1800000, sessionCookie: 'drivine-studio-session' }`. It starts no download and publishes
nothing: hosted, it never asks for the icon model (nor looks for a Fornax4j server), so labels'
icons come from their chosen and common-word icons alone, and the model's nearest icons are not offered.

Hosted, it runs no containers either. A host may give it a home of its own, where Docker's and Podman's images and
containers would be the hosted session's, not the person's own, so **New in Docker…**, a connection's container, the
link to one and Settings' **Containers** are not shown, and every route that would run `docker` or `podman` is refused
with a 404, `A hosted studio runs no containers.`: nothing is run, whoever asks. New in Docker is the desktop app's,
and the studio's run on its own. For the same reason **New Sample Graph…** is not shown, and `/api/samples` answers a 404,
`A hosted studio makes no sample graph.`: a sample is a file made in the studio's home.

Started by hand, the same settings can be given in the environment instead: `DESK_SESSION_SECRET`,
`DESK_WORKSPACE_ID`, `DESK_ORIGIN`, `HOSTNAME=127.0.0.1` and `PORT=<that port>`, and the world's database as below.
The server refuses to start where only some of these are set, or where it would listen anywhere else. Hosted:

- **Sign-in:** the host's preload gives the page a one-time token (`window.deskHost.token()`), which the page posts
  to `/desk/session` for a cookie of the studio's own, `drivine-studio-session`. The server checks the token itself,
  against the secret, by desk's `checkToken`.
- **Every `/api` route needs that cookie** (any copy of it, where a request carries more than one). Every request's
  Host must be the registered origin's, port included, and an Origin, where one is sent, must be that origin.
- **Every response is attested** where `desk-server.cjs` started it (from the environment, it attests nothing; desk's
  README, "A hosted app's backend"): a request whose Host isn't the studio's
  own, or that has a foreign Origin and isn't a GET, HEAD or OPTIONS, is refused with a 403; otherwise, where it
  carries one good `X-Desk-Challenge` made with the launch's secret, its response carries the answer in
  `X-Desk-Attestation`, with `Cache-Control: no-store`, whatever Next writes after (`desk-attest.cjs`). The checks
  are desk's own, from `@liberation-data/desk/backend`.
- **Suspended,** the studio cancels the reads under way, closes its connections, and answers within a second whether
  the host may stop it (`/api/desk/lifecycle`). A write under way is never cancelled: until it ends, the host may not.
- **The host's frame:** where the page has a Desk host's bridge (`globalThis.deskHost`, from desk 0.44), the host
  draws the one menu bar, dock, Settings and About. The studio declares itself to it: its name, version, links and
  the versions its About lists, and its Settings section (Icons), which opens the studio's own Settings window. It
  wears the host's theme, so it has no Appearance of its own there, and the host's accent in place of Drivine's teal
  (Desk's, where the host's theme gives none), so it reads as part of the host. Its dock goes with each icon drawn as a PNG in the
  theme's ink, drawn again when the theme changes, and its menu without About and Settings…, which the host's frame
  has. The connection in use is its status menu, at the end of the host's bar. Where the host says it
  draws the wallpaper itself (its role's `drawsWallpaper`, from desk 0.63), the studio draws no water or wallpaper of
  its own, so the host's one picture shows through behind its windows. Its welcome on the empty desk is on Desk's
  panel for text on a wallpaper (`.desk-on-wallpaper`), in the theme's ink, as a host's picture can be any colour.
  Where the host says a welcome for the studio (its role's `welcome`, from desk 0.64), that welcome is shown in place
  of the studio's own: its title (or the studio's name), its text as plain text, and its one action, a link or a
  command sent back to the host. The studio's Explore and Cypher stay under it.

With none of these set, the studio is as it always was.

### The world's database

The host gives the studio the database to open in the launch's `database`:

- `type`: Drivine's database type, in any case (`neo4j` or `NEO4J`).
- `uri`, as `bolt://world:7687`, `neo4j+s://…` or `postgres://world:5432/name`: its scheme is the protocol Drivine
  connects with, and it gives the host and port, and the name in its path (SQLite's file, from the root). Or `host`
  and `port` apart, which are taken over the uri's where both are given. A user and password in the uri are not read.
- `name`, or `database` as a host may call it (`name` is taken where both are), and `graph`.
- `user` and `password`, or a short-lived token in the password's place.
- `readOnly`: true unless the host says false (below).
- `label`: what the Connections window calls it, as given, with "(read-only)" added where it doesn't say so already.

Fields the studio doesn't know are left alone; a known one of the wrong kind (a port that isn't one, a `readOnly`
that isn't true or false, text that isn't text) refuses the launch. Started by hand, it is given in the variables any
app that uses Drivine is given:

- `DATABASE_TYPE`: one of `NEO4J`, `MEMGRAPH`, `FALKORDB`, `NEPTUNE`, `POSTGRES`, `ORACLE` or `SQLITE`.
- `DATABASE_HOST` and `DATABASE_PORT`; for SQLite, no host, and the file's whole path in `DATABASE_NAME`.
- `DATABASE_PROTOCOL`: on Neo4j, Memgraph and Neptune, the scheme Drivine connects with, as `neo4j+s`; `bolt` unless set.
- `DATABASE_USER` and `DATABASE_PASSWORD`, where the database needs them.
- `DATABASE_NAME`: Neo4j's database, Postgres's database or Oracle's service.
- `DATABASE_DEFAULT_GRAPH_PATH`: the graph on Postgres, Oracle and SQLite, `drivine` unless set.
- `DRIVINE_STUDIO_CONNECTION_NAME`: what the Connections window calls it, as the world's name. Hosted with none, it is
  "World graph".
- `DATABASE_READ_ONLY`: `false` for a connection the studio doesn't call read-only; anything else, or unset, is true.

That connection is first in Connections, and the studio opens on it until the person chooses another. It is fixed:
the studio can't change or remove it, and its password stays on the server. It never writes, and can't be made to:
its Allow writes, where it shows one, is off and can't be turned on, and no variable turns writes on. Read-only, as
it is unless `DATABASE_READ_ONLY` is `false`, it is named "(read-only)" and its editor says so in place of Allow writes.
Either way, a statement in the Cypher window that writes (CREATE, MERGE, SET, REMOVE, DELETE or FOREACH, as the Cypher
compiler reads it) is refused, with a 403, before it is sent, saying that the connection is read-only by design. One the compiler doesn't read, as a procedure call, is sent, and runs where it can't write, as every
statement on a connection that doesn't allow writes does: in a read session over Bolt, rolled back, a read-only query
on FalkorDB, a read-only transaction on Postgres and Oracle, SQLite's file opened read-only. A procedure that opens
transactions of its own, as some of APOC's do, is beyond those: a database user that may only read is the whole
guarantee, so a host should give one.

The person may add a connection of their own beside it, as anywhere, and allow writes on that one at their own risk:
the Connections window says, as Allow writes is turned on, that it is their own connection, apart from the world's.

A `DATABASE_TYPE` that isn't one of those, or the rest set so they can't be used (no host, a port that isn't a number
from 1 to 65535, Postgres or Oracle without `DATABASE_NAME`, SQLite without the file's whole path), doesn't stop the
studio. Hosted, the server says what is wrong once as it starts, without the password. The Connections window shows the
same on the connection, as does each use of it, and the connection menu says it can't be used as set. A
database that isn't up yet is not a problem: the studio connects when it is first asked to.

## Where it is going

- Model files read straight from GitHub, with nothing built.
- Conditions on a relationship's own properties, and along a path.
- Loading views and fragments on Oracle, Postgres and SQLite, with the SQL Drivine (TypeScript) loads them with.
- A container image, from the same standalone build.

## License

Apache-2.0
