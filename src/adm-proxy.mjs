// Round 21: the public admissions site is served by the portal app (the app of parents.school.example answers talmidim.school.example)
// and every request is passed on to here (kvutza-parents-portal, admissions-proxy.mjs). The portal says which address the visitor
// opened (x-portal-host) and his IP (x-portal-client-ip); both are believed only together with the portal key (x-portal-proxy,
// RISHUM_PORTAL_TOKEN). Anyone else's headers are ignored, so a visitor cannot pick his own IP or reach the site by another name.
import { isIP } from 'node:net';
import { isPortalKey } from './integration.mjs';

/** @returns {{ host: string, ip: string } | null} */
export function viaPortal(req) {
  if (!req?.headers?.['x-portal-proxy']) return null;
  if (req._viaPortal !== undefined) return req._viaPortal;
  const host = String(req.headers['x-portal-host'] ?? '').toLowerCase().split(':')[0];
  const ip = String(req.headers['x-portal-client-ip'] ?? '').trim();
  req._viaPortal = host && isPortalKey(req.headers['x-portal-proxy']) ? { host, ip: isIP(ip) ? ip : '' } : null;
  return req._viaPortal;
}
