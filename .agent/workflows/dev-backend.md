# Workflow : Développement Backend (`dev-backend`)

Procédure standard pour lancer, inspecter et vérifier le backend FastAPI + SQLite en local.

## 1. Prérequis
- Python `>= 3.12`
- `uv` (recommandé) ou `python3 -m venv`
- Fichier `backend/.env` créé depuis `backend/.env.example` (`GEMINI_API_KEY` optionnelle tant qu'on ne teste que la lecture cache / CRUD).

## 2. Installation des dépendances
Depuis la racine du dossier backend (`backend/`) :
```bash
uv venv && source .venv/bin/activate
uv pip install -e ".[dev]"
```
*(Ou avec pip standard : `python3 -m venv .venv && source .venv/bin/activate && pip install -e ".[dev]"`.)*

## 3. Lancement du serveur de développement
```bash
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

## 4. Vérifications rapides
1. **Healthcheck :**
   ```bash
   curl -s http://127.0.0.1:8000/health | python3 -m json.tool
   ```
2. **Documentation OpenAPI :** ouvrir `http://127.0.0.1:8000/docs`.
3. **Vérifier le mode WAL SQLite :**
   ```bash
   sqlite3 data/briefing.db "PRAGMA journal_mode; PRAGMA foreign_keys; .tables"
   ```
   Attendu : `wal` et la présence des 4 tables `topics`, `sources`, `topic_sources`, `briefings`.

## 5. Tests & qualité
```bash
pytest -v
ruff check app tests   # si ruff est installé
```

## Critères de fin
- Le serveur démarre sans avertissement bloquant.
- `/health` renvoie `200 OK`.
- SQLite est confirmé en mode `wal` avec les 4 tables créées.
- Tous les tests `pytest` passent sans appel réseau externe ni appel Gemini réel.
