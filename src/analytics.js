// Mesure d'audience (CDC §11) : chemins fixes en liste blanche, aucune donnée.
// Aucun envoi automatique de l'URL : seules les valeurs ci-dessous peuvent être transmises.
// Le compte GoatCounter (« manica ») est commun aux outils Manica (Check-up IA…) : tout ce que Recensia
// envoie est préfixé « recensia » (chemin) et « Recensia · » (titre), pour filtrer ses pages et événements.
// Google Analytics 4 (propriété « Recensia », compte Manica Labs) : seulement après accord du visiteur, par un
// envoi maison (sendBeacon) des mêmes chemins et événements. Aucun script Google n'est chargé, aucun cookie.

import { analyticsOptOut, local, setAnalyticsOptOut } from './ui/safe-storage.js';

/** Chemins de pages comptés (liste blanche). */
export const ALLOWED_PATHS = Object.freeze([
  '/home', '/new', '/form', '/admin/registre', '/admin/actions', '/admin/rapport', '/demo', '/privacy',
]);

/** Événements comptés (chemins fictifs, sans donnée). */
export const ALLOWED_EVENTS = Object.freeze([
  'event/campaign_created', 'event/code_generated', 'event/share_link', 'event/share_code',
  'event/import_link', 'event/export_xlsx', 'event/export_csv', 'event/export_print',
]);

// Version figée + empreinte SRI (même fichier que Check-up IA) : le navigateur refuse tout script modifié.
// Changer de version : télécharger count.vX.js, `openssl dgst -sha384 -binary count.vX.js | openssl base64 -A`.
const SCRIPT_URL = 'https://gc.zgo.at/count.v5.js';
const SCRIPT_INTEGRITY = 'sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ';
/** Préfixe de tous les chemins envoyés (vues : « /recensia/home » ; événements : « recensia/event/… »). */
export const SITE_PREFIX = 'recensia';
const CODE_RE = /^[a-z0-9-]{1,63}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0', '']);
const TITLE = 'Recensia';
// Titres lisibles dans le tableau de bord GoatCounter (colonne « titre »).
const TITLES = Object.freeze({
  '/home': 'Accueil', '/new': 'Nouvelle campagne', '/form': 'Formulaire répondant',
  '/admin/registre': 'Console : registre', '/admin/actions': "Console : plan d'actions", '/admin/rapport': 'Console : rapport',
  '/demo': 'Démo', '/privacy': 'Confidentialité',
  'event/campaign_created': 'Campagne créée', 'event/code_generated': 'Code de réponse généré',
  'event/share_link': 'Lien de collecte partagé', 'event/share_code': 'Code de réponse envoyé',
  'event/import_link': "Import par lien", 'event/export_xlsx': 'Export XLSX', 'event/export_csv': 'Export CSV',
  'event/export_print': 'Impression / PDF',
});
const MAX_QUEUE = 20;

/** Point de collecte de Google Analytics 4, appelé directement (protocole « /g/collect » v2). */
export const GOOGLE_ENDPOINT = 'https://region1.google-analytics.com/g/collect';
const GOOGLE_ID_RE = /^G-[A-Z0-9]{6,12}$/;
// Accord pour Google Analytics : { granted, date } et, s'il est donné, { cid, sessions } (identifiant aléatoire
// et compteur de visites, créés avec l'accord et effacés avec lui).
const CONSENT_KEY = 'ga-consent';
const CONSENT_MS = 182 * 24 * 3600 * 1000; // 6 mois, puis le choix est redemandé (CNIL)
const CID_RE = /^\d{1,10}\.\d{1,10}$/;

// Route (src/router.js) ⇒ chemin fixe. Console : seuls ces trois onglets sont comptés.
const ROUTE_PATHS = Object.freeze({
  home: '/home', new: '/new', form: '/form', demo: '/demo', privacy: '/privacy',
});
const CONSOLE_TAB_PATHS = Object.freeze({
  registre: '/admin/registre', actions: '/admin/actions', rapport: '/admin/rapport',
});

let state = freshState();

function freshState() {
  return { enabled: false, ready: false, queue: [], win: null, google: null };
}

/** Code GoatCounter syntaxiquement valide (sous-domaine de goatcounter.com). */
export function isValidCode(code) {
  return typeof code === 'string' && CODE_RE.test(code);
}

/** Hôte local : la mesure y est toujours désactivée. */
export function isLocalHost(hostname) {
  const host = String(hostname ?? '').toLowerCase();
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
}

function isPublicHttps(location) {
  return Boolean(location) && location.protocol === 'https:' && !isLocalHost(location.hostname);
}

/** Le script de mesure doit-il être chargé ? (code valide, HTTPS, hôte non local) */
export function shouldLoad(config, location) {
  return Boolean(config) && isValidCode(config.goatcounterCode) && isPublicHttps(location);
}

/** Chemin fixe associé à une route, ou null si la route n'est pas comptée. */
export function pathForRoute(route) {
  if (!route || typeof route.name !== 'string') return null;
  if (route.name === 'console') {
    const tab = route.params?.tab;
    return typeof tab === 'string' && Object.hasOwn(CONSOLE_TAB_PATHS, tab) ? CONSOLE_TAB_PATHS[tab] : null;
  }
  return Object.hasOwn(ROUTE_PATHS, route.name) ? ROUTE_PATHS[route.name] : null;
}

/**
 * Initialise la mesure d'audience. Sans code valide, en local ou hors HTTPS : rien n'est chargé.
 * @param {{ goatcounterCode: string, gaMeasurementId?: string }} config
 * @param {Location} location
 * @param {{ document?: Document, window?: object, baseUrl?: string }} env baseUrl : racine de l'application
 *   (seule adresse transmise à Google Analytics) ; document et window : injection pour les tests
 * @returns {{ enabled: boolean, view: typeof trackView, event: typeof trackEvent }}
 */
export function initAnalytics(config, location = globalThis.location, env = {}) {
  state = freshState();
  const doc = env.document ?? globalThis.document;
  const win = env.window ?? globalThis;
  const refused = analyticsOptOut();
  // Stockage illisible (null) : l'accord ne pourrait pas être mémorisé, Google Analytics n'est pas proposé.
  if (refused === false) initGoogle(config, location, win, env.baseUrl);
  if (!doc || !shouldLoad(config, location) || refused === true) return api();

  state.enabled = true;
  state.win = win;
  try {
    if (!win.goatcounter) win.goatcounter = { no_onload: true };
    const script = doc.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.integrity = SCRIPT_INTEGRITY;
    script.crossOrigin = 'anonymous';
    script.setAttribute('data-goatcounter', `https://${config.goatcounterCode}.goatcounter.com/count`);
    script.setAttribute('data-goatcounter-settings', '{"no_onload": true}');
    const current = state;
    script.addEventListener('load', () => onScriptLoad(current));
    script.addEventListener('error', () => disable(current));
    script.src = SCRIPT_URL;
    (doc.head ?? doc.body ?? doc.documentElement).appendChild(script);
  } catch {
    disable(state);
  }
  return api();
}

function api() {
  return { enabled: state.enabled, view: trackView, event: trackEvent };
}

function onScriptLoad(target) {
  if (target !== state || !target.enabled) return;
  target.ready = true;
  const pending = target.queue.splice(0);
  for (const payload of pending) dispatch(payload);
}

// Échec silencieux (bloqueur, hors ligne) : l'application continue normalement.
function disable(target) {
  target.enabled = false;
  target.ready = false;
  target.queue.length = 0;
}

function dispatch(payload) {
  try {
    const counter = state.win?.goatcounter;
    if (counter && typeof counter.count === 'function') counter.count({ ...payload });
  } catch {
    // silencieux
  }
}

/** Chemin réellement envoyé à GoatCounter pour une vue ('/home') ou un événement ('event/…'). */
export function publicPath(name) {
  return name.startsWith('/') ? `/${SITE_PREFIX}${name}` : `${SITE_PREFIX}/${name}`;
}

/** Titre envoyé : « Recensia · Accueil ». */
export function publicTitle(name) {
  return Object.hasOwn(TITLES, name) ? `${TITLE} · ${TITLES[name]}` : TITLE;
}

function send(name, event) {
  const google = sendToGoogle(name, event);
  if (!state.enabled) return google;
  const payload = { path: publicPath(name), title: publicTitle(name), referrer: '', event };
  if (state.ready) dispatch(payload);
  else if (state.queue.length < MAX_QUEUE) state.queue.push(payload);
  return true;
}

/** Compte une vue. Tout chemin hors liste blanche est ignoré (renvoie false). */
export function trackView(path) {
  if (!ALLOWED_PATHS.includes(path)) return false;
  return send(path, false);
}

/** Compte un événement. Tout nom hors liste blanche est ignoré (renvoie false). */
export function trackEvent(name) {
  if (!ALLOWED_EVENTS.includes(name)) return false;
  return send(name, true);
}

/** Compte la vue associée à une route (chemin fixe de la liste blanche uniquement). */
export function trackRoute(route) {
  const path = pathForRoute(route);
  return path !== null && ALLOWED_PATHS.includes(path) ? send(path, false) : false;
}

/** La mesure d'audience est-elle active sur cette page ? */
export function isAnalyticsEnabled() {
  return state.enabled;
}

/** Refus de la mesure mémorisé dans ce navigateur : true, false, ou null si le stockage est indisponible. */
export function isOptedOut() {
  return analyticsOptOut();
}

/**
 * Enregistre (ou retire) le refus de la mesure. Effet immédiat : plus aucun envoi pendant la visite.
 * @returns {boolean} true si le choix a pu être mémorisé.
 */
export function setOptOut(refused) {
  const saved = setAnalyticsOptOut(refused === true);
  if (refused === true) {
    disable(state);
    // Le refus global coupe aussi Google Analytics et efface l'accord, identifiant compris.
    state.google = null;
    local.remove(CONSENT_KEY);
  }
  return saved;
}

// --- Google Analytics 4 : envoi maison après accord ------------------------------------------------------

// Racine de l'application sans « ? » ni « # » : avec un chemin de la liste blanche, seule adresse transmise.
function cleanBase(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'https:' ? url.origin + url.pathname.replace(/[^/]*$/, '') : null;
  } catch {
    return null;
  }
}

// Google Analytics n'est proposé qu'avec un identifiant valide, en HTTPS et hors hôte local.
function initGoogle(config, location, win, baseUrl) {
  const id = String(config?.gaMeasurementId ?? '');
  const base = cleanBase(baseUrl);
  if (!GOOGLE_ID_RE.test(id) || !isPublicHttps(location) || !base) return;
  if (typeof win.navigator?.sendBeacon !== 'function') return;
  const now = Date.now();
  state.google = { id, base, win, sid: Math.floor(now / 1000), pageId: now, hits: 0, last: 0, first: false, page: null };
  // shortcut: une session = un chargement de l'application (pas de coupure après 30 min d'inactivité) ; à affiner si le nombre de sessions devient un indicateur suivi.
  const saved = consent();
  if (saved?.granted) local.set(CONSENT_KEY, { ...saved, sessions: saved.sessions + 1 });
}

// Choix en cours de validité, ou null. Choix expiré ou valeur illisible : effacé, il sera redemandé.
function consent() {
  const saved = local.get(CONSENT_KEY);
  if (saved === null) return null;
  const valid = typeof saved === 'object' && Math.abs(Date.now() - saved.date) < CONSENT_MS
    && (saved.granted === false || (saved.granted === true && CID_RE.test(saved.cid) && Number.isInteger(saved.sessions)));
  if (valid) return saved;
  local.remove(CONSENT_KEY);
  return null;
}

// Même point de passage que GoatCounter (send) : mêmes listes blanches, rien d'autre ne part.
function sendToGoogle(name, event) {
  const google = state.google;
  if (!google) return false;
  if (!event) google.page = name;
  try {
    const saved = consent();
    if (!saved?.granted) return false;
    const now = Date.now();
    const { navigator, screen } = google.win;
    const params = new URLSearchParams({
      v: '2', tid: google.id, cid: saved.cid, sid: String(google.sid), sct: String(saved.sessions), seg: '1',
      _p: String(google.pageId), _s: String(google.hits + 1), gcs: 'G101', npa: '1',
      ul: String(navigator.language ?? '').toLowerCase(), sr: `${screen?.width ?? 0}x${screen?.height ?? 0}`,
      // Adresse fixe : racine de l'application + chemin de la liste blanche (pour un événement, la dernière page comptée).
      dl: google.base + (google.page ?? '/').slice(1),
      dt: publicTitle(name),
      en: event ? name.slice('event/'.length) : 'page_view',
    });
    if (google.hits === 0) params.set('_ss', '1');
    if (google.first) params.set('_fv', '1');
    // shortcut: temps écoulé depuis l'envoi précédent, onglet en arrière-plan compris ; ne compter que le temps visible si la durée d'engagement devient un indicateur suivi.
    if (google.last) params.set('_et', String(now - google.last));
    navigator.sendBeacon(`${GOOGLE_ENDPOINT}?${params}`);
    Object.assign(google, { hits: google.hits + 1, last: now, first: false });
    return true;
  } catch {
    return false; // silencieux, comme GoatCounter
  }
}

/** Accord pour Google Analytics : 'granted', 'denied', 'ask' (aucun choix valable), ou null s'il n'est pas proposé ici. */
export function googleConsent() {
  if (!state.google) return null;
  const saved = consent();
  if (!saved) return 'ask';
  return saved.granted ? 'granted' : 'denied';
}

/**
 * Enregistre l'accord (true) ou le refus (false) pour Google Analytics, pour 6 mois. Effet immédiat.
 * L'identifiant aléatoire et le compteur de visites naissent avec l'accord et disparaissent avec lui.
 * @returns {boolean} false si Google Analytics n'est pas proposé ici.
 */
export function setGoogleConsent(granted) {
  const google = state.google;
  if (!google) return false;
  if (granted !== true) {
    local.set(CONSENT_KEY, { granted: false, date: Date.now() });
    return true;
  }
  if (consent()?.granted) return true;
  const [a, b] = globalThis.crypto.getRandomValues(new Uint32Array(2));
  local.set(CONSENT_KEY, { granted: true, date: Date.now(), cid: `${a}.${b}`, sessions: 1 });
  Object.assign(google, { sid: Math.floor(Date.now() / 1000), hits: 0, last: 0, first: true });
  if (google.page) sendToGoogle(google.page, false); // la page affichée au moment de l'accord
  return true;
}
