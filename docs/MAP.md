# Map

## What it is
One map (Leaflet 1.9.4, vendored, lazy-loaded; `js/ocean/oceanmap.js`), in two forms:

- **Preview** — the Map section below Ocean Metrics. A still picture of the water around the selected
  beach: the layer and time it shows (e.g. "Waves · Today 3 PM") and the value off the beach. No
  animation and no gestures, so a swipe over it scrolls the page. The whole preview is one button,
  except the small (i) in its corner: it shows the imagery and data credits (the full EOX attribution
  required by CC BY 4.0) in a popover over the preview, without opening the map. The full map shows the
  same credits under it, and the page's Sources sheet lists them too.
- **Full map** — opens over the page (`js/ui/sheet.js`), centred on the beach:
  **Waves · Wind · Radar** as three labelled choices (Wave period and Sea temp under **More**), the time
  it shows, a legend with units, the value at the beach ("Off Dewey Beach 2.0 ft · 10 sec · from ESE"),
  and a tap anywhere on the water for the value there. One finger pans; pinch zooms. Tapping a beach
  marker selects that beach. Closing returns the page to where it was.

The same map element moves between the two (`invalidateSize`), so opening is instant once the preview
has loaded.

## Loading
Nothing of the map (Leaflet, tiles, model data) is fetched for the first screen. Loading starts when the
preview is about to scroll into view **and** the camera is past connecting, then waits for an idle moment —
or at once when the map is opened. Model frames for other times are prefetched only in the full map.

## Data
- Imagery (`js/map/provider.js`), no keys, no cost: EOX Sentinel-2 cloudless 2016 (CC BY 4.0; later EOX
  years are non-commercial — check before switching), USGS The National Map orthoimagery (public domain),
  USGS topo for the Map/Light basemap.
- Waves: NOAA GFS-Wave (WAVEWATCH III). Wind: NOAA GFS. Sea temp: MUR SST (NASA JPL via NOAA CoastWatch).
  These are **model** values and are labelled so. `js/ocean/sources.js` turns them into one frame shape.
- Radar: NOAA/NWS MRMS via nowCOAST (`js/map/radar.js`) — **observed**, past → now; it never follows a
  forecast time. The readout gives the scan time.

## Direction semantics
NOAA CO-OPS `wind.d`, NWS `windDirection` and the model directions are the direction the wind or waves
come **from**. Motion travels toward `from + 180°` (`js/map/model.js` `toVector`). Unit-tested in
`tests/map.test.mjs`.

## Time
A PirateCast selection moves the map to the nearest model frame. Scrubbing in the full map stays local to
the map.
