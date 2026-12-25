# NetworkVisualizer3D

See every connection your computer makes, live, in 3D.

[Try the demo](https://georges999.github.io/NetworkVisualizer3D/) in your browser, with made-up data.

![The world view: packets travelling between this computer and hosts around the globe](docs/world.png)

Each streak is real traffic: amber is arriving, pink is leaving. Everything on screen is measured by your own computer, and what it finds stays there.

| Apps | Home network |
|---|---|
| ![Programs around this computer, each with the hosts it talks to](docs/apps.png) | ![Devices around the router, with the internet above it](docs/home.png) |

## Start

**On Windows**, [download the latest version](https://github.com/Georges999/NetworkVisualizer3D/releases/latest), unzip it and double-click `NetworkVisualizer3D.cmd`. Install [Npcap](https://npcap.com) to see traffic; without it you still see connections.

**From source**, you need [Node.js](https://nodejs.org) 22.18 or newer. On Windows, install [Npcap](https://npcap.com) to see traffic; without it you still see connections.

```
npm install
npm start
```

Your browser opens at http://localhost:4780. The first start takes a few seconds longer while the location database unpacks.

To look around without the collector, open http://localhost:4780/?demo, which shows made-up data.

## What it shows

- **World.** Where your connections go. Select a host to see which apps use it, how fast it answers, and the route to it.
- **Apps.** Which program is talking to whom, and how much.
- **Home network.** The devices around you, and why each was identified the way it was. The list builds itself by listening; press Scan to look actively.
- **Timeline.** The last ten minutes. Click to go back, press Space to play. Save a recording from the search menu and drop the file on the window to open it again.
- **What happened?** Drag across the timeline, or press M, open an app, and press M again. You get the apps, hosts, countries and amounts in that stretch, in order of contact.
- **While you were away.** After five minutes or more without keyboard or mouse input, a report of what your computer did meanwhile (Windows only).
- **Data used.** Totals per app for today, 7 days or 30 days.
- **Findings.** Unencrypted connections, programs that accept connections from your network, devices never seen before (after a day on that network), and, after a week of learning, apps that use a network operator for the first time.
- **Sharing.** Save a picture, with names hidden unless you ask for them, or a recording without addresses, host names or device names. App names and server cities remain in it.
- **Watching.** Press F to hide the panels, and turn on sound from the search menu to hear your traffic.

| Key | |
|---|---|
| `1` `2` `3` | Switch view |
| `Ctrl K` or `/` | Search apps, hosts, countries, devices and actions |
| `Space` `L` | Pause or play, back to live |
| `M` | Measure what happens next, then stop |
| `F` | Hide the panels |
| `+` `-` `0` | Zoom, reset the camera |
| `Esc` | Close or deselect |

## Locations are checked against the speed of light

IP location databases are often wrong, because large services answer from many places at the same address. A server listed in San Francisco that replies to Paris in 3 ms can't be in San Francisco: light in glass needs about 90 ms for that round trip. The app compares every measured reply time with the listed distance. When the location is impossible it says so, and groups the host near you instead of pinning it to a made-up place.

Select a host and a circle spreads over the globe, stopping where light could have got to in the time the host took to answer:

![A host listed in San Francisco, with a small circle around Montreal showing that it can't be there](docs/reach.png)

## How it works

```
adapter ── Npcap/libpcap ── capture thread ── collector ── WebSocket ── web app
                            sizes, names      + sockets, processes,      three.js,
                            round trips         locations, devices       React
```

- `server/capture` reads packets through FFI, so there is nothing to compile. Host names come from DNS answers and from TLS and QUIC handshakes.
- `server/os` asks the system for sockets, processes and routes, and traces with ICMP.
- `server/lan` finds and identifies devices with ARP, mDNS, SSDP and NetBIOS.
- `server/collector.ts` combines all of it and sends changes twice a second.
- `web/src/scene` draws it. Curves live in a texture, so lines and thousands of packets are placed on the graphics card and stay in step while views change.
- `shared/types.ts` is the contract between the two halves.

```
npm run dev      # collector and web app, both reloading, at http://localhost:5173
npm test
npm run build    # also checks types
```

`VITE_DEMO=1 npx vite build` makes a static page that only shows demo data, for hosting anywhere.

## Privacy and limits

- There is no telemetry. No usage data goes to the author or anyone else.
- The server listens on this computer only and refuses requests from other websites.
- Between runs, the app keeps a small file on this computer (`.cache/memory.json`): bytes per app per day and the network operators each app used, for a month; the hardware addresses of devices and routers seen; and names you gave to devices. No sites or IP addresses. Under Data used you can erase it or turn it off, which keeps only the names you typed. The same folder holds program descriptions and icons with their paths (`apps.json`) and your location if you set it yourself (`home.json`).
- Packet contents are never stored or sent on. The capture thread keeps sizes, addresses and host names.
- The app itself sends: pings to hosts you're already connected to when their distance can't be measured otherwise, reverse name lookups, a short trace toward 1.1.1.1 to estimate where you are, and standard discovery requests on your home network. You can set your location yourself from the search menu.
- It sees this computer's traffic, not that of other devices.
- Programs that open and close a connection within a fraction of a second may show up as "Unidentified".
- Developed and tested on Windows 11. macOS and Linux support is written but only its parsers are tested; capturing there usually needs `sudo`.

## Licence

[MIT](LICENSE).

## Credits

[IP geolocation by DB-IP](https://db-ip.com), CC BY 4.0. Network operators from [ip-location-db](https://github.com/sapics/ip-location-db) (RouteViews and DB-IP). Coastlines from [Natural Earth](https://www.naturalearthdata.com).
