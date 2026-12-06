export const meta = {
  name: 'verifier-claude-md',
  description: 'Vérification adversariale du CLAUDE.md freshly écrit : quatre vérificateurs parallèles (serveur, CLI/outils, frontend, déploiement) puis synthèse des erreurs',
  phases: [
    { title: 'Vérification', detail: 'quatre vérificateurs parallèles, un par zone du document' },
    { title: 'Synthèse', detail: 'consolidation : seules les erreurs prouvées survivent' },
  ],
}

const VERDICTS = {
  type: 'object',
  properties: {
    erreurs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          affirmation: { type: 'string', description: 'ce que le CLAUDE.md affirme (citation courte)' },
          statut: { type: 'string', enum: ['FAUX', 'INEXACT', 'INTROUVABLE'] },
          preuve: { type: 'string', description: 'fichier:ligne + ce que le code montre réellement' },
          correction: { type: 'string', description: 'la formulation exacte qui serait juste' },
        },
        required: ['affirmation', 'statut', 'preuve', 'correction'],
      },
    },
    notes_utiles: { type: 'array', items: { type: 'string' }, description: 'invariants/pièges du code que le CLAUDE.md omet totalement et qui mériteraient une ligne' },
  },
  required: ['erreurs', 'notes_utiles'],
}

const CONSIGNNE = "Tu vérifies le document E:\\projhoraire\\Horairee\\CLAUDE.md (récemment écrit) CONTRE le code réel. Lis le CLAUDE.md, puis les fichiers de ton périmètre en entier. Pour chaque affirmation factuelle de ton périmètre (noms, valeurs par défaut, numéros, comportements), vérifie-la dans le code. Ne signale comme FAUX/INEXACT que ce que tu as VÉRIFIÉ être erroné — cite fichier:ligne comme preuve. Un silence vaut confirmation. Ne modifie aucun fichier."

const ZONES = [
  {
    label: 'serveur',
    prompt: CONSIGNNE + "\n\nPérimètre : toutes les sections du CLAUDE.md concernant serveur_horaires.py — architecture « mode mémoire », threads et verrous (VERROU_ARCHIVE, VERROU_ANNUEL, boucle_annuel, boucle_capture, amorcer_memoire, DELAI_BOUCLE_ANNUEL=30, DELAIS_ANNUEL=0.4), dédoublonnage cle_dedup, archive (HP_ARCHIVE, écriture atomique), tableau de l'API (routes, paramètres, /api/horaires semaine→lundi, sémantique du groupe dans filtrer_evenements, url_autorisee, replis à la demande + cache négatif 10 min + conservation 7 jours), variables d'environnement (défauts exacts : HP_HOST 127.0.0.1, HP_PORT 8000, HP_ANNUEL_HEURES 24, CAPTURE_HEURES 2…). Fichiers : serveur_horaires.py (et horaires.py pour BASE/URL_SALLES/TZ_LOCAL).",
  },
  {
    label: 'cli-outils',
    prompt: CONSIGNNE + "\n\nPérimètre : sections du CLAUDE.md sur horaires.py (stdlib Python ≥ 3.9, drapeaux CLI --du/--au/--semaine/--futur/--filtre/--format/-o, MOTS_TYPE/TYPES_UMONS, normaliser_type_umons, RETIRER… non — vérifier ce qui est écrit), les récolteurs outils/recolter_liens.js et recolter_groupes.js (Node ≥ 18, jsdom, @napi-rs/canvas, variables BASE/DELAI/SORTIE/MAX/LIENS_FORMATIONS/K/N, réprise), test_page.js (harnais DOM, port par défaut 8725, serveur devant tourner), et la section « Bizarreries UMONS » (parsing, labels tronqués 10 caractères, suffixes TD, métadonnées « Clé : valeur », fuseau Europe/Brussels). Fichiers : horaires.py, outils/*.js, test_page.js.",
  },
  {
    label: 'frontend',
    prompt: CONSIGNNE + "\n\nPérimètre : section « Frontend » du CLAUDE.md — grille 7 h→20 h (HEURE_DEBUT/HEURE_FIN/PX_PAR_HEURE), cookies hp_categorie/hp_ressource/hp_groupe (365 jours, SameSite=Lax), localStorage lical, classe body.choix, parcours d'entrée (IIFE final, attente catalogue ≤ 30 s, appliquerPreference, ouvrirAccueil, bouton ⚙ Options changerPref), vue année (dézoom via resize, bouton Année, /api/semaines), rendu défensif (afficher sous try/catch, marqueurs journée entière → pastilles), contrat d'ids avec test_page.js. Fichier : page_horaires.html (entier).",
  },
  {
    label: 'deploiement',
    prompt: CONSIGNNE + "\n\nPérimètre : sections du CLAUDE.md sur le déploiement — Dockerfile (python:3.12-slim, TZ Europe/Brussels, utilisateur horaire uid 1000, EXPOSE 8000, HEALTHCHECK, ARG GIT_SHA→HP_VERSION), docker-compose.yaml (clone GitHub comptedevpourapp-tech/Horairee au premier démarrage, volume horaire-donnees, port 8080:8000), docker-compose.ghcr.yaml (image ghcr.io/…:latest, pull_policy always, CAPTURE_HEURES=2, HP_ANNUEL_HEURES=24), .github/workflows/docker-publish.yml (push sur main + workflow_dispatch, tags latest+sha), .gitignore (archive_horaires.json), affirmations README croisées (234 formations, 88 formations/1 159 groupes dans liens_groupes.json, RAM ~350 Mo au repos / pics ≤ 500 Mo / 1 Go recommandé, fenêtre glissante ~3 semaines). Fichiers : Dockerfile, docker-compose*.yaml, .github/workflows/docker-publish.yml, .gitignore, README.md, et vérification du comptage réel des deux JSON (python -I -c pour compter).",
  },
]

phase('Vérification')
const verdicts = await parallel(ZONES.map(z => () => agent(z.prompt, { label: z.label, phase: 'Vérification', schema: VERDICTS })))
const zones = ZONES.map((z, i) => ({ zone: z.label, verdict: verdicts[i] })).filter(v => v.verdict)
log(`${zones.length}/${ZONES.length} vérifications rendues`)

phase('Synthèse')
const synthese = await agent(
  "Quatre vérificateurs adversariaux ont contrôlé E:\\projhoraire\\Horairee\\CLAUDE.md contre le code. Voici leurs verdicts :\n\n" +
  JSON.stringify(zones) +
  "\n\nConsolidation : déduplique, écarte les faux positifs (si un « vérificateur » se contredit ou se trompe de cible, vérifie toi-même dans le code avant de trancher), et rends la liste FINALE des corrections à appliquer au CLAUDE.md, chaque correction étant prouvée par fichier:ligne. Si une erreur est douteuse mais plausible, marque-la 'à vérifier moi-même' dans notes. Rends aussi les notes_utiles digérées (invariants omissibles du CLAUDE.md).",
  { label: 'synthèse', phase: 'Synthèse', schema: {
      type: 'object',
      properties: {
        corrections: { type: 'array', items: { type: 'object', properties: {
          section: { type: 'string' }, affirmer_actuellement: { type: 'string' }, remplacer_par: { type: 'string' }, preuve: { type: 'string' }, confiance: { type: 'string', enum: ['PRUVEE', 'DOUTEUSE'] },
        }, required: ['affirmer_actuellement', 'remplacer_par', 'preuve', 'confiance'] } },
        omissions_valables: { type: 'array', items: { type: 'string' } },
      },
      required: ['corrections', 'omissions_valables'],
    } }
)

return synthese