'use strict';
// Nearby barbershops for the client app. Open map data (OpenStreetMap), no key and no cost.
// The position sent out is rounded to about 1 km and carries nothing about the person.
const AGENT = { 'User-Agent': 'UltraBarber/7.13 (+https://ultrabarber-oficial.vercel.app)', 'Accept-Language': 'pt-BR' };
const cache = new Map();
const KEEP_MS = 6 * 60 * 60 * 1000;
let nextAt = 0;

async function ask(params) {
  const base = process.env.UB_MAP_URL || 'https://nominatim.openstreetmap.org/search';
  const url = `${base}?${new URLSearchParams({ format: 'jsonv2', ...params })}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.rows;
  // The free service asks for at most one call per second.
  const wait = Math.max(0, nextAt - Date.now());
  if (wait > 4000) throw new Error('MAP_BUSY');
  nextAt = Date.now() + wait + 1100;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  const r = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(7000) });
  if (!r.ok) throw new Error(`MAP_HTTP_${r.status}`);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error('MAP_FORMAT');
  if (cache.size > 300) cache.clear();
  cache.set(url, { at: Date.now(), rows });
  return rows;
}

function distanceKm(a, b, c, d) {
  const rad = Math.PI / 180;
  const h = Math.sin(((c - a) * rad) / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(((d - b) * rad) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

const validPoint = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

// Brazilian mobile numbers have 9 digits after the area code and start with 9.
function mobileBr(raw) {
  let d = String(raw || '').split(/[;,/]/)[0].replace(/\D/g, '').replace(/^0+/, '');
  if (d.startsWith('55') && d.length > 11) d = d.slice(2);
  return /^[1-9]{2}9\d{8}$/.test(d) ? `55${d}` : '';
}

async function placesNear(lat, lng) {
  const y = Number(lat.toFixed(2)); const x = Number(lng.toFixed(2)); const s = 0.07;
  const rows = await ask({ q: '[shop=hairdresser]', viewbox: `${(x - s).toFixed(2)},${(y + s).toFixed(2)},${(x + s).toFixed(2)},${(y - s).toFixed(2)}`, bounded: '1', limit: '40', extratags: '1', addressdetails: '1' });
  return rows.filter((p) => p && p.name).map((p) => {
    const t = p.extratags || {}; const a = p.address || {};
    const phone = String(t['contact:whatsapp'] || t['contact:mobile'] || t.phone || t['contact:phone'] || t.mobile || '').split(';')[0].trim().slice(0, 30);
    return {
      name: String(p.name).slice(0, 80), phone, whatsapp: mobileBr(phone),
      address: [a.road, a.house_number, a.suburb || a.neighbourhood, a.city || a.town || a.village].filter(Boolean).join(', ').slice(0, 160),
      km: distanceKm(lat, lng, Number(p.lat), Number(p.lon)), barber: /barb|navalh/i.test(p.name) || t.hairdresser === 'barber' || t.male === 'yes'
    };
  }).sort((p, q) => Number(q.barber) - Number(p.barber) || p.km - q.km);
}

async function locate(address) {
  const rows = await ask({ q: String(address).slice(0, 200), limit: '1', countrycodes: 'br' });
  const p = rows[0]; const lat = Number(p?.lat); const lng = Number(p?.lon);
  return p && validPoint(lat, lng) ? { lat, lng } : null;
}
module.exports = { placesNear, locate, distanceKm, validPoint, mobileBr };
