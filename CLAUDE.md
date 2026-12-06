# CLAUDE.md — Horaire UMONS (HyperPlanning)

Affiche l'emploi du temps du serveur HyperPlanning de l'Université de Mons
(`hplanning2026.umons.ac.be/invite`) : serveur Python local + API JSON + page
web vanilla en fichier unique. Projet français : identifiants, commentaires,
UI et commits — tout en français.

**Contrainte dure : zéro dépendance externe.** Python ≥ 3.9 stdlib uniquement
(`horaires.py`, `serveur_horaires.py`), JS/HTML vanilla sans build
(`page_horaires.html`). Les seules dépendances Node (jsdom) appartiennent aux
récolteurs de maintenance `outils/` — hors image Docker. Ne pas y contrevenir.

## Cartographie des fichiers

| Fichier | Rôle |
|---|---|
| `horaires.py` | Bibliothèque iCal + CLI : téléchargement, parsing, analyse des cours (code, intitulé, type, mémo). Importée comme module par `serveur_horaires.py` |
| `serveur_horaires.py` | `ThreadingHTTPServer` : pool mémoire, archive persistante, passes annuelles de fond, API JSON |
| `page_horaires.html` | Frontend monofichier (HTML+CSS+JS inline, aucun build) |
| `liens_annuels.json` | Catalogue : 234 formations publiques → lien iCal annuel (jeton `icalsecurise`) |
| `liens_groupes.json` | Catalogue : 88 formations → 1 159 groupes de TP/TD → lien iCal annuel |
| `outils/recolter_liens.js`, `outils/recolter_groupes.js` | Récolteurs de maintenance (Node ≥ 18 + jsdom) : pilotent le client officiel UMONS pour récolter les liens |
| `test_page.js` | Harnais DOM : exécute le JS de la page contre un serveur réel (`node test_page.js [port]`, défaut 8725) |
| `Dockerfile`, `docker-compose.yaml`, `docker-compose.ghcr.yaml` | Déploiement TrueNAS SCALE / Docker |
| `.github/workflows/docker-publish.yml` | Reconstruit l'image GHCR à chaque push sur `main` |

## Architecture — « mode mémoire »

Principe : **une requête utilisateur ne télécharge jamais rien.** Tous les
téléchargements ont lieu dans des passes de fond ; les requêtes se contentent
de filtrer un pool en mémoire.

```
flux iCal UMONS (« toutes salles » public + 234 formations + 1 159 groupes)
  → horaires.parser_ics → enrichissement (analyser_cours : code, type, mémo)
  → ARCHIVE (persistée : HP_ARCHIVE) + mémoires TTL (ANNUEL_MEMOIRE, GROUPES_MEMOIRE)
  → LISTE_MEMOIRE (pool complet, reconstruit seulement quand VERSION_MEMOIRE change)
  → API (/api/horaires, /api/semaines, /api/ressources) → page
```

Threads et verrous (`serveur_horaires.py`) :

- `boucle_annuel` (daemon) : 30 s après le démarrage (`DELAI_BOUCLE_ANNUEL`),
  télécharge **tout** (234 formations puis 1 159 groupes, pause de 0,4 s entre
  deux flux — `DELAIS_ANNUEL`), cycle `HP_ANNUEL_HEURES` (défaut 24 h ; `0`
  désactive). Progression journalisée (« Passe annuelle : 25/234… »).
- `boucle_capture` : rafraîchit la fenêtre glissante « toutes salles » (~3
  semaines publiées par UMONS) toutes les `CAPTURE_HEURES` (défaut 2 h) ;
  retry à 120 s tant qu'aucune donnée live n'a été obtenue.
- `VERROU_ARCHIVE` (RLock) : protège `ARCHIVE`. **Ne jamais itérer
  `ARCHIVE.values()` sans verrou** (source d'un HTTP 500 « dictionary changed
  size during iteration ») — passer par `evenements_archive()`, qui prend une
  copie instantanée.
- `VERROU_ANNUEL` (Lock) : protège `ANNUEL_MEMOIRE` / `GROUPES_MEMOIRE`.
- Redémarrage à chaud : `amorcer_memoire()` repeuple la mémoire depuis
  l'archive persistée (TTL orienté à mi-intervalle) → le serveur sert
  immédiatement après un redémarrage, sans attendre le réseau.
- Le serveur ne crashe jamais si UMONS est injoignable (`main()` démarre sur
  l'archive seule ; les replis live/archive sont partout).

Pool mémoire : `marquer_memoire()` incrémente `VERSION_MEMOIRE` ;
`liste_complete()` ne reconstruit le pool fusionné que si la version a changé.

Dédoublonnage (`cle_dedup`) : un même cours porte des **UID différents selon
le flux** — on dédoublonne sur `(début, préfixe Cours-<id>-<n>-)` ; les
marqueurs journée entière (Vacances/Férié) ont des UID incomparables :
`(début, fin, intitulé)`. `fusionner_event` garde la description la plus riche
(celle qui porte la ligne « Type : ») et fusionne formations/salles/groupes.

Archive : `HP_ARCHIVE` (défaut `archive_horaires.json` à côté du code ;
`/app/data/archive_horaires.json` dans Docker — volume nommé), dict
`uid → enregistrement`, écriture atomique (`.tmp` → `replace`), réécrite
seulement si un enregistrement change. Gitignorée.

## API (classe `Controleur`)

GET uniquement, réponses JSON `Cache-Control: no-store` ; erreur → 500
`{"erreur": …}` ; tout chemin inconnu → 404.

| Route | Paramètres | Rôle |
|---|---|---|
| `/`, `/index.html` | — | sert `page_horaires.html` |
| `/api/version` | — | version (`HP_VERSION` ou SHA git court) |
| `/api/etat` | — | diagnostic : pool, archive, fenêtre live, passes formations/groupes |
| `/api/horaires` | `type` (formation\|salle), `ressource`, `groupe`, `filtre`, `semaine` (AAAA-MM-JJ — n'importe quel jour, ramené au lundi), `url` (flux de secours) | cours d'une semaine pour la sélection |
| `/api/semaines` | mêmes filtres | comptage par semaine (vue année), hors marqueurs journée entière |
| `/api/ressources` | `type`, `ressource`, `url` | catalogue formations/salles/groupes |

- Filtre commun : `filtrer_evenements()`. Sémantique du groupe : avec
  `groupe`, on garde les cours portant ce groupe **plus les cours communs**
  (aucun groupe) quand une formation/salle est sélectionnée.
- `url_autorisee()` limite le paramètre `?url=` aux hôtes HyperPlanning
  configurés — **garde anti-SSRF, ne jamais retirer**.
- Repli à la demande (`obtenir_annuel` / `obtenir_annuel_groupe`) : une
  ressource non mémoïsée est téléchargée à la première consultation, même
  **après** la fin des passes de fond ; cache négatif 10 min anti-marteau,
  données déjà mémoïsées conservées si elles ont < 7 jours.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `HP_HOST` / `HP_PORT` | `127.0.0.1` / `8000` | adresse d'écoute |
| `HP_URL` | export « toutes salles » (`horaires.URL_SALLES`) | flux iCal affiché par défaut |
| `HP_ARCHIVE` | `archive_horaires.json` à côté du code | archive persistante |
| `HP_LIENS_ANNUELS` / `HP_LIENS_GROUPES` | catalogues à côté du code | chemins des catalogues de liens |
| `HP_ANNUEL_HEURES` | `24` | cycle des passes annuelles (`0` = désactivé) |
| `CAPTURE_HEURES` | `2` | période de capture « toutes salles » |
| `HP_VERSION` | SHA git court | version affichée par la page |

Récolteurs (`outils/`) : `BASE`, `DELAI` (300–350 ms), `SORTIE`, `MAX`,
`LIENS_FORMATIONS`, `K`/`N` (partition pour sessions parallèles).

## Commandes

```bash
python serveur_horaires.py            # http://127.0.0.1:8000 (aussi --port/--host/--url)
python horaires.py --filtre "BAB2 - Ir. civil" --semaine 48
python horaires.py --format csv -o cours.csv
docker compose up -d                  # 2 variantes : clone GitHub (compose.yaml) ou image GHCR (compose.ghcr.yaml)
node test_page.js 8725               # harnais du JS de page — serveur devant tourner sur ce port
npm i jsdom @napi-rs/canvas && node outils/recolter_liens.js   # régénérer liens_annuels.json (année suivante)
node outils/recolter_groupes.js       # réprise possible : les entrées déjà récoltées sont sautées
```

Pas de suite de tests : `test_page.js` (harnais DOM contre serveur réel) +
`/api/etat` pour diagnostiquer une instance.

## Frontend (`page_horaires.html`)

Monofichier, `"use strict"`, aucun build. Grille 7 h → 20 h
(`HEURE_DEBUT`/`HEURE_FIN`/`PX_PAR_HEURE`), couleur par intitulé (hash).

- État navigateur : cookies `hp_categorie`, `hp_ressource`, `hp_groupe`
  (365 jours, `SameSite=Lax`) pour le choix formation/groupe ; localStorage
  `lical` pour le flux de secours. La classe `body.choix` masque l'en-tête et
  la grille pendant l'écran de choix.
- Parcours d'entrée (IIFE final) : `chargerRessources()` (version, semaines,
  état, ressources) → si cookie : attente du catalogue (≤ 30 s) →
  `appliquerPreference` → atterrissage direct sur l'horaire ; sinon écran de
  choix obligatoire (`ouvrirAccueil`). Le bouton « ⚙ Options »
  (`changerPref`) le rouvre en mode modification (Annuler/Échap sans rien
  changer).
- Vue année : automatique au dézoom (listener `resize`) ou bouton « Année » ;
  alimentée par `/api/semaines` avec la sélection courante.
- **Rendu défensif** : `afficher()` est entièrement sous try/catch — toute
  erreur de rendu s'affiche dans `#message` plutôt qu'une grille vide
  silencieusement ; événements illisibles ignorés ; marqueurs journée entière
  (00:00 → 00:00+) transformés en pastilles au-dessus de la grille au lieu de
  faux cours.
- Les identifiants HTML sont le contrat avec `test_page.js` : renommer un id
  casse le harnais.

## Bizarreries UMONS (parsing)

- Labels officiels tronqués à 10 caractères (« Remédiatio », « Interrogatio »,
  « Cours/Exercic ») → normalisés par `normaliser_type_umons` (table
  `TYPES_UMONS` + appariement par préfixe).
- Priorité du type : ligne « Type : … » de la description > détection par
  mots-clés (`MOTS_TYPE`). « Exercices cotés » (évaluations) est un type
  propre, avec variantes d'orthographe UMONS.
- Les flux de TD suffixent la matière par « - <formation>Groupe / type » →
  `retirer_suffixe_td` (tolérant aux variantes d'espacement) ; les groupes sont
  préfacés de leur formation entre chevrons → `nettoyage_groupe`.
- Les métadonnées voyagent dans des lignes « Clé : valeur » de la description
  (`Type :`, `Mémo :`, `Formations :`, `Groupes :`, `Salle :`) — parsing
  ligne par ligne (`partition(":")`) : conserver ce format en entrée.
- L'export public « toutes salles » est limité par UMONS à ~3 semaines
  glissantes ; les catalogues annuels + groupes étendent à toute l'année
  (septembre → juillet). Les horaires de master non publiés ne sont pas
  accessibles en invité (champ « Secours flux iCal » de la page).
- Toute date est ramenée à `Europe/Brussels` (`horaires.TZ_LOCAL`) ; ICS :
  heures locales naïves ou UTC (suffixe `Z`).

## Conventions

- **Français partout** (identifiants, commentaires, UI, commits). Style de
  commit : une ligne française dense décrivant le comportement (voir `git log`).
- `README.md` est la doc utilisateur : la garder synchronisée dès qu'un
  comportement change (variables d'env, types détectés, empreinte RAM).
- La dégradation gracieuse est une fonctionnalité : serveur qui sert l'archive
  si UMONS est down, page qui affiche l'erreur plutôt qu'une grille vide.
- Politesse envers UMONS : 0,4 s entre flux annuels, 300–350 ms dans les
  récolteurs — ne jamais paralléliser agressivement contre le serveur.
- Empreinte RAM mesurée : ~350 Mo au repos, pics ≤ 500 Mo → prévoir 1 Go pour
  le conteneur.
- `docker-compose.yaml` clone le dépôt GitHub (`comptedevpourapp-tech/Horairee`)
  au premier démarrage : cette variante ne se met à jour qu'après push ;
  l'image GHCR est reconstruite à chaque push sur `main`.