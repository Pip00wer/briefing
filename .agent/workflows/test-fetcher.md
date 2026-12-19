# Workflow : Test du Fetcher (`test-fetcher`)

Procédure pour valider `backend/app/services/fetcher.py` (détection GitHub, cache HTTP conditionnel, parsing RSS/Atom, extraction `trafilatura`, gestion paywall et troncature).

## 1. Tests unitaires hors-ligne (obligatoires)
Lancer uniquement les tests du fetcher avec mocks HTTP (`httpx.MockTransport` ou `respx`) :
```bash
cd backend
pytest tests/test_fetcher.py -v
```

Vérifier que la suite couvre :
- [ ] Conversion automatique `https://github.com/{owner}/{repo}` (avec ou sans `/` final, `.git`, ou sous-chemin `/releases`) vers `https://github.com/{owner}/{repo}/releases.atom` avec `type = "github_release"`.
- [ ] Conservation inchangée d'une URL RSS/Atom classique avec `type = "rss"`.
- [ ] Envoi des en-têtes `If-None-Match` (`etag`) et `If-Modified-Since` (`last_modified`) lorsqu'ils existent en base.
- [ ] Réponse `304 Not Modified` : retour explicite « inchangé », aucun re-parsing ni appel `trafilatura`, aucun appel Gemini déclenché en aval.
- [ ] Extraction `trafilatura` tronquée à **≤ 1 200 caractères** par item.
- [ ] Fallback paywall propre : si l'extraction échoue ou est jugée incomplète/bloquée, conservation du titre + chapô RSS, flag `is_paywalled = True` (badge 🔒) et URL officielle intacte.
- [ ] Validation URL : rejet des schémas non-HTTP(S) et gestion propre des timeouts/erreurs HTTP (`4xx`/`5xx`).

## 2. Vérification manuelle ponctuelle (réseau réel, sans coût LLM)
À exécuter uniquement à la demande pour valider le comportement sur des flux réels :
```bash
cd backend
python -m app.services.fetcher --dry-run "https://github.com/fastapi/fastapi"
python -m app.services.fetcher --dry-run "<url_flux_rss_public>"
```
*(Ou via un script rapide dans le scratchpad appelant directement la fonction async du fetcher.)*

## 3. Contrôles de sortie
- Les items extraits sont dédoublonnés et horodatés.
- Aucun texte envoyé en aval ne dépasse ~1 200 caractères.
- Aucune tentative de contournement d'en-tête/paywall n'est présente dans les requêtes `httpx`.
- En cas d'erreur réseau sur une source, le traitement des autres sources du sujet continue proprement.
