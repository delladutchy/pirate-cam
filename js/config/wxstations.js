// NWS observing stations (airport ASOS) near the beaches, for the Weather section's sky, dew point and
// visibility. They are inland or by the bays, so their temperature and wind are NOT the beach's: those
// come from the NOAA tide station at the shore (spots.js sources.obs). The nearest one is used, and the
// page names it with its distance. Positions: api.weather.gov station metadata.
export const WX_STATIONS = [
  { id: 'KGED', name: 'Georgetown – Delaware Coastal Airport', short: 'Georgetown airport', lat: 38.69, lon: -75.362 },
  { id: 'KOXB', name: 'Ocean City Municipal Airport', short: 'Ocean City airport', lat: 38.311, lon: -75.124 },
];

// The NWS offices that issue the beaches' gridpoint forecasts (api.weather.gov gridId).
export const NWS_OFFICES = { PHI: 'NWS Mount Holly', AKQ: 'NWS Wakefield' };
