// Configuration publique de Recensia (dépôt public : aucun secret ici).
// goatcounterCode : code du compte GoatCounter (https://manica.goatcounter.com, commun aux outils Manica ;
// Recensia préfixe ses chemins par « recensia », voir src/analytics.js). Doit figurer dans la CSP (index.html, 404.html).
// Code vide ⇒ aucun script de mesure d'audience n'est chargé.
// gaMeasurementId : flux Google Analytics 4 de la propriété « Recensia » (compte Manica Labs). Envoi maison après
// accord du visiteur, sans script Google (src/analytics.js). Identifiant vide ⇒ rien n'est envoyé à Google.
export const config = { appVersion: '1.2.0', goatcounterCode: 'manica', gaMeasurementId: 'G-HFK8H5MHCH' };
