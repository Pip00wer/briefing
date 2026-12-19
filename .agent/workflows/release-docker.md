# Workflow : Release Docker & Caddy (`release-docker`)

Procédure de build, déploiement et rollback sur un petit VPS avec Docker Compose et Caddy (HTTPS automatique).

## 1. Checklist pré-release
- [ ] Tests locaux verts (`pytest -v`).
- [ ] Aucun secret ni fichier `.db` committé dans Git.
- [ ] Variables de production présentes dans `.env` sur le VPS (`GEMINI_API_KEY`, `DATABASE_URL`, `DOMAIN`, `CORS_ORIGINS`, etc.).
- [ ] Enregistrement DNS (`A`/`AAAA`) du domaine pointant vers le VPS (ports `80` et `443` ouverts).
- [ ] Volume Docker persistant configuré pour le répertoire SQLite (`/data`).

## 2. Validation locale de la configuration
```bash
docker compose config
docker compose build
```

## 3. Sauvegarde SQLite avant mise à jour (sur le VPS)
En mode WAL, toujours utiliser `.backup` plutôt qu'un simple `cp` :
```bash
mkdir -p backups
docker compose exec -T backend \
  python -c "import sqlite3; s=sqlite3.connect('/data/briefing.db'); d=sqlite3.connect('/data/backup.db'); s.backup(d); d.close(); s.close()"
docker compose cp backend:/data/backup.db "backups/briefing-$(date +%Y%m%d-%H%M%S).db"
```

## 4. Déploiement
```bash
git pull --ff-only
docker compose up -d --build --remove-orphans
docker compose ps
```

## 5. Vérifications post-déploiement
1. **Logs :**
   ```bash
   docker compose logs --tail=50 backend caddy
   ```
2. **HTTPS & Healthcheck :**
   ```bash
   curl -fsS "https://${DOMAIN}/health"
   ```
3. **Stale-While-Revalidate :** vérifier qu'une ouverture de sujet lit instantanément la base sans déclencher d'appel Gemini.
4. **Nettoyage images obsolètes :**
   ```bash
   docker image prune -f
   ```

## 6. Rollback rapide
En cas de régression :
```bash
git checkout <commit_ou_tag_stable>
docker compose up -d --build
```
Si la base doit être restaurée, arrêter le backend, restaurer la sauvegarde validée (et supprimer les anciens fichiers `.db-wal` / `.db-shm` avant redémarrage), puis relancer `docker compose up -d`.
